/**
 * Source rate-limit "tremometer" — how close each ingest source is to refusing
 * us (429 / rate-limited / throttled).
 *
 * Everything on this board is derived from the `IngestJob` ledger, which is the
 * only place a run is ever recorded. Nothing is estimated: a source that has
 * never run reports `null` timestamps and zero counts, and a throttle is only
 * claimed when a run's own message says so.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { SOURCES } from './sourcer';

/**
 * A run message that says the upstream pushed back.
 *
 * A bare `429` is only a throttle when it stands as a token — the start of the
 * message, or after whitespace / `(` / `:`. `429/500 ذخیره شد` is a successful
 * save summary ("429/500 saved") and must not be counted as push-back. The
 * negative lookahead also excludes single runs such as `429/1`: a fraction,
 * not an HTTP status.
 */
export const THROTTLE_PATTERN = /((?:^|[\s:(])429\b(?![/\d])|rate.?limit|too many|throttl|slow down)/i;

/** Broad, cheap DB-side prefilter for the exact pattern above. */
export const THROTTLE_SEARCH_TERMS = ['429', 'rate', 'too many', 'throttl', 'slow down'] as const;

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
  /**
   * True when a bounded ledger query hit `MAX_RUNS_PER_SOURCE`. The window
   * counts are then lower bounds, not exact; `lastThrottleAt` still comes from
   * its own (independent) query.
   */
  capped: boolean;
}

export interface SourceHealthRow extends SourceRunSummary {
  key: string;
  label: string;
}

/**
 * Pure aggregation over one source's ledger rows. `now` is injected so the
 * 24-hour window is testable; a run exactly 24 hours old still counts (the
 * window is inclusive at the boundary). `capped` is carried through so a caller
 * can flag inexact counts without the pure helper talking to a database.
 */
export function summarizeRuns(runs: RunLedgerRow[], now: Date | number, capped = false): SourceRunSummary {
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
    capped,
  };
}

/** The bounded ledger reads the board needs, behind a small test seam. */
export interface SourceHealthDb {
  recentRuns(source: string, since: Date): Promise<RunLedgerRow[]>;
  newestRun(source: string): Promise<RunLedgerRow | null>;
  /** Broad prefilter rows, newest first; the caller confirms with THROTTLE_PATTERN. */
  throttledCandidates(source: string, terms: readonly string[]): Promise<RunLedgerRow[]>;
}

const SELECT = { id: true, source: true, status: true, message: true, createdAt: true } as const;

export const prismaSourceHealthDb: SourceHealthDb = {
  async recentRuns(source, since) {
    return prisma.ingestJob.findMany({
      where: { source, createdAt: { gte: since } },
      select: SELECT,
      orderBy: { createdAt: 'desc' },
      take: MAX_RUNS_PER_SOURCE,
    });
  },
  async newestRun(source) {
    return prisma.ingestJob.findFirst({
      where: { source },
      select: SELECT,
      orderBy: { createdAt: 'desc' },
    });
  },
  async throttledCandidates(source, terms) {
    return prisma.ingestJob.findMany({
      where: {
        source,
        OR: terms.map((contains) => ({ message: { contains, mode: 'insensitive' as const } })),
      },
      select: SELECT,
      orderBy: { createdAt: 'desc' },
      take: MAX_RUNS_PER_SOURCE,
    });
  },
};

/**
 * One row per *registered* source — including sources with no runs at all, so a
 * source that silently stopped running is visible instead of absent.
 */
export async function sourceHealthBoard(
  now: Date = new Date(),
  db: SourceHealthDb = prismaSourceHealthDb,
): Promise<SourceHealthRow[]> {
  const since = new Date(now.getTime() - WINDOW_MS);
  const board: SourceHealthRow[] = new Array(SOURCES.length);
  const loadOne = async (source: (typeof SOURCES)[number]): Promise<SourceHealthRow> => {
    // The third query is independent of the capped 24h window: a source with
    // thousands of runs must still report when it was last actually throttled.
    const [recent, newest, candidates] = await Promise.all([
      db.recentRuns(source.key, since),
      db.newestRun(source.key),
      db.throttledCandidates(source.key, THROTTLE_SEARCH_TERMS),
    ]);
    const runs: RunLedgerRow[] =
      newest && !recent.some((r) => r.id === newest.id) ? [...recent, newest] : recent;
    const summary = summarizeRuns(runs, now);

    // Broad prefilter rows are confirmed with the exact pattern in JS so the
    // DB stays cheap without changing what counts as a throttle.
    const candidate = candidates.find((r) => THROTTLE_PATTERN.test(r.message ?? ''))?.createdAt ?? null;
    const lastThrottleAt = candidate && (!summary.lastThrottleAt || candidate > summary.lastThrottleAt)
      ? candidate
      : summary.lastThrottleAt;
    const capped =
      recent.length >= MAX_RUNS_PER_SOURCE || candidates.length >= MAX_RUNS_PER_SOURCE;

    return { key: source.key, label: source.label, ...summary, lastThrottleAt, capped };
  };

  // Bounded concurrency across sources: parallel enough to hide query latency,
  // small enough not to exhaust the DB pool when many sources are registered.
  const CONCURRENCY = 4;
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= SOURCES.length) return;
      board[index] = await loadOne(SOURCES[index]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, SOURCES.length) }, () => worker()),
  );
  return board;
}

export interface SourceHealthRouteOptions {
  /** Test seam only; production always goes through `requirePermission`. */
  authorize?: (req: FastifyRequest) => boolean | Promise<boolean>;
  /** Test seam only; defaults to the real Prisma-backed ledger reads. */
  db?: SourceHealthDb;
  /** Test seam only; defaults to the wall clock. */
  now?: () => Date;
}

export const DB_UNAVAILABLE_ERROR = 'سرویس موقتاً در دسترس نیست؛ دوباره تلاش کن.';

export function registerSourceHealthRoutes(app: FastifyInstance, options: SourceHealthRouteOptions = {}) {
  app.get('/api/v1/admin/source-health', async (req, reply) => {
    const allowed = options.authorize
      ? await options.authorize(req)
      : !!(await requirePermission(req, 'sources', 'read'));
    if (!allowed) return reply.code(403).send({ error: 'unauthorized' });
    try {
      return { sources: await sourceHealthBoard(options.now?.() ?? new Date(), options.db ?? prismaSourceHealthDb) };
    } catch {
      return reply.code(503).send({ error: DB_UNAVAILABLE_ERROR });
    }
  });
}
