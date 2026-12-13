/**
 * Admin metrics *detail* board — the small complement to `/admin/metrics`.
 *
 * `observability.ts` owns an in-memory counter registry and the plain snapshot
 * endpoint. This module reads that registry (never writes it) and joins it with
 * a handful of cheap, real aggregates from the DB, plus one PlayEvent-per-day
 * series for the last 14 days. Every aggregation is a pure helper with an
 * injected clock / DB seam, so the whole module is unit-testable without a
 * database. Nothing here estimates or invents a number: an empty table yields
 * zero, and missing days in the series are explicitly filled with zero.
 *
 * Registration in the bootstrap is owned by the caller; importing this file
 * has no side effects beyond constructing the (unconnected) Prisma client.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { snapshot, type CounterSnapshotEntry, type MetricsSnapshot } from './observability';
import { WEBHOOK_DLQ_WHERE } from './webhooks';

const DAY = 24 * 60 * 60 * 1000;

/** How many daily buckets the chart shows (today included). */
export const SERIES_DAYS = 14;

export interface DayPoint {
  /** Local calendar day, `YYYY-MM-DD`. */
  day: string;
  plays: number;
}

export interface DbCounts {
  /** All accounts. */
  users: number;
  /** All playable tracks. */
  tracks: number;
  /** PlayEvent rows since local midnight. */
  playsToday: number;
  /** Dead-letter webhook deliveries (exhausted attempts, status FAILED). */
  webhookDlq: number;
  /** FAILED ingest runs in the trailing 24 hours. */
  sourceFailures24h: number;
}

export interface DashboardFacts {
  counts: DbCounts;
  byDay: DayPoint[];
}

export interface MetricsDashboard {
  /** ISO timestamp of the read, so the panel can show its freshness. */
  generatedAt: string;
  window: { days: number; from: string; to: string };
  counts: DbCounts;
  byDay: DayPoint[];
  counters: CounterSnapshotEntry[];
}

// ── pure helpers ──────────────────────────────────────────────────────────

export function asDate(value: Date | number): Date {
  return value instanceof Date ? value : new Date(value);
}

