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
  const allowedRead = async (req: FastifyRequest) =>
    options.authorizeRead ? options.authorizeRead(req) : !!(await requirePermission(req, 'audit', 'read'));

  app.get('/api/v1/admin/audit', async (req, reply) => {
    if (!(await allowedRead(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { limit, offset, action } = (req.query ?? {}) as { limit?: string; offset?: string; action?: string };
    const take = paginationLimit(limit, 50, 200);
    const skip = paginationOffset(offset);
    const where: Prisma.AuditLogWhereInput | undefined = action ? { action } : undefined;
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
    return { entries: [...new Map(entries.map((entry) => [entry.id, entry])).values()], total, limit: take, offset: skip };
  });

  /** Distinct action names seen so far — powers the filter dropdown. */
  app.get('/api/v1/admin/audit/actions', async (req, reply) => {
    if (!(await requirePermission(req, 'audit', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const rows = await prisma.auditLog.groupBy({ by: ['action'], _count: true });
    return { actions: rows.map((r) => ({ action: r.action, count: r._count })).sort((a, b) => a.action.localeCompare(b.action)) };
  });

  /** CSV export of the log (roadmap item in docs/ADMIN.md §1). */
  app.get('/api/v1/admin/audit/export', async (req, reply) => {
    if (!(await requirePermission(req, 'audit', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const { limit, action } = (req.query ?? {}) as { limit?: string; action?: string };
    const take = paginationLimit(limit, 1000, 10_000);
    const entries = await prisma.auditLog.findMany({
      where: action ? { action } : undefined,
      orderBy: { createdAt: 'desc' },
      take,
    });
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
