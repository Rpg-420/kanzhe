import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeJobCreate, normalizeJobUpdate, normalizeJobPayload } from './job-input';

const TYPES = ['source.run', 'backup', 'playlist.generate', 'chart.sync'];

test('create: source.run trims the key and clamps the limit', () => {
  const parsed = normalizeJobCreate(
    { name: '  nightly  ', type: 'source.run', payload: { key: '  radiojavan  ', limit: 500 }, intervalMinutes: 15 },
    { types: TYPES, role: 'editor' },
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.value.name, 'nightly');
  assert.equal(parsed.value.intervalMinutes, 15);
  assert.deepEqual(parsed.value.payload, { key: 'radiojavan', limit: 100 });
  assert.equal(parsed.value.enabled, true);
});

test('create: source.run without a key is rejected', () => {
  const parsed = normalizeJobCreate(
    { name: 'nightly', type: 'source.run', payload: { key: '   ' } },
    { types: TYPES, role: 'superadmin' },
  );
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.equal(parsed.status, 400);
});

test('create: backup is superadmin-only', () => {
  const parsed = normalizeJobCreate(
    { name: 'backup', type: 'backup' },
    { types: TYPES, role: 'editor' },
  );
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.equal(parsed.status, 403);
  const ok = normalizeJobCreate({ name: 'backup', type: 'backup' }, { types: TYPES, role: 'superadmin' });
  assert.equal(ok.ok, true);
});

test('create: interval is validated and clamped', () => {
  const bad = normalizeJobCreate({ name: 'x', type: 'chart.sync', intervalMinutes: 1.5 }, { types: TYPES, role: 'superadmin' });
  assert.equal(bad.ok, false);
  const low = normalizeJobCreate({ name: 'x', type: 'chart.sync', intervalMinutes: 1 }, { types: TYPES, role: 'superadmin' });
  assert.equal(low.ok && low.value.intervalMinutes, 5);
  const high = normalizeJobCreate({ name: 'x', type: 'chart.sync', intervalMinutes: 999999 }, { types: TYPES, role: 'superadmin' });
  assert.equal(high.ok && high.value.intervalMinutes, 43200);
  const fallback = normalizeJobCreate({ name: 'x', type: 'chart.sync' }, { types: TYPES, role: 'superadmin' });
  assert.equal(fallback.ok && fallback.value.intervalMinutes, 360);
});

test('payload: non-object is rejected and empty object clears', () => {
  assert.equal(normalizeJobPayload('chart.sync', []).ok, false);
  assert.equal(normalizeJobPayload('chart.sync', 'x').ok, false);
  const empty = normalizeJobPayload('chart.sync', {});
  assert.equal(empty.ok, true);
  if (empty.ok) assert.equal(empty.payload, undefined);
});

test('update: edits name, interval, payload and enabled', () => {
  const parsed = normalizeJobUpdate(
    { name: 'renamed', intervalMinutes: 30, payload: { key: 'navahang' }, enabled: false },
    { role: 'editor', existing: { type: 'source.run' } },
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.value, {
    name: 'renamed',
    intervalMinutes: 30,
    payload: { key: 'navahang' },
    enabled: false,
  });
});

test('update: type is immutable and empty patch is rejected', () => {
  const changedType = normalizeJobUpdate(
    { type: 'chart.sync' },
    { role: 'editor', existing: { type: 'source.run' } },
  );
  assert.equal(changedType.ok, false);
  const empty = normalizeJobUpdate({}, { role: 'editor', existing: { type: 'chart.sync' } });
  assert.equal(empty.ok, false);
});

test('update: backup cannot be edited by a non-superadmin and blank name is rejected', () => {
  const backup = normalizeJobUpdate({ name: 'x' }, { role: 'editor', existing: { type: 'backup' } });
  assert.equal(backup.ok, false);
  if (backup.ok) return;
  assert.equal(backup.status, 403);
  const blank = normalizeJobUpdate({ name: '  ' }, { role: 'superadmin', existing: { type: 'chart.sync' } });
  assert.equal(blank.ok, false);
  const badEnabled = normalizeJobUpdate({ enabled: 'yes' }, { role: 'superadmin', existing: { type: 'chart.sync' } });
  assert.equal(badEnabled.ok, false);
});

test('update: clearing payload returns null', () => {
  const parsed = normalizeJobUpdate({ payload: {} }, { role: 'superadmin', existing: { type: 'chart.sync' } });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.value.payload, null);
});
