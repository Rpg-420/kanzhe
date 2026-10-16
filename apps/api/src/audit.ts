import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { requirePermission } from './acl';
import { getConfigNumber, setConfigValue } from './config';

/** Settings key for the audit retention window (days; 0 = keep forever). */
export const AUDIT_RETENTION_KEY = 'auditRetentionDays';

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
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const res = await prisma.auditLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return res.count;
}

export async function registerAuditRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/audit', async (req, reply) => {
    if (!(await requirePermission(req, 'audit', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const { limit, action } = (req.query ?? {}) as { limit?: string; action?: string };
    const take = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const entries = await prisma.auditLog.findMany({
      where: action ? { action } : undefined,
      orderBy: { createdAt: 'desc' },
      take,
    });
    return { entries };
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
    const take = Math.min(Math.max(Number(limit) || 1000, 1), 10_000);
    const entries = await prisma.auditLog.findMany({
      where: action ? { action } : undefined,
      orderBy: { createdAt: 'desc' },
      take,
    });
    const csvCell = (v: unknown): string => {
      const s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
      return `"${s.replace(/"/g, '""')}"`;
    };
    const header = ['createdAt', 'actorEmail', 'action', 'targetType', 'targetId', 'before', 'after', 'meta'].map(csvCell).join(',');
    const rows = entries.map((e) =>
      [e.createdAt.toISOString(), e.actorEmail, e.action, e.targetType, e.targetId, e.before, e.after, e.meta].map(csvCell).join(','),
    );
    const csv = '\uFEFF' + [header, ...rows].join('\r\n'); // BOM so Excel reads UTF-8/Persian
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="jamio-audit-${new Date().toISOString().slice(0, 10)}.csv"`)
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
    const n = Number(days);
    if (!Number.isFinite(n) || n < 0) return reply.code(400).send({ error: 'days باید عددی ≥ ۰ باشد.' });
    await setConfigValue(AUDIT_RETENTION_KEY, String(Math.floor(n)));
    await auditFromReq(req, 'audit.retention', undefined, undefined, { days: Math.floor(n) });
    return { days: Math.floor(n) };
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
