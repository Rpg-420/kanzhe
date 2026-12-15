import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import {
  SERIES_DAYS,
  appTimeZone,
  assembleDashboard,
  dayKey,
  fillDays,
  groupPlayEventsByDay,
  monthKey,
  startOfMonth,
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

/**
 * Pin the process timezone for one test and hand back the undo.
 *
 * Restoring with `process.env.TZ = saved` is a trap: when the variable was
 * never set, that writes the literal string "undefined", which Intl reports as
 * `Etc/Unknown` and Postgres rejects with `22023` — poisoning every later test
 * in the file (and the SQL bucket check with it).
 */
function pinTimeZone(): () => void {
  const saved = process.env.TZ;
  return () => {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  };
}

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
  const restoreTz = pinTimeZone();
  // Pin the zone instead of trusting the host: CI runs in UTC, where every
  // bucket lands on the same day and the assertion below was meaningless.
  process.env.TZ = 'Asia/Tehran'; // UTC+03:30, no DST
  t.after(restoreTz);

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

test('the SQL day buckets agree with the local calendar days dayKey() produces', async (t) => {
  if (!process.env.DATABASE_URL) return t.skip('needs DATABASE_URL');
  const [{ prisma }, { prismaMetricsDb }] = await Promise.all([import('./db'), import('./metrics-detail')]);
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    return t.skip('database unreachable');
  }
  // `AT TIME ZONE ${tz}` alone treated the stored instant as local wall time and
  // shifted every bucket by the zone offset, so the dashboard series disagreed
  // with `playsToday`. Both sides must name the same days.
  //
  // node:test runs files in parallel processes and the other suites keep writing
  // PlayEvents, so the two reads below can straddle an insert. Re-read the row
  // count afterwards and start over if the snapshot moved; the assertion is
  // about the two *computations* agreeing on one snapshot.
  // The comparison below is only about *earlier* days, and the fixture database
  // is schema-only — an assertion on the seed would be vacuous, and waiting for
  // some other suite to leave a track behind makes this check optional. Plant a
  // throwaway track with three plays from three days ago instead: the fixture is
  // ours, and deleting the track takes its plays with it.
  const track = await prisma.track.create({
    data: {
      slug: `metrics-day-plant-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      title: 'Day bucket fixture',
      artistName: 'Day bucket fixture',
      streamUrl: 'https://example.invalid/day-bucket-fixture.mp3',
    },
    select: { id: true },
  });
  t.after(async () => {
    await prisma.track.deleteMany({ where: { id: track.id } });
  });
  const plantedAt = startOfToday();
  plantedAt.setDate(plantedAt.getDate() - 3);
  plantedAt.setHours(21, 15, 0, 0);
  for (let n = 0; n < 3; n += 1) {
    await prisma.playEvent.create({ data: { trackId: track.id, playedAt: plantedAt } });
  }

  let rows: Array<{ playedAt: Date }> = [];
  let buckets: Array<{ day: string; plays: number }> = [];
  for (let attempt = 1; ; attempt += 1) {
    [rows, buckets] = await Promise.all([
      prisma.playEvent.findMany({ select: { playedAt: true } }),
      prismaMetricsDb.playEventByDaySince(new Date(0)),
    ]);
    const settledCount = await prisma.playEvent.count();
    if (settledCount === rows.length) break;
    if (attempt >= 5) break; // a permanently busy database: assert on the last pair
  }
  // Other suites insert plays while this runs and node:test runs files in
  // parallel, so today's bucket is racy by construction; every earlier day is
  // stable and is what the old zone handling shifted.
  const today = dayKey(new Date());
  const settled = (points: readonly { day: string; plays: number }[]) =>
    new Map(points.filter((point) => point.day < today).map((point) => [point.day, point.plays]));
  const expected = settled(groupPlayEventsByDay(rows));
  assert.equal(settled(buckets).size, expected.size, 'every settled day has a SQL bucket');
  assert.ok(expected.size > 0, 'the planted earlier-day plays must survive into the comparison');
  assert.deepEqual(settled(buckets), expected);
});

test('monthKey and startOfMonth follow the local calendar, not UTC', () => {
  // The monthly recap bucketed by `getUTCMonth()`, whose boundary lands at 03:30
  // Tehran time — so a listener's August plays after midnight on the 1st of
  // Shahrivar were counted in the previous recap, or missed entirely.
  const tehranAug31 = new Date(2026, 7, 31, 23, 30); // local 2026-08-31 23:30
  assert.equal(monthKey(tehranAug31), '2026-08');
  assert.equal(monthKey(new Date(2026, 8, 1, 0, 30)), '2026-09');
  assert.equal(dayKey(startOfMonth(tehranAug31)), '2026-08-01');
  const start = startOfMonth(tehranAug31);
  assert.equal(start.getHours(), 0);
  assert.equal(start.getMinutes(), 0);
  // The clearest divergence: local Sept 1st, 00:30 in Tehran is still Aug 31st in
  // UTC, and the UTC month key would have filed this play under 2026-08.
  const justPastLocalMidnight = new Date(2026, 8, 1, 0, 30);
  assert.equal(monthKey(justPastLocalMidnight), '2026-09');
  const utcMonthKey = `${justPastLocalMidnight.getUTCFullYear()}-${String(
    justPastLocalMidnight.getUTCMonth() + 1,
  ).padStart(2, '0')}`;
  // Only zones east of UTC put these two keys in different months; the point is
  // that `monthKey` follows the local calendar either way.
  if (justPastLocalMidnight.getTimezoneOffset() < 0) assert.equal(utcMonthKey, '2026-08');
  else assert.equal(utcMonthKey, monthKey(justPastLocalMidnight));
});

test('appTimeZone refuses a zone name the database cannot resolve', () => {
  const restore = pinTimeZone();
  try {
    process.env.TZ = 'Asia/Tehran';
    assert.equal(appTimeZone(), 'Asia/Tehran');
    // `process.env.TZ = undefined` is how a sloppy restore poisons the process.
    process.env.TZ = String(undefined);
    // What Intl answers for a poisoned TZ is platform-specific ('Etc/Unknown'
    // on Windows, undefined on the Linux runners); the contract under test is
    // that the app never passes it on.
    assert.equal(appTimeZone(), 'UTC');
    process.env.TZ = 'Europe/Nowhere';
    assert.equal(appTimeZone(), 'UTC');
  } finally {
    restore();
  }
});
