import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuditLog, Prisma } from '@prisma/client';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { requirePermission } from './acl';
import { getConfigNumber, setConfigValue } from './config';
import { csvCell } from './lib';

/** Settings key for the audit retention window (days; 0 = keep forever). */
export const AUDIT_RETENTION_KEY = 'auditRetentionDays';
/** Upper bound (~100 years): larger values overflow Date maths and 500. */
export const MAX_RETENTION_DAYS = 36500;

/** Shared by audit and data-retention writes: blank, null and fractions are invalid. */
export function validateRetentionDays(raw: unknown): { ok: true; days: number } | { ok: false; error: string } {
  if (typeof raw !== 'number' && typeof raw !== 'string') return { ok: false, error: 'days الزامی است.' };
  if (typeof raw === 'string' && raw.trim() === '') return { ok: false, error: 'days الزامی است.' };
  const days = Number(raw);
  if (!Number.isFinite(days) || days < 0 || !Number.isInteger(days)) {
    return { ok: false, error: 'days باید عددی صحیح و ≥ ۰ باشد.' };
  }
  if (days > MAX_RETENTION_DAYS) {
    return { ok: false, error: `days نباید بیشتر از ${MAX_RETENTION_DAYS} باشد.` };
  }
  return { ok: true, days };
}

/** Normalize page arguments before they reach Prisma's integer take/skip fields. */
export function paginationLimit(raw: unknown, fallback: number, maximum: number): number {
  const value = Number(raw) || fallback;
  if (!Number.isFinite(value)) return fallback;
  return Math.floor(Math.min(Math.max(value, 1), maximum));
}

export function paginationOffset(raw: unknown): number {
  const value = Number(raw) || 0;
  return Number.isFinite(value) ? Math.floor(Math.max(value, 0)) : 0;
}

export interface AuditFilterQuery {
  action?: string;
  actor?: string;
  targetType?: string;
  targetId?: string;
  from?: string;
  to?: string;
}

/**
 * A date-only input (`YYYY-MM-DD`) is a whole UTC day; from starts at 00:00
 * and to ends at 23:59:59.999 so the chosen day is included. Invalid input is
 * ignored rather than turning into an Invalid Date query that 500s.
 */
function auditBoundary(raw: string | undefined, endOfDay: boolean): Date | null {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text)
    ? new Date(endOfDay ? `${text}T23:59:59.999Z` : `${text}T00:00:00.000Z`)
    : new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Shared by the list and CSV export so both filter the log the same way. */
export function buildAuditWhere(filters: AuditFilterQuery): Prisma.AuditLogWhereInput | undefined {
  const where: Prisma.AuditLogWhereInput = {};
  const action = filters.action?.trim();
  if (action) where.action = action;
  const actor = filters.actor?.trim();
  if (actor) where.actorEmail = { contains: actor, mode: 'insensitive' };
  const targetType = filters.targetType?.trim();
  if (targetType) where.targetType = targetType;
  const targetId = filters.targetId?.trim();
  if (targetId) where.targetId = targetId;
  const from = auditBoundary(filters.from, false);
  const to = auditBoundary(filters.to, true);
  if (from || to) {
    const createdAt: Prisma.DateTimeFilter = {};
    if (from) createdAt.gte = from;
    if (to) createdAt.lte = to;
    where.createdAt = createdAt;
  }
  return Object.keys(where).length > 0 ? where : undefined;
}

/** Keys whose values never leave the server in an audit row, even masked. */
const AUDIT_SECRET_KEY = /(password|passhash|secret|token|totp|otp|api[_-]?key|invite[_-]?code|reset[_-]?code)/i;

/** `ali@example.com` → `a***@example.com`; non-emails pass through untouched. */
export function maskAuditEmail(value: unknown): unknown {
  if (typeof value !== 'string' || !value.includes('@')) return value;
  const [local, ...rest] = value.split('@');
  return `${local.slice(0, 1)}***@${rest.join('@')}`;
}

/** `+989121234567` → `+989•••67`. Short values collapse to a mask. */
export function maskAuditPhone(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const compact = value.replace(/\s+/g, '');
  if (compact.length <= 4) return '•••';
  return `${compact.slice(0, 4)}•••${compact.slice(-2)}`;
}

/**
 * Recursively redact personal data and credentials in an audit payload for
 * non-superadmin readers. Password hashes, tokens and TOTP seeds are replaced
 * outright; emails and phone numbers are masked rather than hidden so the row
 * still explains what changed.
 */
export function redactAuditValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 8) return '[redacted]';
  if (Array.isArray(value)) return value.map((item) => redactAuditValue(item, depth + 1));
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (AUDIT_SECRET_KEY.test(key)) out[key] = '[redacted]';
    else if (/email/i.test(key)) out[key] = maskAuditEmail(raw);
    else if (/phone/i.test(key)) out[key] = maskAuditPhone(raw);
    else out[key] = redactAuditValue(raw, depth + 1);
  }
  return out;
}

