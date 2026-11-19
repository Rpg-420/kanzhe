/**
 * Source rate-limit "tremometer" — how close each ingest source is to refusing
 * us (429 / rate-limited / throttled).
 *
 * Everything on this board is derived from the `IngestJob` ledger, which is the
 * only place a run is ever recorded. Nothing is estimated: a source that has
 * never run reports `null` timestamps and zero counts, and a throttle is only
 * claimed when a run's own message says so.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { SOURCES } from './sourcer';

/** A run message that says the upstream pushed back. */
export const THROTTLE_PATTERN = /((?:^|[\s:(])429\b|rate.?limit|too many|throttl|slow down)/i;

export const WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Cap on rows read per source. A source that ran more than this in a day is
 * already past the point where the exact count matters, and the query must stay
 * bounded.
 */
export const MAX_RUNS_PER_SOURCE = 5000;

export interface RunLedgerRow {
  id?: string;
  source: string;
  status: string;
  message: string | null;
  createdAt: Date;
}

export interface SourceRunSummary {
  /** Newest run of any age (null when the source never ran). */
  lastRunAt: Date | null;
  lastStatus: string | null;
  lastMessage: string | null;
  runs24h: number;
  failures24h: number;
  throttled24h: number;
  /** Newest throttled run of any age — when the last push-back happened. */
  lastThrottleAt: Date | null;
}

export interface SourceHealthRow extends SourceRunSummary {
  key: string;
  label: string;
}

/**
 * Pure aggregation over one source's ledger rows. `now` is injected so the
 * 24-hour window is testable; a run exactly 24 hours old still counts (the
 * window is inclusive at the boundary).
 */
export function summarizeRuns(runs: RunLedgerRow[], now: Date | number): SourceRunSummary {
  const nowMs = typeof now === 'number' ? now : now.getTime();
  const since = nowMs - WINDOW_MS;

  let last: RunLedgerRow | null = null;
  let lastThrottle: RunLedgerRow | null = null;
  let runs24h = 0;
  let failures24h = 0;
  let throttled24h = 0;

  for (const run of runs) {
    const at = run.createdAt.getTime();
    if (!last || at > last.createdAt.getTime()) last = run;
    const throttled = THROTTLE_PATTERN.test(run.message ?? '');
    if (throttled && (!lastThrottle || at > lastThrottle.createdAt.getTime())) lastThrottle = run;
    if (at >= since) {
      runs24h += 1;
      if (run.status === 'FAILED') failures24h += 1;
      if (throttled) throttled24h += 1;
    }
  }

  return {
    lastRunAt: last?.createdAt ?? null,
    lastStatus: last?.status ?? null,
    lastMessage: last?.message ?? null,
    runs24h,
    failures24h,
    throttled24h,
    lastThrottleAt: lastThrottle?.createdAt ?? null,
  };
}

/**
 * One row per *registered* source — including sources with no runs at all, so a
 * source that silently stopped running is visible instead of absent.
 */
export async function sourceHealthBoard(now: Date = new Date()): Promise<SourceHealthRow[]> {
  const since = new Date(now.getTime() - WINDOW_MS);
  const board: SourceHealthRow[] = [];
  for (const source of SOURCES) {
    const select = { id: true, source: true, status: true, message: true, createdAt: true } as const;
    const [recent, newest] = await Promise.all([
      prisma.ingestJob.findMany({
        where: { source: source.key, createdAt: { gte: since } },
        select,
        orderBy: { createdAt: 'desc' },
        take: MAX_RUNS_PER_SOURCE,
      }),
      // One extra row so `lastRunAt`/`lastMessage` stay honest for a source whose
      // last run is older than the window.
      prisma.ingestJob.findFirst({ where: { source: source.key }, select, orderBy: { createdAt: 'desc' } }),
    ]);
    const runs: RunLedgerRow[] =
      newest && !recent.some((r) => r.id === newest.id) ? [...recent, newest] : recent;
    board.push({ key: source.key, label: source.label, ...summarizeRuns(runs, now) });
  }
  return board;
}

export function registerSourceHealthRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/source-health', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { sources: await sourceHealthBoard() };
  });
}
