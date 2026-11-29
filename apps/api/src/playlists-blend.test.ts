import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeTasteMatch, interleaveBlendTracks } from './playlists-blend';

test('computeTasteMatch with empty pools returns 50', () => {
  assert.equal(computeTasteMatch([], []), 50);
});

test('computeTasteMatch with one empty pool returns 30', () => {
  assert.equal(computeTasteMatch(['track-1'], []), 30);
  assert.equal(computeTasteMatch([], ['track-2']), 30);
});

test('computeTasteMatch with full overlap returns high match', () => {
  const match = computeTasteMatch(['t1', 't2', 't3'], ['t1', 't2', 't3']);
  assert.ok(match >= 90 && match <= 99);
});

test('computeTasteMatch with partial overlap returns proportional score', () => {
  const match = computeTasteMatch(['t1', 't2', 't3', 't4'], ['t1', 't2', 't5', 't6']);
  assert.ok(match >= 50 && match <= 85);
});

test('interleaveBlendTracks prioritizes shared tracks then alternates', () => {
  const shared = ['s1', 's2'];
  const uniqueA = ['a1', 'a2', 'a3'];
  const uniqueB = ['b1', 'b2', 'b3'];
  const fallback = ['f1', 'f2'];

  const result = interleaveBlendTracks(shared, uniqueA, uniqueB, fallback, 10);
  // First shared
  assert.equal(result[0], 's1');
  assert.equal(result[1], 's2');
  // Then alternating A and B
  assert.equal(result[2], 'a1');
  assert.equal(result[3], 'b1');
  assert.equal(result[4], 'a2');
  assert.equal(result[5], 'b2');
  assert.equal(result[6], 'a3');
  assert.equal(result[7], 'b3');
  // Then fallback if needed
  assert.equal(result[8], 'f1');
  assert.equal(result[9], 'f2');
  assert.equal(result.length, 10);
});

test('interleaveBlendTracks deduplicates tracks', () => {
  const shared = ['t1'];
  const uniqueA = ['t1', 't2'];
  const uniqueB = ['t2', 't3'];
  const fallback = ['t3', 't4'];

  const result = interleaveBlendTracks(shared, uniqueA, uniqueB, fallback, 10);
  assert.deepEqual(result, ['t1', 't2', 't3', 't4']);
});
