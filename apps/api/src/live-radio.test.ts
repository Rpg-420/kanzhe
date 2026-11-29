import assert from 'node:assert/strict';
import test from 'node:test';
import { computeLiveStationSlot } from './live-radio';

test('computeLiveStationSlot returns deterministic currentTrack and elapsedSeconds', () => {
  const tracks = [
    { id: 't1', duration: 100 },
    { id: 't2', duration: 200 },
    { id: 't3', duration: 150 },
  ];
  const slot = computeLiveStationSlot(tracks, 120_000);
  assert.equal(slot.currentIndex, 1);
  assert.equal(slot.currentTrack?.id, 't2');
  assert.equal(slot.elapsedSeconds, 20);
  assert.deepEqual(slot.upNext.map((t) => t.id), ['t3', 't1']);
});

test('computeLiveStationSlot handles empty tracklists safely', () => {
  const slot = computeLiveStationSlot([], 10_000);
  assert.equal(slot.currentIndex, -1);
  assert.equal(slot.currentTrack, null);
  assert.equal(slot.elapsedSeconds, 0);
  assert.deepEqual(slot.upNext, []);
});
