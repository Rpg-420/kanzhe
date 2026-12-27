/**
 * Admin bulk track operations.
 *
 * Three routes, all behind the `tracks` ACL module:
 *   POST /api/v1/admin/tracks/bulk        — patch many rows with a safe scalar set
 *   POST /api/v1/admin/tracks/bulk/delete — two-step, token-confirmed quarantine
 *   GET  /api/v1/admin/tracks/export-csv  — bounded, spreadsheet-safe CSV snapshot
 *
 * The pure helpers at the top (id parsing, patch filtering, CSV escaping and the
 * confirm token) import no DB and are unit-tested in bulk.test.ts. The route
 * handlers are the only place that touches Prisma or the filesystem.
 *
 * Registration lives here so the owner of server.ts can add one import + one
 * `await registerBulkRoutes(app)` without this file editing shared boot code.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { auditFromReq, recordAudits } from './audit';
import { userFromRequest } from './auth';
import { buildTrackSearchText, foldConsonants } from './lib/search-core';
import { slugify } from './lib';
import {
  approvalRequiredNow,
  buildApprovalRequest,
  checkExecutionApproval,
  consumeExecutionApproval,
  proposeDestructiveApproval,
} from './approval-gate';

/** Hard ceiling on one selection — a bulk action is never a whole-table wipe. */
export const MAX_BULK_IDS = 200;
/** How long a delete-confirm token stays valid. */
export const CONFIRM_TTL_MS = 5 * 60 * 1000;

/** Ids are UUIDs in the DB; this shape also accepts the ids quarantine restores. */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const QUARANTINE_DIR = path.resolve(process.cwd(), '.quarantine');
/**
 * Tokens are HMAC-signed with a process-local secret. An operator can pin it via
 * BULK_CONFIRM_SECRET so a token survives an API restart; otherwise a restart
 * invalidates outstanding tokens, which is the safer default.
 */
const CONFIRM_SECRET = process.env.BULK_CONFIRM_SECRET || crypto.randomBytes(32).toString('hex');
const CSV_HEADER = [
  'id', 'slug', 'title', 'artistName', 'artistId', 'albumTitle', 'source',
  'isFeatured', 'duration', 'qualityBitrate', 'createdAt', 'coverUrl',
] as const;

// ── pure helpers ───────────────────────────────────────────────────────────

export interface ParsedIds {
  ids: string[];
  error?: string;
}

/** Validate + dedupe a client id array. Pure: no DB, no request. */
export function parseBulkIds(input: unknown): ParsedIds {
  if (!Array.isArray(input)) return { ids: [], error: 'لیست شناسهها باید آرایه باشد.' };
  if (input.length > MAX_BULK_IDS) {
    return { ids: [], error: `حداکثر ${MAX_BULK_IDS} آهنگ در هر عملیات مجاز است.` };
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const value of input) {
    if (typeof value !== 'string' || !ID_RE.test(value)) {
      return { ids: [], error: 'شناسه نامعتبر است.' };
    }
    if (!seen.has(value)) {
      seen.add(value);
      ids.push(value);
    }
  }
  if (ids.length === 0) return { ids: [], error: 'حداقل یک آهنگ لازم است.' };
  return { ids };
}

/** Approval kind for the destructive bulk-delete route. */
export const BULK_DELETE_APPROVAL_KIND = 'tracks.bulk-delete';

/**
 * Canonical, DB-free description of a bulk delete — the exact plan an approval
 * is bound to. Ids are sorted so the same selection always produces the same
 * approval resourceId/hash, whichever order the client listed them in.
 */
export function bulkDeletePlan(ids: readonly string[]) {
  return { ids: [...new Set(ids)].sort() };
}

/**
 * Build the approval plan from the rows that were actually found, so the exact
 * id set echoed in the 202 response is the one the second admin approves.
 */
export function bulkDeletePlanFromFound(found: readonly { id: string }[]) {
  return bulkDeletePlan(found.map((row) => row.id));
}

type PatchValidator = (value: unknown) => unknown | typeof INVALID;

const INVALID = Symbol('invalid');
const trimmed = (v: unknown): string | typeof INVALID =>
  typeof v === 'string' && v.trim().length > 0 ? v.trim() : INVALID;
const nullableText = (v: unknown): string | null | typeof INVALID =>
  v === null ? null : typeof v === 'string' ? v.trim() : INVALID;
