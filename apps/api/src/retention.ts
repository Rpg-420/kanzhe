import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission, type AdminModule } from './acl';
import { auditFromReq } from './audit';
import { getConfigNumber, setConfigValue } from './config';

/**
 * Data retention controls (docs/ADMIN.md — retention policy).
 *
 * Two high-volume, low-value tables are pruned on a configurable day window:
 * `PlayEvent` (listening history) and `SearchQuery` (zero-hit searches). A
 * window of `0` (or any non-positive/invalid value) means "keep forever" and
 * prunes nothing. Every window is read from `Config` via `getConfigNumber`, so
 * an unset row falls back to a documented default.
 *
 * `POST /admin/retention/apply` is a DRY RUN unless the caller sends
 * `confirm: true` — the same plan is returned either way, so an operator can
 * review the projected row counts before anything is deleted.
 */

export const RETENTION_MODULE: AdminModule = 'config';
const DAY_MS = 86_400_000;

export const PLAY_EVENT_RETENTION_KEY = '***';
export const SEARCH_QUERY_RETENTION_KEY = '***';
export const DEFAULT_PLAY_EVENT_DAYS = 365;
export const DEFAULT_SEARCH_QUERY_DAYS = 180;

export type RetentionTargetKey = 'playEvent' | 'searchQuery';

export interface RetentionTarget {
  key: RetentionTargetKey;
  /** Model name shown in the panel. */
  model: string;
  dateField: 'playedAt' | 'createdAt';
  configKey: string;
  defaultDays: number;
  labelFa: string;
}

export const RETENTION_TARGETS: readonly RetentionTarget[] = [
  { key: 'playEvent', model: 'PlayEvent', dateField: 'playedAt', configKey: PLAY_EVENT_RETENTION_KEY, defaultDays: DEFAULT_PLAY_EVENT_DAYS, labelFa: 'رویدادهای پخش' },
  { key: 'searchQuery', model: 'SearchQuery', dateField: 'createdAt', configKey: SEARCH_QUERY_RETENTION_KEY, defaultDays: DEFAULT_SEARCH_QUERY_DAYS, labelFa: 'جستجوها' },
];

/**
 * Pure: the cutoff instant for a day window, or `null` when nothing should be
 * pruned. `Math.floor` keeps a fractional day from deleting a few extra hours.
 */
export function retentionCutoff(days: number, now: Date): Date | null {
  if (!Number.isFinite(days) || days <= 0) return null;
  return new Date(now.getTime() - Math.floor(days) * DAY_MS);
}

export interface RetentionPlanRow {
  key: RetentionTargetKey;
  model: string;
  dateField: string;
  configKey: string;
  labelFa: string;
  days: number;
  /** ISO timestamp, or null when the window keeps everything. */
  cutoff: string | null;
  /** Rows older than the cutoff — the projected deletes for a confirmed run. */
  projectedDeletes: number;
}

/**
 * Pure: assemble the retention plan from the configured windows and the
 * already-counted old rows. Keeping the date math here makes it unit-testable
 * without touching the database or the clock.
 */
export function buildRetentionPlan(
  windows: Record<RetentionTargetKey, number>,
  oldCounts: Record<RetentionTargetKey, number>,
  now: Date = new Date(),
): RetentionPlanRow[] {
  return RETENTION_TARGETS.map((t) => {
    const days = windows[t.key];
    const cutoff = retentionCutoff(days, now);
    return {
      key: t.key,
      model: t.model,
      dateField: t.dateField,
      configKey: t.configKey,
      labelFa: t.labelFa,
      days,
      cutoff: cutoff ? cutoff.toISOString() : null,
      projectedDeletes: cutoff ? (oldCounts[t.key] ?? 0) : 0,
    };
  });
}

/** Read every window from Config, falling back to the documented defaults. */
export async function currentRetentionWindows(): Promise<Record<RetentionTargetKey, number>> {
  const out = {} as Record<RetentionTargetKey, number>;
  for (const t of RETENTION_TARGETS) out[t.key] = await getConfigNumber(t.configKey, t.defaultDays);
  return out;
}

