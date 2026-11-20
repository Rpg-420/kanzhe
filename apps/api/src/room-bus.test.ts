import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoomEvent } from './room-bus';

test('room bus parses every event kind with the fields it needs', () => {
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'room', roomId: 'r1' })), { kind: 'room', roomId: 'r1' });
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'message', roomId: 'r1', message: { id: 'm1' } })), {
    kind: 'message', roomId: 'r1', message: { id: 'm1' },
  });
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'mute', roomId: 'r1', userId: 'u1', muted: true })), {
    kind: 'mute', roomId: 'r1', userId: 'u1', muted: true,
  });
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'kick', userId: 'u1', code: 4403, reason: 'bye' })), {
    kind: 'kick', userId: 'u1', code: 4403, reason: 'bye',
  });
  assert.deepEqual(parseRoomEvent(JSON.stringify({ kind: 'presence', roomId: 'r1', userId: 'u1', online: true })), {
    kind: 'presence', roomId: 'r1', userId: 'u1', online: true,
  });
});

test('room bus ignores malformed, incomplete and foreign notifications', () => {
  assert.equal(parseRoomEvent(null), null);
  assert.equal(parseRoomEvent('not json'), null);
  assert.equal(parseRoomEvent('{}'), null);
  assert.equal(parseRoomEvent(JSON.stringify({ kind: 'room' })), null);
  assert.equal(parseRoomEvent(JSON.stringify({ kind: 'mute', roomId: 'r1', userId: 'u1', muted: 'yes' })), null);
  assert.equal(parseRoomEvent(JSON.stringify({ kind: 'unknown', roomId: 'r1' })), null);
});
