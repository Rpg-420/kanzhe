import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeRuns, THROTTLE_PATTERN, WINDOW_MS, type RunLedgerRow } from './source-health';

const NOW = new Date('2026-05-01T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const run = (status: string, message: string | null, at: Date, source = 'tehranmusic'): RunLedgerRow =>
  ({ source, status, message, createdAt: at });

test('summarizeRuns reports nulls and zeros for a source that never ran', () => {
  assert.deepEqual(summarizeRuns([], NOW), {
    lastRunAt: null,
    lastStatus: null,
    lastMessage: null,
    runs24h: 0,
    failures24h: 0,
    throttled24h: 0,
    lastThrottleAt: null,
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

test('THROTTLE_PATTERN does not fire on ordinary run summaries', () => {
  for (const message of ['20/20 ذخیره شد', 'limit=15', 'items=429', 'listing page unreachable', '']) {
    assert.equal(THROTTLE_PATTERN.test(message), false, message);
  }
  for (const message of ['429', 'rate limited', 'ratelimit', 'Too many requests', 'throttling', 'SLOW DOWN']) {
    assert.equal(THROTTLE_PATTERN.test(message), true, message);
  }
});