/** Local midnight that starts the day containing `now`. */
export function startOfToday(now: Date | number = new Date()): Date {
  const d = asDate(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Stable local-calendar day key (the same shape the SQL `to_char` produces). */
export function dayKey(value: Date | number): string {
  const d = asDate(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Local midnight that starts the month containing `now`. */
export function startOfMonth(now: Date | number = new Date()): Date {
  const d = asDate(now);
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

/** Stable local-calendar month key (`YYYY-MM`) — the monthly recap's dedupe key. */
export function monthKey(value: Date | number): string {
  const d = asDate(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Group raw PlayEvent timestamps into local-calendar day buckets.
 *
 * The DB stores `playedAt` as an absolute instant; `to_char(date_trunc('day',
 * …))` buckets it in the *server's* timezone (UTC in production), which
 * disagrees with the local `dayKey()` used everywhere else in this module and
 * with `playsToday`. Bucketing the raw rows here makes both sides use the same
 * app timezone and removes the midnight boundary error entirely.
 */
export function groupPlayEventsByDay(rows: readonly { playedAt: Date | string | number }[]): DayPoint[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const key = dayKey(row.playedAt instanceof Date ? row.playedAt : new Date(row.playedAt));
    totals.set(key, (totals.get(key) ?? 0) + 1);
  }
  return [...totals.entries()].map(([day, plays]) => ({ day, plays }));
}

/**
 * Fill gaps in a sparse `GROUP BY day` result so the chart has exactly `days`
 * points, oldest first, ending today. Rows outside the window are ignored and
 * duplicate keys are summed, which keeps the helper honest if a caller passes
 * an unfiltered query result.
 */
export function fillDays(rows: DayPoint[], days: number, now: Date | number = new Date()): DayPoint[] {
  if (days <= 0) return [];
  const totals = new Map<string, number>();
  for (const row of rows) {
    const n = Number(row.plays);
    if (!Number.isFinite(n)) continue;
    totals.set(row.day, (totals.get(row.day) ?? 0) + n);
  }
  const today = startOfToday(now);
  const out: DayPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    // Calendar arithmetic (not millisecond arithmetic) so month boundaries and
    // daylight-saving transitions cannot shift a bucket.
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = dayKey(d);
    out.push({ day: key, plays: totals.get(key) ?? 0 });
  }
  return out;
}

/**
 * The one pure step that joins counters, DB facts and the series. It copies
 * its inputs so a caller cannot mutate the returned dashboard through them.
 */
export function assembleDashboard(
  metrics: MetricsSnapshot,
  facts: DashboardFacts,
  now: Date | number = new Date(),
): MetricsDashboard {
  const generatedAt = asDate(now).toISOString();
  const first = facts.byDay[0]?.day;
  const last = facts.byDay[facts.byDay.length - 1]?.day;
  return {
    generatedAt,
    window: { days: facts.byDay.length, from: first ?? '', to: last ?? '' },
    counts: { ...facts.counts },
    byDay: facts.byDay.map((point) => ({ day: point.day, plays: point.plays })),
    counters: metrics.counters.map((counter) => ({
      name: counter.name,
      total: counter.total,
      byLabel: { ...counter.byLabel },
    })),
  };
}

// ── DB seam ───────────────────────────────────────────────────────────────

/**
 * Every DB read the dashboard makes, behind one small interface. Tests provide
 * a fake and never open a connection; production uses `prismaMetricsDb`.
 */
export interface MetricsDb {
  userCount(): Promise<number>;
  trackCount(): Promise<number>;
  playEventCountSince(since: Date): Promise<number>;
  webhookDlqCount(): Promise<number>;
  ingestFailureCountSince(since: Date): Promise<number>;
  playEventByDaySince(since: Date): Promise<DayPoint[]>;
}

export const prismaMetricsDb: MetricsDb = {
  async userCount() {
    return prisma.user.count();
  },
  async trackCount() {
    return prisma.track.count();
  },
  async playEventCountSince(since) {
    return prisma.playEvent.count({ where: { playedAt: { gte: since } } });
  },
  async webhookDlqCount() {
    // "Dead letter" means the delivery exhausted its retries — a FAILED row
    // still inside its backoff window is expected and not operator attention.
    // The shared predicate lives in webhooks.ts so the dashboard card, the
    // webhook list and the dead queue all agree on what DLQ means.
    return prisma.webhookDelivery.count({ where: WEBHOOK_DLQ_WHERE });
  },
  async ingestFailureCountSince(since) {
    return prisma.ingestJob.count({ where: { status: 'FAILED', createdAt: { gte: since } } });
  },
  async playEventByDaySince(since) {
    // Bucket in SQL instead of loading every play event into Node. The app's
    // resolved IANA zone is passed explicitly so the day key matches dayKey()
    // (which uses the same Node timezone) instead of the server's default zone.
    const tz = await dbTimeZone();
    const rows = await prisma.$queryRaw<Array<{ day: string; plays: bigint }>>`
      SELECT to_char((("playedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz})::date, 'YYYY-MM-DD') AS day,
             COUNT(*)::bigint AS plays
      FROM "PlayEvent"
      WHERE "playedAt" >= ${since}
      GROUP BY 1
      ORDER BY 1
    `;
    return rows.map((row) => ({ day: row.day, plays: Number(row.plays) }));
  },
};

/**
 * The app's own IANA zone, but only if Postgres will accept the name.
 *
 * `Intl` reports `Etc/Unknown` whenever the `TZ` env var is unresolvable — and
 * `process.env.TZ = undefined` *writes the string "undefined"*, which is exactly
 * how a test that restores a saved TZ can poison the whole process. Feeding
 * that name to `AT TIME ZONE` makes Postgres raise 22023 and turns the entire
 * metrics dashboard into a 500, so anything ICU cannot map falls back to UTC.
 */
export function appTimeZone(fallback = 'UTC'): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (typeof zone !== 'string' || zone.length === 0) return fallback;
  try {
    // Constructing the formatter is the validity check: `Etc/Unknown`,
    // `undefined` and `Europe/Nowhere` all throw here.
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone || fallback;
  } catch {
    return fallback;
  }
}

/** The zone name this database itself knows; resolved once, then cached. */
let cachedDbTimeZone: string | null = null;
async function dbTimeZone(): Promise<string> {
  if (cachedDbTimeZone) return cachedDbTimeZone;
  const preferred = appTimeZone();
  try {
    // ICU and Postgres ship different tzdata, so ask the server what it accepts
    // rather than trusting the runtime. On failure, keep the preferred zone:
    // the fallback exists for unresolvable names, not for a flaky lookup.
    const rows = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT name FROM pg_timezone_names WHERE name = ${preferred}
    `;
    cachedDbTimeZone = rows.length > 0 ? preferred : 'UTC';
  } catch {
    cachedDbTimeZone = preferred;
  }
  return cachedDbTimeZone;
}

/** Run all six cheap reads concurrently, then normalise the sparse series. */
export async function loadDbFacts(
  db: MetricsDb = prismaMetricsDb,
  now: Date | number = new Date(),
): Promise<DashboardFacts> {
  const today = startOfToday(now);
  const since24h = new Date(asDate(now).getTime() - DAY);
  const seriesStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (SERIES_DAYS - 1));

  const [users, tracks, playsToday, webhookDlq, sourceFailures24h, rows] = await Promise.all([
    db.userCount(),
    db.trackCount(),
    db.playEventCountSince(today),
    db.webhookDlqCount(),
    db.ingestFailureCountSince(since24h),
    db.playEventByDaySince(seriesStart),
  ]);

  return {
    counts: { users, tracks, playsToday, webhookDlq, sourceFailures24h },
    byDay: fillDays(rows, SERIES_DAYS, now),
  };
}

// ── admin route ───────────────────────────────────────────────────────────

export interface MetricsDetailRouteOptions {
  /** Test seam only; production always goes through `requirePermission`. */
  authorize?: (req: FastifyRequest) => boolean | Promise<boolean>;
  /** Test seam only; defaults to the real Prisma-backed reads. */
  db?: MetricsDb;
  /** Test seam only; defaults to the wall clock. */
  now?: () => Date;
}

export const DB_UNAVAILABLE_ERROR = 'سرویس موقتاً در دسترس نیست؛ دوباره تلاش کن.';

/**
 * GET /api/v1/admin/metrics/dashboard — same 403 shape as the rest of the
 * admin surface. The permission check runs before any DB read; a failed read
 * becomes an explicit 503 instead of leaking a Prisma stack into a 500.
 */
export async function registerMetricsDetailRoutes(
  app: FastifyInstance,
  options: MetricsDetailRouteOptions = {},
): Promise<void> {
  app.get('/api/v1/admin/metrics/dashboard', async (req, reply) => {
    const allowed = options.authorize
      ? await options.authorize(req)
      : !!(await requirePermission(req, 'analytics', 'read'));
    if (!allowed) return reply.code(403).send({ error: 'unauthorized' });

    const now = options.now ? options.now() : new Date();
    try {
      const facts = await loadDbFacts(options.db ?? prismaMetricsDb, now);
      return assembleDashboard(snapshot(), facts, now);
    } catch {
      return reply.code(503).send({ error: DB_UNAVAILABLE_ERROR });
    }
  });
}
