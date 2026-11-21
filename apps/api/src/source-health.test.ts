import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import {
  MAX_RUNS_PER_SOURCE,
  THROTTLE_PATTERN,
  WINDOW_MS,
  registerSourceHealthRoutes,
  sourceHealthBoard,
  summarizeRuns,
  type RunLedgerRow,
  type SourceHealthDb,
} from './source-health';
import { SOURCES } from './sourcer';

const NOW = new Date('2026-05-01T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const run = (status: string, message: string | null, at: Date, source = 'tehranmusic'): RunLedgerRow =>
  ({ source, status, message, createdAt: at });

function fakeDb(overrides: Partial<SourceHealthDb> = {}): SourceHealthDb {
  return {
    async recentRuns() { return []; },
    async newestRun() { return null; },
    async throttledCandidates() { return []; },
    ...overrides,
  };
}

test('summarizeRuns reports nulls and zeros for a source that never ran', () => {
  assert.deepEqual(summarizeRuns([], NOW), {
    lastRunAt: null,
    lastStatus: null,
    lastMessage: null,
    runs24h: 0,
    failures24h: 0,
    throttled24h: 0,
    lastThrottleAt: null,
    capped: false,
  });
});

test('summarizeRuns counts the 24-hour window inclusively at its boundary', () => {
  const summary = summarizeRuns([
    run('COMPLETED', 'ok', ago(WINDOW_MS + 1)), // one millisecond too old
    run('COMPLETED', 'ok', ago(WINDOW_MS)), // exactly 24h old — inside
    run('COMPLETED', 'ok', ago(60_000)),
  ], NOW);
  assert.equal(summary.runs24h, 2);
  // The leader `lastRunAt` still sees the older row.
  assert.equal(summary.lastRunAt?.getTime(), ago(60_000).getTime());
});

test('summarizeRuns counts failures inside the window only', () => {
  const summary = summarizeRuns([
    run('FAILED', 'listing page unreachable', ago(2 * 60 * 60 * 1000)),
    run('PARTIAL', '3/5 ذخیره شد', ago(60 * 60 * 1000)),
    run('COMPLETED', 'ok', ago(30 * 60 * 1000)),
    run('FAILED', 'very old failure', ago(WINDOW_MS * 3)),
  ], NOW);
  assert.equal(summary.runs24h, 3);
  assert.equal(summary.failures24h, 1);
  assert.equal(summary.lastStatus, 'COMPLETED');
  assert.equal(summary.lastMessage, 'ok');
});

test('summarizeRuns picks the newest run regardless of input order', () => {
  const newest = run('FAILED', 'boom', ago(1000));
  const summary = summarizeRuns([
    run('COMPLETED', 'ok', ago(10_000)),
    newest,
    run('RUNNING', 'limit=20', ago(20_000)),
  ], NOW);
  assert.equal(summary.lastRunAt?.getTime(), newest.createdAt.getTime());
  assert.equal(summary.lastStatus, 'FAILED');
  assert.equal(summary.lastMessage, 'boom');
});

test('summarizeRuns flags throttling case-insensitively', () => {
  const summary = summarizeRuns([
    run('FAILED', 'HTTP 429 Too Many Requests', ago(3 * 60 * 60 * 1000)),
    run('PARTIAL', 'Rate-Limit exceeded, backing off', ago(2 * 60 * 60 * 1000)),
    run('FAILED', 'upstream THROTTLED the crawl', ago(60 * 60 * 1000)),
    run('FAILED', 'please slow down', ago(30 * 60 * 1000)),
    run('COMPLETED', 'all good', ago(20 * 60 * 1000)),
    run('FAILED', 'listing page unreachable', ago(10 * 60 * 1000)),
  ], NOW);
  assert.equal(summary.throttled24h, 4);
  assert.equal(summary.failures24h, 4); // the four throttles are FAILED; one is PARTIAL
  assert.equal(summary.lastThrottleAt?.getTime(), ago(30 * 60 * 1000).getTime());
});

test('summarizeRuns keeps lastThrottleAt for a throttle older than the window', () => {
  const old = run('FAILED', '429 from upstream', ago(WINDOW_MS * 2));
  const summary = summarizeRuns([old, run('COMPLETED', 'ok', ago(60_000))], NOW);
  assert.equal(summary.throttled24h, 0, 'the count is windowed…');
  assert.equal(summary.lastThrottleAt?.getTime(), old.createdAt.getTime(), '…but the timestamp is not');
});

test('summarizeRuns carries the capped flag through', () => {
  const summary = summarizeRuns([run('COMPLETED', 'ok', ago(1000))], NOW, true);
  assert.equal(summary.capped, true);
  assert.equal(summary.runs24h, 1);
});

test('THROTTLE_PATTERN does not fire on ordinary run summaries', () => {
  for (const message of ['20/20 ذخیره شد', '429/500 ذخیره شد', 'items=429', '429/1', 'limit=15', 'listing page unreachable', '']) {
    assert.equal(THROTTLE_PATTERN.test(message), false, message);
  }
  for (const message of ['429', 'upstream 429', 'rate limited', 'ratelimit', 'Too many requests', 'throttling', 'SLOW DOWN', 'HTTP 429: retry']) {
    assert.equal(THROTTLE_PATTERN.test(message), true, message);
  }
});

test('sourceHealthBoard flags capped counts and reads lastThrottleAt independently', async () => {
  const cappedRows = Array.from({ length: MAX_RUNS_PER_SOURCE }, (_, i) =>
    run('COMPLETED', 'batch saved', ago(i + 1)),
  );
  const realThrottle = run('FAILED', 'upstream 429', ago(WINDOW_MS * 3));
  const noise = run('COMPLETED', '429/500 ذخیره شد', ago(WINDOW_MS * 2)); // broad prefilter, not a throttle
  const db = fakeDb({
    async recentRuns() { return cappedRows; },
    async newestRun() { return cappedRows[0]; },
    async throttledCandidates() { return [noise, realThrottle]; },
  });

  const board = await sourceHealthBoard(NOW, db);
  assert.equal(board.length, SOURCES.length);
  for (const row of board) {
    assert.equal(row.capped, true, 'the 24h window query hit its cap');
    assert.equal(row.runs24h, MAX_RUNS_PER_SOURCE);
    assert.equal(row.throttled24h, 0);
    assert.equal(row.lastThrottleAt?.getTime(), realThrottle.createdAt.getTime());
    assert.notEqual(row.lastThrottleAt?.getTime(), noise.createdAt.getTime());
  }
});

test('sourceHealthBoard keeps nulls for a source with no rows', async () => {
  const board = await sourceHealthBoard(NOW, fakeDb());
  assert.equal(board.length, SOURCES.length);
  for (const row of board) {
    assert.equal(row.lastRunAt, null);
    assert.equal(row.lastThrottleAt, null);
    assert.equal(row.capped, false);
  }
});

// ── route-level tests ─────────────────────────────────────────────────────

test('GET /api/v1/admin/source-health returns the board for an authorized caller', async (t) => {
  const app: FastifyInstance = Fastify();
  const db = fakeDb({
    async recentRuns() { return [run('FAILED', 'upstream 429', ago(60_000))]; },
  });
  registerSourceHealthRoutes(app, { authorize: async () => true, db, now: () => NOW });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/source-health' });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { sources: Array<{ throttled24h: number; capped: boolean }> };
  assert.equal(body.sources.length, SOURCES.length);
  assert.ok(body.sources.every((s) => s.throttled24h === 1 && s.capped === false));
});

test('GET /api/v1/admin/source-health is 403 without permission and never reads the DB', async (t) => {
  const app: FastifyInstance = Fastify();
  registerSourceHealthRoutes(app, { db: fakeDb({
    async recentRuns() { throw new Error('DB must not be touched'); },
  }) });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/source-health' });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.json(), { error: 'unauthorized' });
});

test('GET /api/v1/admin/source-health answers 503 when the ledger DB fails', async (t) => {
  const app: FastifyInstance = Fastify();
  registerSourceHealthRoutes(app, {
    authorize: async () => true,
    db: fakeDb({ async recentRuns() { throw new Error('db down'); } }),
  });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/source-health' });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.json(), { error: 'سرویس موقتاً در دسترس نیست؛ دوباره تلاش کن.' });
});
