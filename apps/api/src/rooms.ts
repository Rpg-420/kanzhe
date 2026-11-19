import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasPersonalAccess } from './acl';
import { broadcastRoom, broadcastRoomMessage, closeSocketsForUser } from './rooms-ws';

/**
 * Listen Together v1 — shared rooms. Host creates a room, members join by code,
 * anyone adds tracks; every REST mutation broadcasts a fresh snapshot through
 * the WebSocket hub (rooms-ws.ts), and the REST state remains the fallback.
 */
/**
 * Delete rooms nobody has been a member of for a day. Without this every room
 * ever created (and its queue rows) stayed in the database forever; the code
 * that creates a room has no matching code that ends its life.
 */
export async function pruneEmptyRooms(maxAgeHours = 24): Promise<number> {
  const cutoff = new Date(Date.now() - maxAgeHours * 60 * 60 * 1000);
  const stale = await prisma.room.findMany({
    where: { createdAt: { lt: cutoff }, members: { none: {} } },
    select: { id: true },
  });
  if (stale.length === 0) return 0;
  const result = await prisma.room.deleteMany({ where: { id: { in: stale.map((room) => room.id) } } });
  return result.count;
}

export async function registerRoomRoutes(app: FastifyInstance) {
  const me = async (req: { headers: Record<string, string | string[] | undefined> }) => {
    const user = await userFromRequest(req);
    // Rooms/chat are personal data: a key needs explicit personal:read scope.
    return user && hasPersonalAccess(user) ? user : null;
  };

  app.post('/api/v1/rooms', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { title } = (req.body ?? {}) as { title?: string };
    // 4 random bytes → 8 hex chars (~4.3B codes); retry the (rare) collision
    // instead of a 500. Three bytes (16M) was short enough that a patient join
    // flood could stumble into a live room.
    let room = null;
    for (let attempt = 0; attempt < 5 && !room; attempt += 1) {
      const code = crypto.randomBytes(4).toString('hex').toUpperCase();
      try {
        room = await prisma.room.create({ data: { code, title: title?.trim() || 'اتاق شنیدن با هم', hostId: user.id } });
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err;
      }
    }
    if (!room) return reply.code(503).send({ error: 'ساخت اتاق ممکن نشد' });
    // One room per user — leave the old one first, and tell its members.
    const previous = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    await prisma.roomMember.deleteMany({ where: { userId: user.id } });
    await prisma.roomMember.create({ data: { roomId: room.id, userId: user.id } });
    if (previous && previous.roomId !== room.id) await broadcastRoom(previous.roomId);
    return { room };
  });

  app.post('/api/v1/rooms/join', {
    // Room codes are the only secret; keep the join flood bounded so an
    // attacker cannot sweep the (now 8-hex) space by brute force.
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { code } = (req.body ?? {}) as { code?: string };
    const room = await prisma.room.findUnique({ where: { code: code?.toUpperCase() ?? '' } });
    if (!room) return reply.code(404).send({ error: 'اتاق پیدا نشد — کد را چک کن.' });
    const previous = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    await prisma.roomMember.upsert({
      where: { userId: user.id },
      update: { roomId: room.id },
      create: { roomId: room.id, userId: user.id },
    });
    // The old room's members must see the departure too, not just the new one.
    if (previous && previous.roomId !== room.id) await broadcastRoom(previous.roomId);
    await broadcastRoom(room.id);
    return { room };
  });

  app.get('/api/v1/rooms/state', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    if (!member) return { inRoom: false };
    const room = await prisma.room.findUnique({
      where: { id: member.roomId },
      include: {
        host: { select: { displayName: true } },
        members: { include: { user: { select: { displayName: true } } } },
        queue: { where: { played: false }, orderBy: { position: 'asc' }, include: { track: true, addedBy: { select: { displayName: true } } } },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 20,
          include: { user: { select: { id: true, displayName: true } } },
        },
      },
    });
    if (!room) return { inRoom: false };
    return {
      inRoom: true,
      room: {
        code: room.code,
        title: room.title,
        host: room.host.displayName,
        members: room.members.map((m) => m.user.displayName),
        // Newest-first query keeps the cap on the latest messages; the UI wants
        // them oldest-first so the conversation reads top to bottom.
        messages: [...room.messages].reverse().map((message) => ({
          id: message.id,
          body: message.body,
          createdAt: message.createdAt.toISOString(),
          user: message.user,
        })),
        queue: room.queue.map((q) => ({
          id: q.id,
          startedAt: q.startedAt?.toISOString() ?? null,
          track: {
            id: q.track.id, title: q.track.title, artistName: q.track.artistName,
            coverUrl: q.track.coverUrl, streamUrl: q.track.streamUrl, duration: q.track.duration,
          },
          addedBy: q.addedBy.displayName,
        })),
      },
    };
  });

  /** Chat history for the caller's current room (members only). */
  app.get('/api/v1/rooms/messages', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    if (!member) return reply.code(400).send({ error: 'در اتاقی نیستی.' });
    const { after } = (req.query ?? {}) as { after?: string };
    const afterDate = after ? new Date(after) : null;
    const validAfter = afterDate && !Number.isNaN(afterDate.getTime()) ? afterDate : null;
    const messages = await prisma.roomMessage.findMany({
      where: { roomId: member.roomId, ...(validAfter ? { createdAt: { gt: validAfter } } : {}) },
      orderBy: { createdAt: 'asc' },
      take: 100,
      include: { user: { select: { id: true, displayName: true } } },
    });
    return {
      messages: messages.map((message) => ({
        id: message.id,
        body: message.body,
        createdAt: message.createdAt.toISOString(),
        user: message.user,
      })),
    };
  });

  app.post('/api/v1/rooms/messages', {
    // Chat is cheap to spam; keep it at a conversational pace per connection.
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    if (!member) return reply.code(400).send({ error: 'در اتاقی نیستی.' });
    const { body } = (req.body ?? {}) as { body?: unknown };
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) return reply.code(400).send({ error: 'پیام خالی است.' });
    if (text.length > 500) return reply.code(400).send({ error: 'پیام حداکثر ۵۰۰ نویسه است.' });
    const message = await prisma.roomMessage.create({
      data: { roomId: member.roomId, userId: user.id, body: text },
      include: { user: { select: { id: true, displayName: true } } },
    });
    const payload = {
      id: message.id,
      body: message.body,
      createdAt: message.createdAt.toISOString(),
      user: message.user,
    };
    await broadcastRoomMessage(member.roomId, payload);
    return { message: payload };
  });

  app.post('/api/v1/rooms/queue', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    if (!member) return reply.code(400).send({ error: 'در اتاقی نیستی.' });
    const { trackId } = (req.body ?? {}) as { trackId?: string };
    const track = trackId ? await prisma.track.findUnique({ where: { id: trackId } }) : null;
    if (!track) return reply.code(404).send({ error: 'track not found' });
    const last = await prisma.roomQueueItem.aggregate({ where: { roomId: member.roomId, played: false }, _max: { position: true } });
    const position = (last._max.position ?? -1) + 1;
    const item = await prisma.roomQueueItem.create({
      // The first item is already playing, so its clock starts now.
      data: { roomId: member.roomId, trackId: track.id, addedById: user.id, position, startedAt: position === 0 ? new Date() : null },
    });
    await broadcastRoom(member.roomId);
    return { item };
  });

  /** Host marks the front item played ⇒ everyone advances together (poll sync). */
  app.post('/api/v1/rooms/next', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    if (!member) return reply.code(400).send({ error: 'در اتاقی نیستی.' });
    const room = await prisma.room.findUnique({ where: { id: member.roomId } });
    if (!room) return reply.code(400).send({ error: 'room missing' });
    const front = await prisma.roomQueueItem.findFirst({
      where: { roomId: room.id, played: false },
      orderBy: { position: 'asc' },
    });
    if (!front) return { ok: true, queueEmpty: true };
    const isHost = room.hostId === user.id;
    const isAdder = front.addedById === user.id;
    if (!isHost && !isAdder) return reply.code(403).send({ error: 'فقط میزبان یا اضافهکننده میتواند رد شود.' });
    await prisma.roomQueueItem.update({ where: { id: front.id }, data: { played: true } });
    // The next item becomes the front: stamp its start so joiners can seek.
    const next = await prisma.roomQueueItem.findFirst({
      where: { roomId: room.id, played: false },
      orderBy: { position: 'asc' },
    });
    if (next) await prisma.roomQueueItem.update({ where: { id: next.id }, data: { startedAt: new Date() } });
    await broadcastRoom(member.roomId);
    return { ok: true };
  });

  app.post('/api/v1/rooms/leave', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    await prisma.roomMember.deleteMany({ where: { userId: user.id } });
    // Close the live socket too: leaving over REST used to leave the socket
    // bound to the room, so the ex-member kept receiving snapshots and could
    // still queue tracks / chat until the tab was closed.
    closeSocketsForUser(user.id);
    if (member) await broadcastRoom(member.roomId);
    return { ok: true };
  });
}
