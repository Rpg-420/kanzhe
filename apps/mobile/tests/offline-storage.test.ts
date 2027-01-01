import test from 'node:test';
import assert from 'node:assert/strict';
import { mapWithConcurrency, splitStorage, storageRatio, sumOfflineBytes } from '../src/offline-storage';

test('offline storage counts direct downloads plus pinned files', () => {
  assert.equal(sumOfflineBytes([1024, 2048], 512), 3584);
  assert.equal(sumOfflineBytes([], 0), 0);
  assert.equal(sumOfflineBytes([-10, Number.NaN], 100), 100);
});

test('storage sizes use readable units and bounded ratio', () => {
  assert.deepEqual(splitStorage(0), { value: 0, unit: 'B' });
  assert.deepEqual(splitStorage(1536 * 1024), { value: 1.5, unit: 'MB' });
  assert.deepEqual(splitStorage(2 * 1024 ** 3), { value: 2, unit: 'GB' });
  assert.equal(storageRatio(50, 50), 50);
  assert.equal(storageRatio(50, null), 0);
  assert.equal(storageRatio(50, -1), 0);
});


test('offline storage scan stays bounded and preserves order', async () => {
  let active = 0;
  let peak = 0;
  const seen: number[] = [];
  const out = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 2, async (value) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    seen.push(value);
    active -= 1;
    return value * 10;
  });
  assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70]);
  assert.equal(seen.length, 7);
  assert.ok(peak <= 2);
  assert.deepEqual(await mapWithConcurrency([], 4, async () => 1), []);
});
