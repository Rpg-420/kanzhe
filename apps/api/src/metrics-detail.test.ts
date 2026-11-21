import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import {
  SERIES_DAYS,
  assembleDashboard,
  dayKey,
  fillDays,
  groupPlayEventsByDay,
  loadDbFacts,
  registerMetricsDetailRoutes,
  startOfToday,
  type DashboardFacts,
  type MetricsDashboard,
  type MetricsDb,
} from './metrics-detail';
import { inc, resetMetrics } from './observability';
import { WEBHOOK_DLQ_WHERE } from './webhooks';
import { MAX_DELIVERY_ATTEMPTS } from './retry';

const NOW = new Date(2026, 10, 21, 15, 45, 30); // 2026-11-21, local time

/** A DB seam that fails loudly; only the methods an override supplies answer. */
function makeDb(overrides: Partial<MetricsDb> = {}): MetricsDb {
  const boom = async (): Promise<never> => { throw new Error('DB must not be touched'); };
  return {
    userCount: boom,
    trackCount: boom,
    playEventCountSince: boom,
    webhookDlqCount: boom,
    ingestFailureCountSince: boom,
    playEventByDaySince: boom,
    ...overrides,
  };
}

// ── pure helpers ──────────────────────────────────────────────────────────

test('startOfToday and dayKey use local calendar days', () => {
  assert.equal(dayKey(NOW), '2026-11-21');
  assert.equal(dayKey(new Date(2026, 0, 2, 23, 59)), '2026-01-02');
  const midnight = startOfToday(NOW);
  assert.equal(midnight.getFullYear(), 2026);
  assert.equal(midnight.getMonth(), 10);
  assert.equal(midnight.getDate(), 21);
  assert.equal(midnight.getHours(), 0);
  assert.equal(midnight.getMinutes(), 0);
  assert.equal(midnight.getTime(), NOW.getTime() - (15 * 60 + 45) * 60_000 - 30_000);
});

test('fillDays returns exactly N consecutive days ending today, filling gaps', () => {
  const points = fillDays([
    { day: '2026-11-21', plays: 3 },
    { day: '2026-11-20', plays: 2 },
    { day: '2026-11-20', plays: 1 },
    { day: '2026-11-07', plays: 99 }, // before the window
    { day: '2026-11-22', plays: 99 }, // after the window
  ], SERIES_DAYS, NOW);

  assert.equal(points.length, 14);
  assert.equal(points[0].day, '2026-11-08');
  assert.equal(points[13].day, '2026-11-21');
  assert.ok(points.slice(0, 12).every((p) => p.plays === 0));
  assert.equal(points[12].plays, 3); // duplicate day summed
  assert.equal(points[13].plays, 3);
  assert.deepEqual(fillDays([], 0, NOW), []);
});

test('fillDays crosses month and year boundaries without shifting a bucket', () => {
  const points = fillDays([], 3, new Date(2027, 0, 2, 12, 0));
  assert.deepEqual(points.map((p) => p.day), ['2026-12-31', '2027-01-01', '2027-01-02']);
});

test('groupPlayEventsByDay buckets raw instants into local days, agreeing with fillDays (non-UTC TZ)', (t) => {
  const originalTz = process.env.TZ;
  t.after(() => { process.env.TZ = originalTz; });
  process.env.TZ = 'Asia/Tehran'; // UTC+03:30, no DST

  // All three instants are 2026-05-01 in UTC; the last two cross Iranian
  // midnight. A UTC SQL date_trunc would report one bucket of three here.
  const rows = [
    { playedAt: new Date('2026-05-01T20:00:00Z') }, // 23:30 local, 05-01
    { playedAt: new Date('2026-05-01T20:29:59Z') }, // 23:59:59 local, 05-01
    { playedAt: new Date('2026-05-01T20:30:00Z') }, // 00:00 local, 05-02
  ];
  const buckets = groupPlayEventsByDay(rows);
  assert.deepEqual(buckets, [
    { day: '2026-05-01', plays: 2 },
    { day: '2026-05-02', plays: 1 },
  ]);

  const now = new Date('2026-05-01T21:00:00Z'); // 00:30 local, 05-02
  assert.deepEqual(fillDays(buckets, 2, now), buckets);
  assert.equal(dayKey(now), '2026-05-02');
});

