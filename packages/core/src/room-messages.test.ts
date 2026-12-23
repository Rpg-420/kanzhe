import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeRoomMessages, ROOM_REACTIONS, roomReactionByEmoji, type IdentifiableMessage } from './room-messages';

type Msg = IdentifiableMessage & { body: string };

const msg = (id: string, at: string, body = id): Msg => ({ id, createdAt: at, body });

test('mergeRoomMessages returns the previous array untouched for empty frames', () => {
  const prev = [msg('a', '2026-01-01T00:00:00Z')];
  assert.equal(mergeRoomMessages(prev, []), prev, 'same reference keeps React state stable');
});

test('mergeRoomMessages dedupes by id, first occurrence wins', () => {
  const prev = [msg('a', '2026-01-01T00:00:01Z', 'first')];
  const out = mergeRoomMessages(prev, [msg('a', '2026-01-01T00:00:09Z', 'dup'), msg('b', '2026-01-01T00:00:02Z')]);
  assert.deepEqual(out.map((m) => [m.id, m.body]), [['a', 'first'], ['b', 'b']]);
});

test('mergeRoomMessages re-orders out-of-order arrivals by createdAt', () => {
  const prev = [msg('c', '2026-01-01T00:00:03Z')];
  const out = mergeRoomMessages(prev, [msg('a', '2026-01-01T00:00:01Z'), msg('b', '2026-01-01T00:00:02Z')]);
  assert.deepEqual(out.map((m) => m.id), ['a', 'b', 'c']);
});

test('mergeRoomMessages keeps the newest cap entries', () => {
  const many = Array.from({ length: 120 }, (_, i) => msg(`m${String(i).padStart(3, '0')}`, `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`));
  const out = mergeRoomMessages([], many);
  assert.equal(out.length, 100);
  assert.equal(out[99]!.id, 'm119', 'the tail — newest messages — survives');
  const small = mergeRoomMessages([msg('old', '2025-01-01T00:00:00Z')], [msg('new', '2026-01-01T00:00:00Z')], 1);
  assert.deepEqual(small.map((m) => m.id), ['new']);
});

test('mergeRoomMessages does not mutate its inputs', () => {
  const prev = [msg('a', '2026-01-01T00:00:02Z')];
  const incoming = [msg('b', '2026-01-01T00:00:01Z')];
  mergeRoomMessages(prev, incoming);
  assert.deepEqual(prev.map((m) => m.id), ['a']);
  assert.deepEqual(incoming.map((m) => m.id), ['b']);
});

test('ROOM_REACTIONS exposes unique ids and wire emojis in canonical order', () => {
  assert.deepEqual(ROOM_REACTIONS.map((r) => r.id), ['fire', 'heart', 'listening', 'applause', 'sparkle']);
  assert.equal(new Set(ROOM_REACTIONS.map((r) => r.emoji)).size, ROOM_REACTIONS.length);
  assert.equal(roomReactionByEmoji('🎧')?.id, 'listening');
  assert.equal(roomReactionByEmoji('🎵'), undefined, 'retired web-only reactions resolve to none');
});
