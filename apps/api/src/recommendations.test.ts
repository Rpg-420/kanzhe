import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coPlayScores, rankScores, type PlayRow } from './recommendations';

function row(userId: string | null, trackId: string): PlayRow {
  return { userId, trackId, playedAt: new Date(0) };
}

test('coPlayScores only counts users who actually played a seed', () => {
  const rows = [
    row('u1', 'seed'), row('u1', 'a'), row('u1', 'a'), // replay must not double count
    row('u2', 'b'),                                   // never played the seed
    row('u3', 'seed'), row('u3', 'a'), row('u3', 'c'),
    row(null, 'a'),                                   // anonymous play is not a signal
    row('u4', 'seed'),
  ];
  assert.deepEqual([...coPlayScores(['seed'], rows).entries()], [['a', 2], ['c', 1]]);
});

test('rankScores orders by count, excludes seeds/heard tracks and clamps the limit', () => {
  const scores = new Map([['a', 2], ['b', 5], ['c', 1]]);
  assert.deepEqual(rankScores(scores, ['a'], 10), ['b', 'c']);
  assert.deepEqual(rankScores(scores, [], 1), ['b']);
  assert.deepEqual(rankScores(scores, [], 0), []);
  assert.deepEqual(rankScores(scores, [], 1000).length > 3, false);
});
