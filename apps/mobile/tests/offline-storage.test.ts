import test from 'node:test';
import assert from 'node:assert/strict';
import { splitStorage, storageRatio, sumOfflineBytes } from '../src/offline-storage';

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
