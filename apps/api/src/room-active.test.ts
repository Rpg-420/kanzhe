import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareQueuePriority, toggleQueueVote, clearRoomVotes } from './rooms-ws';
test('upcoming votes never overtake an active room item', () => {
  const active = { id: 'active-fixture', position: 0, startedAt: new Date() };
  const pending = { id: 'pending-fixture', position: 1, startedAt: null };
  toggleQueueVote(pending.id, 'fixture-user', 'fixture-room');
  assert.deepEqual([pending, active].sort(compareQueuePriority).map((r) => r.id), [active.id, pending.id]);
  clearRoomVotes('fixture-room');
});