const bool = (v: unknown): boolean | typeof INVALID => (typeof v === 'boolean' ? v : INVALID);
const integerIn = (min: number, max: number) => (v: unknown): number | typeof INVALID =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : INVALID;
const numberIn = (min: number, max: number) => (v: unknown): number | null | typeof INVALID => {
  if (v === null) return null;
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : INVALID;
};
const httpUrlOrNull = (v: unknown): string | null | typeof INVALID => {
  if (v === null) return null;
  if (typeof v !== 'string' || !v.trim()) return INVALID;
  try {
    const url = new URL(v);
    return url.protocol === 'http:' || url.protocol === 'https:' ? v : INVALID;
  } catch {
    return INVALID;
  }
};

/**
 * The ONLY fields a bulk patch may write. All are scalar Track columns; anything
 * that can carry a URL, a search corpus, a primary key or arbitrary JSON is
 * deliberately absent. Unknown keys are rejected, never forwarded to Prisma.
 */
const PATCH_VALIDATORS: Record<string, PatchValidator> = {
  isFeatured: bool,
  hasMeasuredStream: bool,
  title: trimmed,
  artistName: trimmed,
  albumTitle: nullableText,
  genre: nullableText,
  releaseYear: (v) => {
    const n = typeof v === 'number' ? v : Number(v);
    if (v === null) return null;
    if (!Number.isInteger(n) || n < 1900 || n > 2100) return INVALID;
    return n;
  },
  isrc: (v) => {
    const value = trimmed(v);
    return value === INVALID || !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(value) ? INVALID : value.toUpperCase();
  },
  coverUrl: httpUrlOrNull,
  // artistId is a scalar FK column; its existence is checked in the route.
  artistId: (v) => (v === null ? null : typeof v === 'string' && ID_RE.test(v) ? v : INVALID),
  source: (v) => {
    const value = trimmed(v);
    return value === INVALID || value.length > 64 ? INVALID : value;
  },
  duration: integerIn(0, 86_400),
  qualityBitrate: integerIn(32, 3_200),
  gainDb: numberIn(-30, 30),
  peak: numberIn(0, 10),
};

export interface PatchFilterResult {
  data: Record<string, unknown>;
  ignored: string[];
  rejected: string[];
}

/** Whitelist + type-check a patch. Pure and DB-free. */
export function filterBulkPatch(input: unknown): PatchFilterResult {
  const result: PatchFilterResult = { data: {}, ignored: [], rejected: [] };
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    result.rejected.push('patch');
    return result;
  }
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const validate = PATCH_VALIDATORS[key];
    if (!validate) {
      result.rejected.push(key);
      continue;
    }
    const checked = validate(value);
    if (checked === INVALID) result.rejected.push(key);
    else result.data[key] = checked;
  }
  return result;
}

/**
 * RFC-4180 quoting plus a spreadsheet formula-injection guard: a string cell
 * beginning (after whitespace) with =, +, - or @ — or with a control character —
 * gets a leading apostrophe. Numbers are emitted verbatim so negative gains stay
 * numbers instead of becoming text.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number' && Number.isFinite(value)) return `"${String(value)}"`;
  if (typeof value === 'boolean') return `"${value ? 'true' : 'false'}"`;
  const raw = String(value);
  // Character-code check instead of a control-character regex (no-control-regex).
  const hasControl = [...raw].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127;
  });
  const dangerous = /^\s*[=+\-@]/.test(raw) || hasControl;
  const safe = dangerous ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export interface CsvTrackRow {
  id: string;
  slug: string;
  title: string;
  artistName: string;
  artistId: string | null;
  albumTitle: string | null;
  source: string;
  isFeatured: boolean;
  duration: number;
  qualityBitrate: number;
  createdAt: Date | string | null;
  coverUrl?: string | null;
}

/** Build a UTF-8 BOM-prefixed CSV (BOM so Excel reads Persian text correctly). */
export function buildTracksCsv(rows: readonly CsvTrackRow[]): string {
  const cell = (value: unknown) => escapeCsvCell(value);
  const line = (row: CsvTrackRow) => [
    row.id, row.slug, row.title, row.artistName, row.artistId, row.albumTitle,
    row.source, row.isFeatured, row.duration, row.qualityBitrate,
    row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
    row.coverUrl ?? null,
  ].map(cell).join(',');
  return '\uFEFF' + [CSV_HEADER.join(','), ...rows.map(line)].join('\r\n');
}

