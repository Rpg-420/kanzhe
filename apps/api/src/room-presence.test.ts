import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presenceFresh, rememberLastSeen, toggleQueueVote, getQueueItemVotes, hasUserVoted } from './rooms-ws';

test('presenceFresh honours the TTL and rejects future/unknown sightings', () => {
  assert.equal(presenceFresh(undefined, 1000), false);
  assert.equal(presenceFresh(null, 1000), false);
  assert.equal(presenceFresh(1000, 1000), true);
  assert.equal(presenceFresh(1000, 90_999), true);
  assert.equal(presenceFresh(1000, 91_001), false);
  assert.equal(presenceFresh(2000, 1000), false, 'a future timestamp is not evidence');
});

test('lastSeen cache expires entries and evicts the least recently seen user', () => {
  const seen = new Map<string, number>();
  rememberLastSeen(seen, 'r', 'u1', 1_000, 1_000, 2);
  rememberLastSeen(seen, 'r', 'u2', 1_100, 1_100, 2);
  rememberLastSeen(seen, 'r', 'u1', 1_200, 1_200, 2);
  rememberLastSeen(seen, 'r', 'u3', 1_300, 1_300, 2);
  assert.equal(seen.has('r:u2'), false);
  assert.equal(seen.has('r:u1'), true);
  assert.equal(seen.has('r:u3'), true);
  rememberLastSeen(seen, 'r', 'fresh', 100_000, 100_000, 2);
  assert.deepEqual([...seen.keys()], ['r:fresh']);
});

test('toggleQueueVote tracks collaborative party mode votes per item', () => {
  const item = 'queue-item-42';
  assert.equal(getQueueItemVotes(item), 0);
  assert.equal(hasUserVoted(item, 'user-1'), false);

  const v1 = toggleQueueVote(item, 'user-1');
  assert.equal(v1.votes, 1);
  assert.equal(v1.voted, true);
  assert.equal(hasUserVoted(item, 'user-1'), true);

  const v2 = toggleQueueVote(item, 'user-2');
  assert.equal(v2.votes, 2);
  assert.equal(v2.voted, true);

  // Toggle off user-1
  const v3 = toggleQueueVote(item, 'user-1');
  assert.equal(v3.votes, 1);
  assert.equal(v3.voted, false);
  assert.equal(hasUserVoted(item, 'user-1'), false);
});
