import assert from 'node:assert/strict';
import test from 'node:test';
import { accessibleSeekSeconds } from '../src/accessible-seek';

test('screen reader increments/decrements in playback time, clamped to duration', () => {
  assert.equal(accessibleSeekSeconds('increment', 1000, 8000), 8);
  assert.equal(accessibleSeekSeconds('decrement', 1000, 8000), 0);
  assert.equal(accessibleSeekSeconds('increment', 20000, 90000), 30);
  assert.equal(accessibleSeekSeconds('decrement', 20000, 90000), 10);
});

test('unknown duration and unrelated actions cannot seek', () => {
  assert.equal(accessibleSeekSeconds('increment', 10, 0), null);
  assert.equal(accessibleSeekSeconds('activate', 10, 1000), null);
  assert.equal(accessibleSeekSeconds('increment', Number.NaN, 1000), null);
});
