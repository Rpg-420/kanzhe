import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRange } from './analytics';

test('resolveRange accepts a valid window and computes the preceding window', () => {
  const r = resolveRange({ from: '2026-12-01', to: '2026-12-07' });
  assert.ok(!('error' in r));
  if ('error' in r) return;
  assert.equal(r.days, 7);
  assert.equal(r.fromKey, '2026-12-01');
  assert.equal(r.toKey, '2026-12-07');
  assert.equal(r.prevFromKey, '2026-11-24');
  assert.equal(r.prevToKey, '2026-11-30');
  // Tehran midnight is 20:30 UTC the previous day (UTC+3:30, no DST).
  assert.equal(r.start.toISOString(), '2026-11-30T20:30:00.000Z');
  assert.equal(r.end.toISOString(), '2026-12-07T20:30:00.000Z');
});

test('resolveRange rejects backwards, impossible and oversized windows', () => {
  assert.ok('error' in resolveRange({ from: '2026-12-07', to: '2026-12-01' }));
  assert.ok('error' in resolveRange({ from: '2026-02-30', to: '2026-03-01' }));
  assert.ok('error' in resolveRange({ from: '2025-01-01', to: '2026-12-31' }));
  assert.ok('error' in resolveRange({ from: 'not-a-date', to: '2026-12-01' }));
});

test('resolveRange defaults to 30 days ending today', () => {
  const r = resolveRange({});
  assert.ok(!('error' in r));
  if ('error' in r) return;
  assert.equal(r.days, 30);
});
