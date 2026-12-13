import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from './db';
import { pruneEmptyRooms } from './rooms';

/**
 * The empty-room sweep must read the room's last write. A room that was busy an
 * hour ago and is empty right now was deleted by the old `createdAt` cutoff on
 * its very next hourly pass, taking the chat history of a session that had just
 * ended with it.
 */
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const users: string[] = [];
const rooms: string[] = [];
const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;

async function dbReady(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

after(async () => {
  if (rooms.length > 0) await prisma.room.deleteMany({ where: { id: { in: rooms } } }).catch(() => {});
  if (users.length > 0) await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => {});
  await prisma.$disconnect().catch(() => {});
});

test('the sweep keeps a recently used empty room and drops a long-idle one', async (t) => {
  if (!(await dbReady())) return t.skip('needs DATABASE_URL');

  const host = await prisma.user.create({
    data: {
      email: `prune-${stamp}@jamiomusic.test`,
      displayName: `Prune ${stamp.slice(-4)}`,
      passwordHash: 'x'.repeat(40),
      role: 'user',
    },
    select: { id: true },
  });
  users.push(host.id);

  const makeRoom = async (label: string) => {
    const room = await prisma.room.create({
      data: { code: `PN${stamp.slice(-8)}${label}`, title: `prune ${label} ${stamp}`, hostId: host.id },
      select: { id: true },
    });
    rooms.push(room.id);
    return room.id;
  };
  const active = await makeRoom('A');
  const idle = await makeRoom('B');

  const longAgo = new Date(Date.now() - THREE_DAYS);
  // Raw SQL on purpose: `updatedAt` is `@updatedAt` in Prisma and would be
  // rewritten by any client-side update.
  await prisma.$executeRaw`UPDATE "Room" SET "createdAt" = ${longAgo} WHERE "id" = ${active}`;
  await prisma.$executeRaw`UPDATE "Room" SET "createdAt" = ${longAgo}, "updatedAt" = ${longAgo} WHERE "id" = ${idle}`;

  await pruneEmptyRooms(24);

  const survivor = await prisma.room.findUnique({ where: { id: active }, select: { id: true } });
  const swept = await prisma.room.findUnique({ where: { id: idle }, select: { id: true } });
  assert.equal(survivor?.id, active, 'a room that was used recently survives the sweep');
  assert.equal(swept, null, 'a room idle for over a day is collected');
});
