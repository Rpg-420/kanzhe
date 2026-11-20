import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  retentionCutoff,
  buildRetentionPlan,
  validateRetentionDays,
  PLAY_EVENT_RETENTION_KEY,
  SEARCH_QUERY_RETENTION_KEY,
  type RetentionTargetKey,
} from './retention';

const DAY_MS = 86_400_000;
const now = new Date('2026-02-10T12:00:00.000Z');

test('retentionCutoff subtracts exactly N days', () => {
  const cutoff = retentionCutoff(30, now);
  assert.ok(cutoff);
  assert.equal(cutoff.toISOString(), new Date(now.getTime() - 30 * DAY_MS).toISOString());
});

test('retentionCutoff returns null for keep-forever windows', () => {
  for (const days of [0, -1, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(retentionCutoff(days, now), null, `days=${days}`);
  }
});

test('retentionCutoff floors fractional days instead of deleting extra hours', () => {
  const cutoff = retentionCutoff(1.9, now);
  assert.ok(cutoff);
  assert.equal(cutoff.toISOString(), new Date(now.getTime() - 1 * DAY_MS).toISOString());
});

test('buildRetentionPlan maps windows, cutoffs and projected counts', () => {
  const windows: Record<RetentionTargetKey, number> = { playEvent: 365, searchQuery: 180 };
  const counts: Record<RetentionTargetKey, number> = { playEvent: 12, searchQuery: 0 };
  const plan = buildRetentionPlan(windows, counts, now);

  assert.equal(plan.length, 2);
  assert.deepEqual(plan.map((r) => r.key), ['playEvent', 'searchQuery']);
  assert.deepEqual(plan.map((r) => r.configKey), [PLAY_EVENT_RETENTION_KEY, SEARCH_QUERY_RETENTION_KEY]);
  assert.deepEqual(plan.map((r) => r.model), ['PlayEvent', 'SearchQuery']);
  assert.deepEqual(plan.map((r) => r.dateField), ['playedAt', 'createdAt']);
  assert.equal(plan[0].cutoff, new Date(now.getTime() - 365 * DAY_MS).toISOString());
  assert.equal(plan[1].cutoff, new Date(now.getTime() - 180 * DAY_MS).toISOString());
  assert.deepEqual(plan.map((r) => r.projectedDeletes), [12, 0]);
});

test('buildRetentionPlan projects zero deletes and no cutoff when a window keeps everything', () => {
  const plan = buildRetentionPlan({ playEvent: 0, searchQuery: -5 }, { playEvent: 99, searchQuery: 99 }, now);
  assert.equal(plan[0].cutoff, null);
  assert.equal(plan[1].cutoff, null);
  assert.deepEqual(plan.map((r) => r.projectedDeletes), [0, 0]);
});

test('validateRetentionDays accepts non-negative integers only', () => {
  for (const raw of [0, 1, 365, '180']) {
    const out = validateRetentionDays(raw);
    assert.equal(out.ok, true, `raw=${raw}`);
  }
  assert.equal(validateRetentionDays(0).ok === true && (validateRetentionDays(0) as { days: number }).days, 0);
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 'abc', '', null]) {
    assert.equal(validateRetentionDays(bad).ok, false, `bad=${String(bad)}`);
  }
});
