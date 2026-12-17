import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareQueuePriority,
  presenceFresh,
  rememberLastSeen,
  toggleQueueVote,
  getQueueItemVotes,
  getQueueItemVoters,
  hasUserVoted,
  clearRoomVotes,
} from './rooms-ws';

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
  assert.deepEqual(getQueueItemVoters(item), ['user-2']);
});

test('clearRoomVotes drops a room vote state by room and by item id', () => {
  const a = 'clear-a';
  const b = 'clear-b';
  const other = 'clear-other';
  toggleQueueVote(a, 'u1', 'room-1');
  toggleQueueVote(a, 'u2', 'room-1');
  toggleQueueVote(b, 'u1', 'room-1');
  toggleQueueVote(other, 'u1', 'room-2');
  assert.deepEqual(getQueueItemVoters(a).sort(), ['u1', 'u2']);

  clearRoomVotes('room-1', [b]);
  assert.equal(getQueueItemVotes(a), 0);
  assert.equal(getQueueItemVotes(b), 0);
  assert.equal(hasUserVoted(b, 'u1'), false);
  assert.equal(getQueueItemVotes(other), 1, 'another room is untouched');

  clearRoomVotes('room-2');
  assert.equal(getQueueItemVotes(other), 0);
});

test('party mode orders the queue by votes, and the snapshot head is the advance head', () => {
  const items = [
    { id: 'order-a', position: 1 },
    { id: 'order-b', position: 2 },
    { id: 'order-c', position: 3 },
  ];
  const order = () => items.slice().sort(compareQueuePriority).map((item) => item.id);
  assert.deepEqual(order(), ['order-a', 'order-b', 'order-c'], 'no votes: insertion order');

  toggleQueueVote('order-c', 'user-1');
  toggleQueueVote('order-c', 'user-2');
  toggleQueueVote('order-b', 'user-1');
  // The same comparator drives the snapshot and advanceRoomQueue, so the track
  // drawn as playing is the one the host's next/skip starts.
  assert.deepEqual(order(), ['order-c', 'order-b', 'order-a']);
  assert.equal(order()[0], 'order-c');

  toggleQueueVote('order-c', 'user-1');
  assert.deepEqual(order(), ['order-b', 'order-c', 'order-a'], 'ties fall back to position');
  toggleQueueVote('order-c', 'user-2');
  toggleQueueVote('order-b', 'user-1');
  assert.deepEqual(order(), ['order-a', 'order-b', 'order-c'], 'votes cleared: back to insertion order');
});
