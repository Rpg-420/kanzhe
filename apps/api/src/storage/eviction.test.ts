import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEvictionCandidates, planHotEviction } from './eviction';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

test('planHotEviction keeps the working set untouched when it fits the budget', () => {
  const plan = planHotEviction([
    { key: 'a', sizeBytes: 100, lastPlayedAt: NOW - 5 * DAY, plays: 10 },
    { key: 'b', sizeBytes: 100, lastPlayedAt: null, plays: 0 }, // cold tail
    { key: 'c', sizeBytes: 100, lastPlayedAt: null, plays: 0, uploadedAt: NOW - 3 * DAY }, // fresh
  ], { maxBytes: 1000, now: NOW });
  assert.equal(plan.overBudget, false);
  assert.deepEqual(plan.evict, []);
  assert.equal(plan.keep.length, 3);
  assert.equal(plan.evictedBytes, 0);
});

test('planHotEviction evicts cold objects first, then trims the least valuable working set', () => {
  const candidates = [
    { key: 'hot-popular', sizeBytes: 400, lastPlayedAt: NOW - 1 * DAY, plays: 50 },
    { key: 'hot-old-play', sizeBytes: 400, lastPlayedAt: NOW - 80 * DAY, plays: 1 },
    { key: 'cold-1', sizeBytes: 400, lastPlayedAt: null, plays: 0 },
    { key: 'cold-2', sizeBytes: 400, lastPlayedAt: null, plays: 0, uploadedAt: NOW - 200 * DAY },
  ];
  const plan = planHotEviction(candidates, { maxBytes: 800, now: NOW });
  assert.equal(plan.overBudget, true);
  assert.equal(plan.totalBytes, 1600);
  assert.ok(plan.retainedBytes <= 800);
  // Cold items go first, in deterministic order.
  assert.deepEqual(plan.evict.slice(0, 2).sort(), ['cold-1', 'cold-2']);
  assert.ok(plan.keep.includes('hot-popular'));
  assert.equal(plan.workingSetTrimmed, false, 'the working set alone fits in 800');

  const tight = planHotEviction(candidates, { maxBytes: 400, now: NOW });
  assert.ok(tight.retainedBytes <= 400);
  assert.ok(tight.keep.includes('hot-popular'), 'the most valuable working-set item survives');
  assert.equal(tight.workingSetTrimmed, true, 'had to trim the working set to meet the budget');
});

test('working-set window and fresh window are configurable', () => {
  const c = [{ key: 'recent', sizeBytes: 100, lastPlayedAt: NOW - 20 * DAY, plays: 3 }];
  assert.deepEqual(planHotEviction(c, { maxBytes: 0, workingSetDays: 90, now: NOW }).evict, ['recent'], 'over a zero budget everything is evicted');
  const keepFresh = [{ key: 'fresh', sizeBytes: 100, lastPlayedAt: null, plays: 0, uploadedAt: NOW - 10 * DAY }];
  assert.deepEqual(planHotEviction(keepFresh, { maxBytes: 100, freshDays: 30, now: NOW }).evict, []);
});

test('buildEvictionCandidates aggregates PlayEvent rows per track', () => {
  const cands = buildEvictionCandidates(
    [
      { trackId: 't1', key: 'k1', sizeBytes: 10, uploadedAt: 1000 },
      { trackId: 't2', key: 'k2', sizeBytes: 20 },
    ],
    [
      { trackId: 't1', playedAt: new Date(NOW - 3 * DAY) },
      { trackId: 't1', playedAt: new Date(NOW - 1 * DAY) },
    ],
  );
  const t1 = cands.find((c) => c.key === 'k1')!;
  assert.equal(t1.plays, 2);
  assert.equal(t1.lastPlayedAt, NOW - 1 * DAY);
  assert.equal(t1.uploadedAt, 1000);
  const t2 = cands.find((c) => c.key === 'k2')!;
  assert.equal(t2.plays, 0);
  assert.equal(t2.lastPlayedAt, null);
});