/** Count rows older than each cutoff; 0 for a "keep forever" window. */
export async function countOldRows(
  windows: Record<RetentionTargetKey, number>,
  now: Date = new Date(),
): Promise<Record<RetentionTargetKey, number>> {
  const out = {} as Record<RetentionTargetKey, number>;
  for (const t of RETENTION_TARGETS) {
    const cutoff = retentionCutoff(windows[t.key], now);
    if (!cutoff) { out[t.key] = 0; continue; }
    out[t.key] = t.key === 'playEvent'
      ? await prisma.playEvent.count({ where: { playedAt: { lt: cutoff } } })
      : await prisma.searchQuery.count({ where: { createdAt: { lt: cutoff } } });
  }
  return out;
}

async function buildCurrentPlan(now: Date = new Date()) {
  const windows = await currentRetentionWindows();
  const oldCounts = await countOldRows(windows, now);
  return { windows, plan: buildRetentionPlan(windows, oldCounts, now) };
}

/** Validate a single window edit (pure). */
export function validateRetentionDays(raw: unknown): { ok: true; days: number } | { ok: false; error: string } {
  // `Number('')` and `Number(null)` are both 0 = "keep forever"; neither is a
  // real edit. Reject them instead of silently switching the window off.
  if (typeof raw !== 'number' && typeof raw !== 'string') return { ok: false, error: 'days الزامی است.' };
  if (typeof raw === 'string' && raw.trim() === '') return { ok: false, error: 'days الزامی است.' };
  const days = Number(raw);
  if (!Number.isFinite(days) || days < 0 || !Number.isInteger(days)) {
    return { ok: false, error: 'days باید عددی صحیح و ≥ ۰ باشد.' };
  }
  return { ok: true, days };
}

export async function registerRetentionRoutes(app: FastifyInstance) {
  /** Config keys + projected row counts, without deleting anything. */
  app.get('/api/v1/admin/retention', async (req, reply) => {
    if (!(await requirePermission(req, RETENTION_MODULE, 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const { windows, plan } = await buildCurrentPlan();
    return { windows, targets: RETENTION_TARGETS, plan };
  });

  /**
   * Apply retention. Dry-run by default; only `confirm:true` deletes. The plan
   * (with its projected counts) is returned in both modes so the UI can show
   * exactly what a confirmation would remove.
   */
  app.post('/api/v1/admin/retention/apply', async (req, reply) => {
    if (!(await requirePermission(req, RETENTION_MODULE, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { confirm } = (req.body ?? {}) as { confirm?: unknown };
    const { windows, plan } = await buildCurrentPlan();
    if (confirm !== true) return { dryRun: true, applied: false, plan };

    const deleted = {} as Record<RetentionTargetKey, number>;
    for (const t of RETENTION_TARGETS) {
      const cutoff = retentionCutoff(windows[t.key], new Date());
      if (!cutoff) { deleted[t.key] = 0; continue; }
      deleted[t.key] = t.key === 'playEvent'
        ? (await prisma.playEvent.deleteMany({ where: { playedAt: { lt: cutoff } } })).count
        : (await prisma.searchQuery.deleteMany({ where: { createdAt: { lt: cutoff } } })).count;
    }
    await auditFromReq(req, 'retention.apply', undefined, undefined, { plan, deleted });
    return { dryRun: false, applied: true, plan, deleted };
  });

  /**
   * Edit a day window. Lives here (rather than in config.ts) because the
   * generic config flag route only accepts declared booleans and would clobber
   * these numeric keys. Gated by the same `config:write` permission.
   */
  app.post('/api/v1/admin/retention/config', async (req, reply) => {
    if (!(await requirePermission(req, RETENTION_MODULE, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { key, days: raw } = (req.body ?? {}) as { key?: unknown; days?: unknown };
    const target = RETENTION_TARGETS.find((t) => t.key === key);
    if (!target) return reply.code(400).send({ error: 'unknown retention target' });
    const parsed = validateRetentionDays(raw);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    const before = await getConfigNumber(target.configKey, target.defaultDays);
    await setConfigValue(target.configKey, String(parsed.days));
    await auditFromReq(req, 'retention.config', { type: 'config', id: target.configKey }, { days: before }, { days: parsed.days });
    const { windows, plan } = await buildCurrentPlan();
    return { windows, plan };
  });
}
