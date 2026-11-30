import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planAutoIngestJobs, AUTO_INGEST_LIMIT, DEFAULT_INTERVAL_MINUTES } from './auto-ingest';

const SOURCES = ['tehranmusic', 'mifamusic', 'nex1music'];

test('every enabled source without a job is scheduled', () => {
  const plan = planAutoIngestJobs({
    sources: SOURCES,
    enabledByKey: new Map(),
    existingKeys: new Set(),
    now: new Date('2026-11-30T10:00:00Z'),
  });
  assert.deepEqual(plan.map((p) => p.payload.key), SOURCES);
  assert.equal(plan[0]?.type, 'source.run');
  assert.equal(plan[0]?.payload.limit, AUTO_INGEST_LIMIT);
  assert.equal(plan[0]?.intervalMinutes, DEFAULT_INTERVAL_MINUTES);
  assert.equal(plan[0]?.name, 'auto: tehranmusic');
});

test('a source with an existing job is not duplicated', () => {
  const plan = planAutoIngestJobs({
    sources: SOURCES,
    enabledByKey: new Map(),
    existingKeys: new Set(['mifamusic']),
    now: new Date(),
  });
  assert.deepEqual(plan.map((p) => p.payload.key), ['tehranmusic', 'nex1music']);
});

test('a source switched off in the panel is skipped', () => {
  const plan = planAutoIngestJobs({
    sources: SOURCES,
    enabledByKey: new Map([['tehranmusic', false], ['nex1music', true]]),
    existingKeys: new Set(),
    now: new Date(),
  });
  assert.deepEqual(plan.map((p) => p.payload.key), ['mifamusic', 'nex1music']);
});

test('the first runs are staggered across the interval, not fired at once', () => {
  const now = new Date('2026-11-30T10:00:00Z');
  const plan = planAutoIngestJobs({
    sources: SOURCES,
    enabledByKey: new Map(),
    existingKeys: new Set(),
    now,
    intervalMinutes: 60,
  });
  assert.equal(plan[0]?.nextRunAt.getTime(), now.getTime());
  assert.ok(plan[1]!.nextRunAt.getTime() > plan[0]!.nextRunAt.getTime());
  assert.ok(plan[2]!.nextRunAt.getTime() > plan[1]!.nextRunAt.getTime());
  // The last one still lands inside one interval.
  assert.ok(plan[2]!.nextRunAt.getTime() - now.getTime() < 60 * 60_000);
});

test('the interval and per-run limit are clamped to sane values', () => {
  const plan = planAutoIngestJobs({
    sources: ['tehranmusic'],
    enabledByKey: new Map(),
    existingKeys: new Set(),
    now: new Date(),
    intervalMinutes: 0,
    limit: 0,
  });
  assert.equal(plan[0]?.intervalMinutes, 5);
  assert.equal(plan[0]?.payload.limit, 1);
});
