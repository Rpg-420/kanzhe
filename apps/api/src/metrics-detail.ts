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
  /** Dead-letter webhook deliveries (status FAILED). */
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
    // WebhookDelivery rows left in FAILED are the dead-letter queue: the schema
    // keeps them with attempts + nextAttemptAt so a retry sweep can recover.
    return prisma.webhookDelivery.count({ where: { status: 'FAILED' } });
  },
  async ingestFailureCountSince(since) {
    return prisma.ingestJob.count({ where: { status: 'FAILED', createdAt: { gte: since } } });
  },
  async playEventByDaySince(since) {
    const rows = await prisma.$queryRaw<Array<{ day: string; plays: number }>>`
      SELECT to_char(date_trunc('day', "playedAt"), 'YYYY-MM-DD') AS day, COUNT(*)::int AS plays
      FROM "PlayEvent"
      WHERE "playedAt" >= ${since}
      GROUP BY 1
      ORDER BY 1
    `;
    return rows.map((row) => ({ day: row.day, plays: Number(row.plays) }));
  },
};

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

/**
 * GET /api/v1/admin/metrics/dashboard — same 403 shape as the rest of the
 * admin surface. The permission check runs before any DB read.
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
    const facts = await loadDbFacts(options.db ?? prismaMetricsDb, now);
    return assembleDashboard(snapshot(), facts, now);
  });
}