/** Redact one audit row (before/after/meta + actor email) for a non-superadmin. */
export function redactAuditEntry<T extends { actorEmail?: string | null; before?: unknown; after?: unknown; meta?: unknown }>(entry: T): T {
  return {
    ...entry,
    actorEmail: maskAuditEmail(entry.actorEmail) as string | null | undefined,
    before: redactAuditValue(entry.before),
    after: redactAuditValue(entry.after),
    meta: redactAuditValue(entry.meta),
  } as T;
}

export interface AuditListDb {
  findMany(args: Prisma.AuditLogFindManyArgs): Promise<AuditLog[]>;
  count(args: Prisma.AuditLogCountArgs): Promise<number>;
}

const prismaAuditListDb: AuditListDb = {
  findMany: (args) => prisma.auditLog.findMany(args),
  count: (args) => prisma.auditLog.count(args),
};

export interface AuditRouteOptions {
  /** Test seam only; production always goes through requirePermission. */
  authorizeRead?: (req: FastifyRequest) => boolean | Promise<boolean>;
  /** Test seam only; production defaults to Prisma. */
  db?: AuditListDb;
}

/**
 * Admin audit log (docs/ADMIN.md §1): every admin mutation records who/what,
 * with optional before/after JSON, so the panel can answer "who changed what".
 *
 * Writes are best-effort — an audit failure must never fail the mutation it
 * describes — and are keyed to the acting user (id + email snapshot, so the log
 * survives the user's deletion).
 */
export interface AuditEntry {
  actorId?: string | null;
  actorEmail?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  before?: unknown;
  after?: unknown;
  meta?: unknown;
}

export async function recordAudit(entry: AuditEntry): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: entry.actorId ?? null,
        actorEmail: entry.actorEmail ?? null,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        before: (entry.before ?? undefined) as never,
        after: (entry.after ?? undefined) as never,
        meta: (entry.meta ?? undefined) as never,
      },
    });
  } catch (err) {
    console.warn('[audit] write failed:', (err as Error)?.message ?? err);
  }
}

/**
 * Batch variant for bulk operations. Resolving the actor once and writing all
 * rows in one `createMany` avoids N `(session lookup + audit insert)` pairs —
 * with 200 rows that used to be 400+ extra queries inside one request.
 */
export async function recordAudits(entries: AuditEntry[]): Promise<void> {
  if (entries.length === 0) return;
  try {
    await prisma.auditLog.createMany({
      data: entries.map((entry) => ({
        actorId: entry.actorId ?? null,
        actorEmail: entry.actorEmail ?? null,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        before: (entry.before ?? undefined) as never,
        after: (entry.after ?? undefined) as never,
        meta: (entry.meta ?? undefined) as never,
      })),
    });
  } catch (err) {
    console.warn('[audit] batch write failed:', (err as Error)?.message ?? err);
  }
}

/** A small helper so handlers can `audit(admin, 'track.update', ...)`. */
export function auditor(actor: { id: string; email: string }) {
  return (action: string, target: { type?: string; id?: string }, before?: unknown, after?: unknown, meta?: unknown) =>
    recordAudit({ actorId: actor.id, actorEmail: actor.email, action, targetType: target.type, targetId: target.id, before, after, meta });
}

/**
 * One-line audit straight from the request — resolves the actor itself so a
 * handler needs a single added line, not a restructured guard.
 */
export async function auditFromReq(
  req: { headers: Record<string, string | string[] | undefined> },
  action: string,
  target?: { type?: string; id?: string },
  before?: unknown,
  after?: unknown,
  meta?: unknown,
): Promise<void> {
  const user = await userFromRequest(req);
  await recordAudit({ actorId: user?.id, actorEmail: user?.email, action, targetType: target?.type, targetId: target?.id, before, after, meta });
}

/**
 * Retention sweep (docs/ADMIN.md §1 — "retention policy"). Deletes audit rows
 * older than `days`; `days <= 0` means "keep forever" and does nothing. Returns
 * how many rows were removed.
 */
export async function purgeOldAudit(days: number): Promise<number> {
  if (!Number.isFinite(days) || days <= 0) return 0;
  const safeDays = Math.min(days, MAX_RETENTION_DAYS);
  const cutoff = new Date(Date.now() - safeDays * 86_400_000);
  if (Number.isNaN(cutoff.getTime())) return 0;
  const res = await prisma.auditLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return res.count;
}