// ── confirm token (pure, HMAC-signed and stateless) ─────────────────────────

function idsDigest(ids: readonly string[]): string {
  return crypto.createHash('sha256').update([...ids].sort().join('\n')).digest('hex');
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', CONFIRM_SECRET).update(payload).digest('base64url');
}

/** A token binds the actor, an exact (sorted) id set and an expiry. */
export function createBulkConfirmToken(
  actorId: string,
  ids: readonly string[],
  now = Date.now(),
  ttlMs = CONFIRM_TTL_MS,
): string {
  const payload = `${actorId}|${now + ttlMs}|${idsDigest(ids)}`;
  return `${Buffer.from(payload).toString('base64url')}.${sign(payload)}`;
}

export function verifyBulkConfirmToken(
  token: unknown,
  actorId: string,
  ids: readonly string[],
  now = Date.now(),
): boolean {
  if (typeof token !== 'string') return false;
  const [encoded, mac, extra] = token.split('.');
  if (!encoded || !mac || extra !== undefined) return false;
  let payload: string;
  try {
    payload = Buffer.from(encoded, 'base64url').toString('utf8');
  } catch {
    return false;
  }
  const expected = sign(payload);
  const got = Buffer.from(mac);
  const want = Buffer.from(expected);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return false;
  const parts = payload.split('|');
  if (parts.length !== 3) return false;
  const [who, expiresAt, digest] = parts;
  if (who !== actorId) return false;
  if (!Number.isFinite(Number(expiresAt)) || now > Number(expiresAt)) return false;
  // Constant-time compare the digest too — both sides are fixed-length hex.
  const digestBuf = Buffer.from(digest);
  const wantDigest = Buffer.from(idsDigest(ids));
  return digestBuf.length === wantDigest.length && crypto.timingSafeEqual(digestBuf, wantDigest);
}

// ── routes ─────────────────────────────────────────────────────────────────

const TRACK_BULK_SELECT = {
  id: true,
  slug: true,
  title: true,
  artistName: true,
  artistId: true,
  albumTitle: true,
  coverUrl: true,
  source: true,
  isFeatured: true,
  duration: true,
  qualityBitrate: true,
  createdAt: true,
  hasMeasuredStream: true,
} as const;

