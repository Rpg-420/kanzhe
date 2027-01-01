import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addFrame, appendLiveReaction, appendRoomMessage, authFrame, canAdvanceQueue, chatFrame,
  messagesFromState, nextFrame, parseRoomFrame, planReconnect, queueRowsFromSnapshot,
  reactFrame, roomsWsUrl, voteFrame,
} from '../src/features/social/rooms-ws';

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
  const message = parseRoomFrame(JSON.stringify({ type: 'message', message: { id: 'm1', body: 'سلام', createdAt: '2027-01-02T10:00:00.000Z', user: { id: 'u1', displayName: 'علی' } } }));
  assert.deepEqual(message, { kind: 'message', id: 'm1', body: 'سلام', displayName: 'علی', userId: 'u1', createdAt: '2027-01-02T10:00:00.000Z' });
  const bare = parseRoomFrame(JSON.stringify({ type: 'message', message: { id: 'm2', body: 'بی‌نام' } }));
  assert.deepEqual(bare, { kind: 'message', id: 'm2', body: 'بی‌نام', displayName: '', userId: '' });

  const reaction = parseRoomFrame(JSON.stringify({ type: 'reaction', reaction: { id: 'r1', emoji: '❤', userName: 'Sara' } }));
  assert.deepEqual(reaction, { kind: 'reaction', id: 'r1', emoji: '❤', userName: 'Sara' });

  assert.deepEqual(parseRoomFrame(JSON.stringify({ type: 'sync_seek', position: 42.5 })), { kind: 'seek', position: 42.5 });
  assert.deepEqual(parseRoomFrame(JSON.stringify({ type: 'error', code: 'queueFull', error: 'پر است' })), { kind: 'error', code: 'queueFull' });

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

test('snapshot rows carry adder and my vote when the viewer id is known', () => {
  const room = {
    queue: [
      { id: 'q1', votes: 2, addedById: 'u1', voterIds: ['u1', 'u2'], track: { title: 'A' } },
      { id: 'q2', votes: 1, addedById: 'u2', voterIds: ['u2'], track: { title: 'B' } },
      { id: 'q3', votes: 0, voted: true, track: { title: 'C' } },
    ],
  };
  assert.deepEqual(queueRowsFromSnapshot(room, 'u1'), [
    { id: 'q1', trackTitle: 'A', artistName: '', votes: 2, addedById: 'u1', voted: true },
    { id: 'q2', trackTitle: 'B', artistName: '', votes: 1, addedById: 'u2', voted: false },
    { id: 'q3', trackTitle: 'C', artistName: '', votes: 0, voted: true },
  ]);
  const anonymous = queueRowsFromSnapshot(room, null);
  assert.equal(anonymous[0].voted, undefined);
  assert.equal(anonymous[2].voted, true);
});

test('outgoing room frames match the hub protocol', () => {
  assert.deepEqual(JSON.parse(chatFrame('سلام')), { type: 'chat', body: 'سلام' });
  assert.deepEqual(JSON.parse(reactFrame('🔥')), { type: 'react', emoji: '🔥' });
  assert.deepEqual(JSON.parse(voteFrame('q1')), { type: 'vote', queueItemId: 'q1' });
  assert.deepEqual(JSON.parse(addFrame('t1')), { type: 'add', trackId: 't1' });
  assert.deepEqual(JSON.parse(nextFrame()), { type: 'next' });
});

test('messagesFromState keeps valid messages oldest-first and caps the history', () => {
  const parsed = messagesFromState({
    room: {
      messages: [
        { id: 'm1', body: 'اول', createdAt: '2027-01-02T10:00:00.000Z', user: { id: 'u1', displayName: 'Admin' } },
        { id: '', body: 'بدون شناسه', user: { id: 'u2', displayName: 'X' } },
        { id: 'm2', body: 'دوم', user: { id: 'u2', displayName: 'Abiu' } },
      ],
    },
  });
  assert.deepEqual(parsed, [
    { id: 'm1', body: 'اول', userId: 'u1', displayName: 'Admin', createdAt: '2027-01-02T10:00:00.000Z' },
    { id: 'm2', body: 'دوم', userId: 'u2', displayName: 'Abiu' },
  ]);
  assert.deepEqual(messagesFromState(null), []);
  assert.deepEqual(messagesFromState({ room: { messages: 'nope' } } as never), []);
  const many = Array.from({ length: 70 }, (_, i) => ({ id: 'm' + i, body: 'b', user: { id: 'u', displayName: 'U' } }));
  const capped = messagesFromState({ room: { messages: many } });
  assert.equal(capped.length, 60);
  assert.equal(capped[0].id, 'm10');
  assert.equal(capped[59].id, 'm69');
});

test('appendRoomMessage and appendLiveReaction dedupe by id and cap', () => {
  const first = { id: 'm1', body: 'a', userId: 'u1', displayName: 'A' };
  const list = appendRoomMessage([], first);
  assert.equal(appendRoomMessage(list, first), list);
  const two = appendRoomMessage(list, { id: 'm2', body: 'b', userId: 'u1', displayName: 'A' });
  assert.equal(two.length, 2);
  const capped = appendRoomMessage(two, { id: 'm3', body: 'c', userId: 'u1', displayName: 'A' }, 2);
  assert.deepEqual(capped.map((m) => m.id), ['m2', 'm3']);

  const r1 = { id: 'r1', emoji: '❤', userName: 'Sara' };
  const reactions = appendLiveReaction([], r1);
  assert.equal(appendLiveReaction(reactions, r1), reactions);
  const rCap = appendLiveReaction(reactions, { id: 'r2', emoji: '🔥', userName: 'Ali' }, 1);
  assert.deepEqual(rCap.map((r) => r.id), ['r2']);
});

test('canAdvanceQueue allows the host or the adder of the front item only', () => {
  const queue = [
    { id: 'q1', trackTitle: 'A', artistName: '', votes: 3, addedById: 'u2' },
    { id: 'q2', trackTitle: 'B', artistName: '', votes: 1, addedById: 'u3' },
  ];
  assert.equal(canAdvanceQueue(queue, 'u1', 'u1'), true);
  assert.equal(canAdvanceQueue(queue, 'u1', 'u2'), true);
  assert.equal(canAdvanceQueue(queue, 'u1', 'u3'), false);
  assert.equal(canAdvanceQueue(queue, 'u1', null), false);
  assert.equal(canAdvanceQueue([], 'u1', 'u1'), false);
});

test('authFrame sends the token as the first message, never the URL', () => {
  const parsed = JSON.parse(authFrame('tok-123')) as { type: string; token: string };
  assert.equal(parsed.type, 'auth');
  assert.equal(parsed.token, 'tok-123');
  assert.ok(!roomsWsUrl('https://kanzhe.ir/')!.includes('tok-123'));
});
