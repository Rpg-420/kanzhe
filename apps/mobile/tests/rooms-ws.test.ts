import test from 'node:test';
import assert from 'node:assert/strict';
import { authFrame, parseRoomFrame, planReconnect, queueRowsFromSnapshot, roomsWsUrl } from '../src/features/social/rooms-ws';

test('roomsWsUrl derives ws(s) from the API base and refuses relative bases', () => {
  assert.equal(roomsWsUrl('https://kanzhe.ir/'), 'wss://kanzhe.ir/api/v1/rooms/ws');
  assert.equal(roomsWsUrl('http://192.168.1.5:3000'), 'ws://192.168.1.5:3000/api/v1/rooms/ws');
  assert.equal(roomsWsUrl(''), null);
  assert.equal(roomsWsUrl('/api'), null);
});

test('snapshot frames become vote-ordered queue rows and drop broken items', () => {
  const frame = parseRoomFrame(JSON.stringify({
    type: 'room',
    room: {
      code: 'ABC123',
      queue: [
        { id: 'q1', votes: 3, track: { title: 'Deedan', artistName: 'Shohreh' } },
        { id: 'q2', track: { title: 'No votes' } },
        { votes: 9 },
        null,
      ],
    },
  }));
  assert.equal(frame.kind, 'snapshot');
  if (frame.kind !== 'snapshot') return;
  assert.equal(frame.room.code, 'ABC123');
  assert.deepEqual(frame.queue, [
    { id: 'q1', trackTitle: 'Deedan', artistName: 'Shohreh', votes: 3 },
    { id: 'q2', trackTitle: 'No votes', artistName: '', votes: 0 },
  ]);
});

test('snapshot carries live member and online counts', () => {
  const frame = parseRoomFrame(JSON.stringify({
    type: 'room',
    room: {
      code: 'ABC123',
      members: [
        { id: 'u1', displayName: 'Admin', muted: false, online: true },
        { id: 'u2', displayName: 'Abiu', muted: false, online: false },
        { id: 'u3', displayName: 'Sara', muted: true, online: true },
      ],
      queue: [],
    },
  }));
  assert.equal(frame.kind, 'snapshot');
  if (frame.kind !== 'snapshot') return;
  assert.equal(frame.memberCount, 3);
  assert.equal(frame.onlineCount, 2);
  const empty = parseRoomFrame(JSON.stringify({ type: 'room', room: { code: 'X' } }));
  assert.equal(empty.kind, 'snapshot');
  if (empty.kind !== 'snapshot') return;
  assert.equal(empty.memberCount, 0);
  assert.equal(empty.onlineCount, 0);
});

test('queueRowsFromSnapshot tolerates missing or invalid input', () => {
  assert.deepEqual(queueRowsFromSnapshot(null), []);
  assert.deepEqual(queueRowsFromSnapshot({ queue: undefined }), []);
  assert.deepEqual(queueRowsFromSnapshot({ queue: [{ id: 'x', votes: Number.NaN }] }), [
    { id: 'x', trackTitle: '', artistName: '', votes: 0 },
  ]);
});

test('message, reaction and seek frames parse; junk is ignored', () => {
  const message = parseRoomFrame(JSON.stringify({ type: 'message', message: { id: 'm1', body: 'سلام', user: { displayName: 'علی' } } }));
  assert.deepEqual(message, { kind: 'message', id: 'm1', body: 'سلام', displayName: 'علی' });

  const reaction = parseRoomFrame(JSON.stringify({ type: 'reaction', reaction: { id: 'r1', emoji: '❤', userName: 'Sara' } }));
  assert.deepEqual(reaction, { kind: 'reaction', id: 'r1', emoji: '❤', userName: 'Sara' });

  assert.deepEqual(parseRoomFrame(JSON.stringify({ type: 'sync_seek', position: 42.5 })), { kind: 'seek', position: 42.5 });

  for (const junk of ['', 'not json', '[]', '{}', '{"type":"room"}', '{"type":"message","message":{}}', '{"type":"sync_seek","position":"x"}', 12, null]) {
    assert.deepEqual(parseRoomFrame(junk as unknown), { kind: 'other' });
  }
});

test('planReconnect stops on 4401, retries quickly on 4404 and backs off otherwise', () => {
  assert.deepEqual(planReconnect(4401, 4000), { delay: null, backoff: 4000, unauthorized: true });
  assert.deepEqual(planReconnect(4404, 8000), { delay: 3000, backoff: 1000, unauthorized: false });
  assert.deepEqual(planReconnect(1006, 1000), { delay: 1000, backoff: 2000, unauthorized: false });
  assert.deepEqual(planReconnect(1006, 8000), { delay: 8000, backoff: 15000, unauthorized: false });
  assert.deepEqual(planReconnect(1006, 15000), { delay: 15000, backoff: 15000, unauthorized: false });
  assert.deepEqual(planReconnect(1006, 500), { delay: 1000, backoff: 2000, unauthorized: false });
});

test('authFrame sends the token as the first message, never the URL', () => {
  const parsed = JSON.parse(authFrame('tok-123')) as { type: string; token: string };
  assert.equal(parsed.type, 'auth');
  assert.equal(parsed.token, 'tok-123');
  assert.ok(!roomsWsUrl('https://kanzhe.ir/')!.includes('tok-123'));
});