export async function registerAuditRoutes(app: FastifyInstance, options: AuditRouteOptions = {}) {
  const db = options.db ?? prismaAuditListDb;
  /** Test seams are trusted as full readers; otherwise superadmin sees raw rows. */
  const allowedRead = async (req: FastifyRequest): Promise<{ ok: boolean; full: boolean }> => {
    if (options.authorizeRead) return { ok: await options.authorizeRead(req), full: true };
    const actor = await requirePermission(req, 'audit', 'read');
    return { ok: !!actor, full: actor?.role === 'superadmin' };
  };

  app.get('/api/v1/admin/audit', async (req, reply) => {
    const access = await allowedRead(req);
    if (!access.ok) return reply.code(403).send({ error: 'unauthorized' });
    const { limit, offset, action, actor, targetType, targetId, from, to } = (req.query ?? {}) as {
      limit?: string; offset?: string; action?: string; actor?: string;
      targetType?: string; targetId?: string; from?: string; to?: string;
    };
    const take = paginationLimit(limit, 50, 200);
    const skip = paginationOffset(offset);
    const where = buildAuditWhere({ action, actor, targetType, targetId, from, to });
    const [entries, total] = await Promise.all([
      db.findMany({
        where,
        // ID is a deterministic tie-breaker for equal timestamps; the ID map is
        // a final safety net against duplicates being appended by the panel.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take,
        skip,
      }),
      db.count({ where }),
    ]);
    const visible = [...new Map(entries.map((entry) => [entry.id, entry])).values()]
      .map((entry) => (access.full ? entry : redactAuditEntry(entry as unknown as Record<string, unknown>)));
    return { entries: visible, total, limit: take, offset: skip, redacted: !access.full };
  });

  /** Distinct action names seen so far — powers the filter dropdown. */
  app.get('/api/v1/admin/audit/actions', async (req, reply) => {
    if (!(await requirePermission(req, 'audit', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const rows = await prisma.auditLog.groupBy({ by: ['action'], _count: true });
    return { actions: rows.map((r) => ({ action: r.action, count: r._count })).sort((a, b) => a.action.localeCompare(b.action)) };
  });

  /** CSV export of the log (roadmap item in docs/ADMIN.md §1). */
  app.get('/api/v1/admin/audit/export', async (req, reply) => {
    const access = await allowedRead(req);
    if (!access.ok) return reply.code(403).send({ error: 'unauthorized' });
    const { limit, action, actor, targetType, targetId, from, to } = (req.query ?? {}) as {
      limit?: string; action?: string; actor?: string;
      targetType?: string; targetId?: string; from?: string; to?: string;
    };
    const take = paginationLimit(limit, 1000, 10_000);
    const raw = await prisma.auditLog.findMany({
      where: buildAuditWhere({ action, actor, targetType, targetId, from, to }),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
    });
    const entries = (access.full ? raw : raw.map((e) => redactAuditEntry(e as unknown as Record<string, unknown>))) as Array<{
      createdAt: Date; actorEmail: string | null; action: string; targetType: string | null;
      targetId: string | null; before: unknown; after: unknown; meta: unknown;
    }>;
    const header = ['createdAt', 'actorEmail', 'action', 'targetType', 'targetId', 'before', 'after', 'meta'].map(csvCell).join(',');
    const rows = entries.map((e) =>
      [e.createdAt.toISOString(), e.actorEmail, e.action, e.targetType, e.targetId, e.before, e.after, e.meta].map(csvCell).join(','),
    );
    const csv = '\uFEFF' + [header, ...rows].join('\r\n'); // BOM so Excel reads UTF-8/Persian
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="kanzhe-audit-${new Date().toISOString().slice(0, 10)}.csv"`)
      .send(csv);
  });

  /** Current audit retention window (days; 0 = keep forever). */
  app.get('/api/v1/admin/audit/retention', async (req, reply) => {
    if (!(await requirePermission(req, 'audit', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { days: await getConfigNumber(AUDIT_RETENTION_KEY, 0) };
  });

  /** Set the retention window; the scheduler then prunes on its own cadence. */
  app.post('/api/v1/admin/audit/retention', async (req, reply) => {
    if (!(await requirePermission(req, 'audit', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { days } = (req.body ?? {}) as { days?: unknown };
    const parsed = validateRetentionDays(days);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    await setConfigValue(AUDIT_RETENTION_KEY, String(parsed.days));
    await auditFromReq(req, 'audit.retention', undefined, undefined, { days: parsed.days });
    return { days: parsed.days };
  });

  /** Purge now, honouring the stored window (0 = keep forever → purge nothing). */
  app.post('/api/v1/admin/audit/purge', async (req, reply) => {
    if (!(await requirePermission(req, 'audit', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const days = await getConfigNumber(AUDIT_RETENTION_KEY, 0);
    const purged = await purgeOldAudit(days);
    await auditFromReq(req, 'audit.purge', undefined, undefined, { days, purged });
    return { days, purged };
  });
}