export async function registerBulkRoutes(app: FastifyInstance) {
  /** Patch the same safe scalar fields on every selected track. */
  app.post('/api/v1/admin/tracks/bulk', async (req, reply) => {
    const admin = await requirePermission(req, 'tracks', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });

    const body = (req.body ?? {}) as { ids?: unknown; patch?: unknown };
    const parsed = parseBulkIds(body.ids);
    if (parsed.error) return reply.code(400).send({ error: parsed.error });

    const filter = filterBulkPatch(body.patch);
    if (filter.rejected.length) {
      return reply.code(400).send({ error: `فیلدهای غیرمجاز: ${filter.rejected.join(', ')}` });
    }
    if (Object.keys(filter.data).length === 0) {
      return reply.code(400).send({ error: 'هیچ تغییر معتبری ارسال نشد.' });
    }
    if (Object.prototype.hasOwnProperty.call(filter.data, 'artistId') && filter.data.artistId) {
      const artist = await prisma.artist.findUnique({
        where: { id: filter.data.artistId as string },
        select: { id: true, name: true },
      });
      if (!artist) return reply.code(400).send({ error: 'هنرمند پیدا نشد.' });
      // Keep the denormalised credit line in step with the chosen artist row.
      if (filter.data.artistName === undefined) filter.data.artistName = artist.name;
    } else if (typeof filter.data.artistName === 'string' && filter.data.artistId === undefined) {
      // Same rule as single-track save: a new credit line resolves to an Artist
      // row, creating it when it does not exist yet.
      const cleanArtist = filter.data.artistName;
      let artist = await prisma.artist.findFirst({ where: { name: { equals: cleanArtist, mode: 'insensitive' } }, select: { id: true } });
      if (!artist) {
        try {
          artist = await prisma.artist.create({ data: { name: cleanArtist, slug: slugify(cleanArtist, 'artist') }, select: { id: true } });
        } catch {
          artist = await prisma.artist.findFirst({ where: { name: { equals: cleanArtist, mode: 'insensitive' } }, select: { id: true } });
        }
      }
      if (artist) filter.data.artistId = artist.id;
    }

    const before = await prisma.track.findMany({
      where: { id: { in: parsed.ids } },
      select: TRACK_BULK_SELECT,
    });
    if (before.length === 0) return reply.code(404).send({ error: 'هیچ آهنگی پیدا نشد.' });

    // Identity fields change the search corpus; recompute it per row so every
    // track keeps its own folded text. All updates share one transaction.
    const needsSearch = filter.data.title !== undefined || filter.data.artistName !== undefined;
    const bulkId = crypto.randomUUID();
    const after = await prisma.$transaction(before.map((row) => prisma.track.update({
      where: { id: row.id },
      data: {
        ...filter.data,
        ...(needsSearch
          ? {
              searchText: buildTrackSearchText(
                (filter.data.title as string | undefined) ?? row.title,
                (filter.data.artistName as string | undefined) ?? row.artistName,
              ),
              searchFold: foldConsonants(`${(filter.data.title as string | undefined) ?? row.title} ${(filter.data.artistName as string | undefined) ?? row.artistName}`),
            }
          : {}),
      },
    })));

    // One audit record per mutation, grouped by a shared bulk id. Resolve the
    // actor once and insert all rows together instead of N re-authentications.
    const actor = await userFromRequest(req);
    await recordAudits(before.map((row, i) => ({
      actorId: actor?.id,
      actorEmail: actor?.email,
      action: 'track.bulk.update',
      targetType: 'track',
      targetId: row.id,
      before: row,
      after: after[i],
      meta: { bulkId, requested: parsed.ids.length, ignored: filter.ignored },
    })));
    return {
      ok: true,
      updated: before.length,
      requested: parsed.ids.length,
      bulkId,
      ignored: filter.ignored,
    };
  });

  /**
   * Two-step delete: the first call quarantines nothing and returns a short-lived
   * token; the second call must echo it back with the SAME id set. No client can
   * skip the first step, and a token for one selection cannot delete another.
   */
  app.post('/api/v1/admin/tracks/bulk/delete', async (req, reply) => {
    const admin = await requirePermission(req, 'tracks', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });

    const body = (req.body ?? {}) as { ids?: unknown; confirmToken?: unknown; approvalId?: unknown };
    const parsed = parseBulkIds(body.ids);
    if (parsed.error) return reply.code(400).send({ error: parsed.error });

    const found = await prisma.track.findMany({
      where: { id: { in: parsed.ids } },
      select: { id: true },
    });
    if (found.length === 0) return reply.code(404).send({ error: 'هیچ آهنگی پیدا نشد.' });

    const foundIds = found.map((row) => row.id);
    const plan = bulkDeletePlanFromFound(found);
    const expected = buildApprovalRequest(BULK_DELETE_APPROVAL_KIND, plan);
    const gateOn = await approvalRequiredNow();
    let approvedApprovalId: string | undefined;

    if (gateOn) {
      // No approvalId yet: propose the exact plan and hand the caller an id to
      // circulate for a second admin's approval. Nothing is deleted here.
      if (!body.approvalId) {
        const approval = await proposeDestructiveApproval(BULK_DELETE_APPROVAL_KIND, plan, admin.id);
        await auditFromReq(req, 'track.bulk.delete.proposal', undefined, undefined, undefined, {
          approvalId: approval.id, kind: BULK_DELETE_APPROVAL_KIND, resourceId: approval.resourceId,
          count: found.length, ids: plan.ids,
        });
        return reply.code(202).send({
          requiresApproval: true,
          approvalId: approval.id,
          status: approval.status,
          kind: BULK_DELETE_APPROVAL_KIND,
          count: found.length,
          ids: foundIds,
        });
      }
      // The caller echoed an approvalId: it must be APPROVED by someone else
      // and still describe this exact selection before we touch any row.
      const gate = await checkExecutionApproval(body.approvalId, admin.id, {
        kind: BULK_DELETE_APPROVAL_KIND,
        hash: expected.hash,
      });
      if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
      approvedApprovalId = gate.approvalId;
    }

    // The legacy two-step token remains the gate while the flag is off. With
    // the flag on an approved approvalId replaces it — a second person's
    // decision is strictly stronger than an HMAC the same caller can mint.
    if (!gateOn) {
      if (!body.confirmToken) {
        const confirmToken = createBulkConfirmToken(admin.id, foundIds);
        await auditFromReq(req, 'track.bulk.delete.preview', undefined, undefined, undefined, {
          count: found.length, ids: foundIds,
        });
        return {
          requiresConfirmation: true,
          confirmToken,
          count: found.length,
          ids: foundIds,
        };
      }

      if (!verifyBulkConfirmToken(body.confirmToken, admin.id, foundIds)) {
        return reply.code(400).send({ error: 'تأیید نامعتبر یا منقضی است؛ دوباره تلاش کن.' });
      }
    }

    const bulkId = crypto.randomUUID();
    const snapshots: Array<Record<string, unknown>> = [];
    let consumedApprovalId: string | undefined;
    let deleted: Array<{ id: string }>;
    try {
      // Snapshots first: a filesystem failure must leave both the rows and the
      // approval untouched. The approval is consumed only after every snapshot
      // is on disk and immediately before the delete transaction.
      fs.mkdirSync(QUARANTINE_DIR, { recursive: true });
      for (const { id } of found) {
        if (!ID_RE.test(id)) return reply.code(400).send({ error: 'شناسه نامعتبر است.' });
        const full = await prisma.track.findUnique({ where: { id } });
        if (!full) continue;
        const file = path.resolve(QUARANTINE_DIR, `${id}.json`);
        if (!file.startsWith(QUARANTINE_DIR + path.sep)) {
          return reply.code(400).send({ error: 'شناسه نامعتبر است.' });
        }
        fs.writeFileSync(file, JSON.stringify({ ...full, _quarantinedAt: new Date().toISOString() }, null, 2));
        snapshots.push(full as unknown as Record<string, unknown>);
      }

      if (gateOn && approvedApprovalId) {
        if (!(await consumeExecutionApproval(approvedApprovalId))) {
          return reply.code(409).send({ error: 'تأییدیه قبلاً استفاده شده است.' });
        }
        consumedApprovalId = approvedApprovalId;
      }

      deleted = await prisma.$transaction(
        snapshots.map((row) => prisma.track.delete({ where: { id: row.id as string } })),
      );
    } catch (err) {
      // The approval was consumed for exclusivity, but nothing was committed:
      // return it to APPROVED so a failed attempt does not burn the second
      // person's decision. Best effort only - the delete error matters more.
      if (consumedApprovalId) {
        await prisma.approval
          .updateMany({ where: { id: consumedApprovalId, status: 'CONSUMED' }, data: { status: 'APPROVED' } })
          .catch(() => undefined);
      }
      throw err;
    }
    const deleteActor = await userFromRequest(req);
    await recordAudits(deleted.map((row) => ({
      actorId: deleteActor?.id,
      actorEmail: deleteActor?.email,
      action: 'track.bulk.delete',
      targetType: 'track',
      targetId: row.id,
      before: row,
      meta: { bulkId, count: deleted.length, approvalId: consumedApprovalId },
    })));
    return { ok: true, deleted: deleted.length, quarantined: true, bulkId };
  });

  /** Bounded CSV snapshot of the catalogue (or of an explicit id selection). */
  app.get('/api/v1/admin/tracks/export-csv', async (req, reply) => {
    const admin = await requirePermission(req, 'tracks', 'read');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });

    const query = (req.query ?? {}) as { ids?: string; limit?: string | number };
    const where: { id?: { in: string[] } } = {};
    if (typeof query.ids === 'string' && query.ids.trim()) {
      const list = query.ids.split(',').map((s) => s.trim()).filter(Boolean);
      if (list.length > MAX_BULK_IDS) {
        return reply.code(400).send({ error: `حداکثر ${MAX_BULK_IDS} آهنگ در هر خروجی مجاز است.` });
      }
      if (list.some((id) => !ID_RE.test(id))) return reply.code(400).send({ error: 'شناسه نامعتبر است.' });
      where.id = { in: [...new Set(list)] };
    }
    const take = Math.min(Math.max(Math.trunc(Number(query.limit) || 1000), 1), 10_000);
    const rows = await prisma.track.findMany({
      where,
      select: TRACK_BULK_SELECT,
      orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
      take,
    });
    const csv = buildTracksCsv(rows);
    await auditFromReq(req, 'track.export', undefined, undefined, undefined, {
      count: rows.length, truncated: rows.length === take,
    });
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="kanzhe-tracks-${new Date().toISOString().slice(0, 10)}.csv"`)
      .send(csv);
  });
}
