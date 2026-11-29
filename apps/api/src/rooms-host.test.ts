import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { createSession, hashPassword } from './auth';

/**
 * DB-backed tests for hosting hand-over and room close. Every row carries a
 * stamp so a parallel run cannot collide, and the `after` hook deletes rooms
 * first — a failed assertion must not leave a live room behind for other suites.
 */
let app: FastifyInstance | null = null;
let db = false;

const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const PASSWORD = 'Passw0rd!rooms';
const users: string[] = [];
const rooms: string[] = [];

type Principal = { id: string; token: string };

async function makeUser(label: string): Promise<Principal> {
  const user = await prisma.user.create({
    data: {
      email: `room-${label}-${stamp}@jamiomusic.test`,
      displayName: `Room ${label} ${stamp.slice(-4)}`,
      passwordHash: await hashPassword(PASSWORD),
      role: 'user',
    },
    select: { id: true },
  });
  users.push(user.id);
  const { token } = await createSession(user.id);
  return { id: user.id, token };
}

function call(method: 'GET' | 'POST', url: string, token: string, payload?: Record<string, unknown>) {
  return app!.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload }),
  });
}

/** Create a room as `host` and seat `members` inside it. */
async function newRoom(host: Principal, members: Principal[] = []): Promise<{ id: string; code: string }> {
  const res = await call('POST', '/api/v1/rooms', host.token, { title: `room ${stamp}` });
  assert.equal(res.statusCode, 200, res.body);
  const room = res.json().room as { id: string; code: string };
  rooms.push(room.id);
  for (const member of members) {
    const joined = await call('POST', '/api/v1/rooms/join', member.token, { code: room.code });
    assert.equal(joined.statusCode, 200, joined.body);
  }
  return room;
}

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  const instance = await buildApp();
  await instance.ready();
  app = instance;
});

after(async () => {
  if (!db || !app) return;
  await prisma.room.deleteMany({ where: { id: { in: rooms } } }).catch(() => undefined);
  await prisma.roomMember.deleteMany({ where: { userId: { in: users } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
  await app.close();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('a member that is not the host cannot hand the room over', async () => {
  const host = await makeUser('h1');
  const member = await makeUser('m1');
  const other = await makeUser('o1');
  const room = await newRoom(host, [member]);
  await call('POST', '/api/v1/rooms/join', other.token, { code: room.code });

  const res = await call('POST', '/api/v1/rooms/transfer', member.token, { userId: other.id });
  assert.equal(res.statusCode, 403);
  const row = await prisma.room.findUnique({ where: { id: room.id }, select: { hostId: true } });
  assert.equal(row?.hostId, host.id);
});

withDb('transferring to someone outside the room is rejected', async () => {
  const host = await makeUser('h2');
  const stranger = await makeUser('s2');
  const room = await newRoom(host);

  const res = await call('POST', '/api/v1/rooms/transfer', host.token, { userId: stranger.id });
  assert.equal(res.statusCode, 404);
  const row = await prisma.room.findUnique({ where: { id: room.id }, select: { hostId: true } });
  assert.equal(row?.hostId, host.id);
});

withDb('a transfer also moves the moderation rights', async () => {
  const host = await makeUser('h3');
  const heir = await makeUser('m3');
  const room = await newRoom(host, [heir]);

  const res = await call('POST', '/api/v1/rooms/transfer', host.token, { userId: heir.id });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().hostId, heir.id);
  const row = await prisma.room.findUnique({ where: { id: room.id }, select: { hostId: true } });
  assert.equal(row?.hostId, heir.id);

  // The old host is now an ordinary member: moderation is re-checked server-side.
  const oldHostMute = await call('POST', `/api/v1/rooms/members/${heir.id}/mute`, host.token, { muted: true });
  assert.equal(oldHostMute.statusCode, 403);

  const newHostMute = await call('POST', `/api/v1/rooms/members/${host.id}/mute`, heir.token, { muted: true });
  assert.equal(newHostMute.statusCode, 200, newHostMute.body);
});

withDb('only the host can close the room', async () => {
  const host = await makeUser('h4');
  const member = await makeUser('m4');
  const room = await newRoom(host, [member]);

  const denied = await call('POST', '/api/v1/rooms/close', member.token);
  assert.equal(denied.statusCode, 403);
  assert.ok(await prisma.room.findUnique({ where: { id: room.id }, select: { id: true } }));
});

withDb('closing the room removes it, its members and their membership', async () => {
  const host = await makeUser('h5');
  const member = await makeUser('m5');
  const room = await newRoom(host, [member]);

  const res = await call('POST', '/api/v1/rooms/close', host.token);
  assert.equal(res.statusCode, 200, res.body);

  assert.equal(await prisma.room.findUnique({ where: { id: room.id }, select: { id: true } }), null);
  assert.equal(await prisma.roomMember.count({ where: { roomId: room.id } }), 0);

  const state = await call('GET', '/api/v1/rooms/state', member.token);
  assert.equal(state.statusCode, 200);
  assert.equal(state.json().inRoom, false);
});
