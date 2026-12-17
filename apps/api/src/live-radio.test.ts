import assert from 'node:assert/strict';
import test from 'node:test';
import { computeLiveStationSlot, isUnairableTrack } from './live-radio';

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

test('a station never plays an import artefact or a genre billed as an artist', () => {
  // The radio card read «دانلود ریمیکس سلامتی چشات» by «rock» for weeks.
  assert.equal(isUnairableTrack({ title: 'دانلود ریمیکس سلامتی چشات', artistName: 'rock' }), true);
  assert.equal(isUnairableTrack({ title: 'عشق دور', artistName: 'rock' }), true);
  assert.equal(isUnairableTrack({ title: 'عشق دور', artistName: 'سنتی' }), true);
  assert.equal(isUnairableTrack({ title: 'https://example.com/a.mp3', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: 'song.mp3', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: '', artistName: 'پارسا' }), true);
  // …and still keeps real rows.
  assert.equal(isUnairableTrack({ title: 'عشق دور', artistName: 'پارسا' }), false);
  assert.equal(isUnairableTrack({ title: 'Cherka Be Cherka', artistName: 'Pishro Howrami' }), false);
});

test('the junk-title guard uses a Unicode-aware word boundary', () => {
  assert.equal(isUnairableTrack({ title: 'دانلود', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: 'دانلود ریمیکس سلامتی چشات', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: '  دانلود  آهنگ', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: 'Download Now', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: 'دانلودر', artistName: 'پارسا' }), false);
  assert.equal(isUnairableTrack({ title: 'dl', artistName: 'پارسا' }), true);
  assert.equal(isUnairableTrack({ title: 'dlove', artistName: 'پارسا' }), false);
});