test('assembleDashboard is a pure join and copies its inputs', () => {
  const metrics = { counters: [{ name: 'plays_total', total: 2, byLabel: { 'source=local': 2 } }] };
  const facts: DashboardFacts = {
    counts: { users: 7, tracks: 42, playsToday: 5, webhookDlq: 2, sourceFailures24h: 4 },
    byDay: [{ day: '2026-11-21', plays: 9 }],
  };

  const out = assembleDashboard(metrics, facts, NOW);
  assert.equal(out.generatedAt, NOW.toISOString());
  assert.deepEqual(out.window, { days: 1, from: '2026-11-21', to: '2026-11-21' });
  assert.deepEqual(out.counts, facts.counts);
  assert.deepEqual(out.byDay, facts.byDay);
  assert.deepEqual(out.counters, metrics.counters);

  facts.counts.users = 999;
  facts.byDay[0].plays = 999;
  metrics.counters[0].total = 999;
  metrics.counters[0].byLabel['source=local'] = 999;
  assert.equal(out.counts.users, 7);
  assert.equal(out.byDay[0].plays, 9);
  assert.equal(out.counters[0].total, 2);
  assert.equal(out.counters[0].byLabel['source=local'], 2);
});

// ── DB aggregation with an injected seam (no database) ───────────────────

test('loadDbFacts uses the right windows and returns 14 zero-filled days', async () => {
  const seen: Record<string, Date> = {};
  const db = makeDb({
    async userCount() { return 12; },
    async trackCount() { return 345; },
    async playEventCountSince(since) { seen.plays = since; return 8; },
    async webhookDlqCount() { return 2; },
    async ingestFailureCountSince(since) { seen.failures = since; return 3; },
    async playEventByDaySince(since) {
      seen.series = since;
      return [{ day: '2026-11-21', plays: 8 }];
    },
  });

  const facts = await loadDbFacts(db, NOW);
  assert.deepEqual(facts.counts, {
    users: 12, tracks: 345, playsToday: 8, webhookDlq: 2, sourceFailures24h: 3,
  });
  assert.equal(dayKey(seen.plays), '2026-11-21');
  assert.equal(seen.plays.getHours(), 0);
  assert.equal(dayKey(seen.series), '2026-11-08');
  assert.equal(seen.series.getHours(), 0);
  assert.equal(dayKey(seen.failures), '2026-11-20');
  assert.equal(seen.failures.getHours(), NOW.getHours());
  assert.equal(facts.byDay.length, 14);
  assert.equal(facts.byDay[13].plays, 8);
  assert.equal(facts.byDay[0].plays, 0);
});

test('the webhookDlq card shares the exhausted-attempts DLQ definition', () => {
  assert.deepEqual(WEBHOOK_DLQ_WHERE, { status: 'FAILED', attempts: { gte: MAX_DELIVERY_ATTEMPTS } });
});

// ── route integration (real Fastify, injected auth + DB) ─────────────────

test('GET /api/v1/admin/metrics/dashboard joins counters and DB facts for an authorized caller', async (t) => {
  resetMetrics();
  inc('plays_total', { source: 'local' });
  const db = makeDb({
    async userCount() { return 12; },
    async trackCount() { return 345; },
    async playEventCountSince() { return 8; },
    async webhookDlqCount() { return 2; },
    async ingestFailureCountSince() { return 3; },
    async playEventByDaySince() { return [{ day: '2026-11-21', plays: 8 }]; },
  });
  const app: FastifyInstance = Fastify();
  await registerMetricsDetailRoutes(app, { authorize: async () => true, db, now: () => NOW });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/metrics/dashboard' });
  assert.equal(res.statusCode, 200);
  const body = res.json() as MetricsDashboard;
  assert.equal(body.generatedAt, NOW.toISOString());
  assert.deepEqual(body.window, { days: 14, from: '2026-11-08', to: '2026-11-21' });
  assert.deepEqual(body.counts, {
    users: 12, tracks: 345, playsToday: 8, webhookDlq: 2, sourceFailures24h: 3,
  });
  assert.equal(body.byDay.length, 14);
  assert.equal(body.byDay[13].plays, 8);
  assert.deepEqual(body.counters, [{ name: 'plays_total', total: 1, byLabel: { 'source=local': 1 } }]);
});

test('GET /api/v1/admin/metrics/dashboard is 403 without credentials and never reads the DB', async (t) => {
  // Real requirePermission with no credentials resolves to null before any
  // query; the throwing seam proves no DB read happened on the denied path.
  const app: FastifyInstance = Fastify();
  await registerMetricsDetailRoutes(app, { db: makeDb(), now: () => NOW });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/metrics/dashboard' });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.json(), { error: 'unauthorized' });
});

test('a rejected authorize hook short-circuits before any DB read', async (t) => {
  const app: FastifyInstance = Fastify();
  await registerMetricsDetailRoutes(app, { authorize: async () => false, db: makeDb() });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/metrics/dashboard' });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.json(), { error: 'unauthorized' });
});

test('GET /api/v1/admin/metrics/dashboard answers 503 when a DB read fails', async (t) => {
  const app: FastifyInstance = Fastify();
  await registerMetricsDetailRoutes(app, {
    authorize: async () => true,
    db: makeDb({ async userCount() { throw new Error('db down'); } }),
    now: () => NOW,
  });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/metrics/dashboard' });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.json(), { error: 'سرویس موقتاً در دسترس نیست؛ دوباره تلاش کن.' });
});
