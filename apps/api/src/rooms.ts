import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import crypto from 'node:crypto';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasPersonalAccess, hasPersonalWrite } from './acl';
import {
  advanceRoomQueue,
  appendRoomQueueItem,
  broadcastRoom,
  broadcastRoomMessage,
  broadcastQueueVotes,
  closeSocketsForUser,
  isMemberMuted,
  isMemberOnline,
  setMemberMuted,
  clearRoomMutes,
  clearRoomVotes,
  compareQueuePriority,
  getQueueItemVotes,
  hasUserVoted,
  toggleQueueVote,
  ROOM_QUEUE_MAX_UNPLAYED,
} from './rooms-ws';
import { publishRoomEvent } from './room-bus';

const ERR_UNAUTH = 'وارد حساب نشده‌ای.';
const ERR_SCOPE_READ = 'این کلید به دسترسی personal:read نیاز دارد.';
const ERR_SCOPE_WRITE = 'این کلید به دسترسی personal:write نیاز دارد.';
const ERR_NOT_IN_ROOM = 'در اتاقی نیستی.';
const ERR_TRACK_NOT_FOUND = 'ترک پیدا نشد.';
const ERR_ROOM_NOT_FOUND = 'اتاق پیدا نشد.';
const ERR_QUEUE_FULL = `صف اتاق پر است؛ حداکثر ${ROOM_QUEUE_MAX_UNPLAYED} ترک در صف.`;
const ERR_JSON_BODY = 'بدن درخواست باید شیء JSON باشد.';
const ERR_MUTED = 'این عضو میوت شده است.';

type RoomUser = NonNullable<Awaited<ReturnType<typeof userFromRequest>>>;
type Gate =
  | { ok: true; user: RoomUser }
  | { ok: false; status: 401 | 403; error: string };

/**
 * Listen Together v1 — shared rooms. Host creates a room, members join by code,
 * anyone adds tracks; every REST mutation broadcasts a fresh snapshot through
 * the WebSocket hub (rooms-ws.ts), and the REST state remains the fallback.
 */
/**
 * Delete rooms nobody has been a member of for a day. Without this every room
 * ever created (and its queue rows) stayed in the database forever; the code
 * that creates a room has no matching code that ends its life.
 *
 * The clock is the room's last write, not its creation: a room that was busy
 * an hour ago and is empty right now must survive the sweep.
 */
export async function pruneEmptyRooms(maxAgeHours = 24): Promise<number> {
  const cutoff = new Date(Date.now() - maxAgeHours * 60 * 60 * 1000);
  const stale = await prisma.room.findMany({
    where: { updatedAt: { lt: cutoff }, members: { none: {} } },
    select: { id: true, queue: { select: { id: true } } },
  });
  if (stale.length === 0) return 0;
  const result = await prisma.room.deleteMany({ where: { id: { in: stale.map((room) => room.id) } } });
  for (const room of stale) {
    clearRoomMutes(room.id);
    clearRoomVotes(room.id, room.queue.map((item) => item.id));
  }
  return result.count;
}

function roomBody(value: unknown): Record<string, unknown> | null {
  if (value === undefined) return {};
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export async function registerRoomRoutes(app: FastifyInstance) {
  const me = async (req: { headers: Record<string, string | string[] | undefined> }): Promise<Gate> => {
    const user = await userFromRequest(req);
    if (!user) return { ok: false, status: 401, error: ERR_UNAUTH };
    // Rooms/chat are personal data: a key needs explicit personal:read scope.
    if (!hasPersonalAccess(user)) return { ok: false, status: 403, error: ERR_SCOPE_READ };
    return { ok: true, user };
  };

  const writer = async (req: { headers: Record<string, string | string[] | undefined> }): Promise<Gate> => {
    const user = await userFromRequest(req);
    if (!user) return { ok: false, status: 401, error: ERR_UNAUTH };
    if (!hasPersonalWrite(user)) return { ok: false, status: 403, error: ERR_SCOPE_WRITE };
    return { ok: true, user };
  };

  /**
   * Host departure under an existing transaction/client: transfer to the
   * earliest remaining member or delete the room if nobody remains. Returns
   * what must be cleaned up / broadcast once the transaction commits.
   */
  async function applyHostDeparture(
    client: Prisma.TransactionClient,
    roomId: string,
    departingUserId: string,
  ): Promise<{ broadcast: boolean; deleted: boolean; queueItemIds: string[] }> {
    const room = await client.room.findUnique({ where: { id: roomId }, select: { id: true, hostId: true } });
    if (!room) return { broadcast: false, deleted: false, queueItemIds: [] };
    if (room.hostId === departingUserId) {
      const nextHost = await client.roomMember.findFirst({
        where: { roomId },
        orderBy: { joinedAt: 'asc' },
        select: { userId: true },
      });
      if (nextHost) {
        await client.room.update({ where: { id: roomId }, data: { hostId: nextHost.userId } });
        return { broadcast: true, deleted: false, queueItemIds: [] };
      }
      const items = await client.roomQueueItem.findMany({ where: { roomId }, select: { id: true } });
      await client.room.deleteMany({ where: { id: roomId } });
      return { broadcast: false, deleted: true, queueItemIds: items.map((item) => item.id) };
    }
    return { broadcast: true, deleted: false, queueItemIds: [] };
  }

  async function finishHostDeparture(
    roomId: string,
    outcome: { broadcast: boolean; deleted: boolean; queueItemIds: string[] },
  ): Promise<void> {
    if (outcome.deleted) {
      clearRoomMutes(roomId);
      clearRoomVotes(roomId, outcome.queueItemIds);
    } else if (outcome.broadcast) {
      await broadcastRoom(roomId);
    }
  }

  /**
   * Public directory of active rooms. Codes are deliberately NOT returned:
   * joining is still by invitation only, this just makes "what is on" visible.
   */
  app.get('/api/v1/rooms', async (req, reply) => {
    const gate = await me(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const rooms = await prisma.room.findMany({
      select: {
        id: true,
        title: true,
        hostId: true,
        host: { select: { displayName: true } },
        createdAt: true,
        _count: { select: { members: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return {
      rooms: rooms.map((room) => ({
        id: room.id,
        title: room.title,
        hostId: room.hostId,
        host: room.host.displayName,
        members: room._count.members,
        createdAt: room.createdAt.getTime(),
      })),
    };
  });

  app.post('/api/v1/rooms', async (req, reply) => {
    const gate = await writer(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const body = roomBody(req.body);
    if (!body) return reply.code(400).send({ error: ERR_JSON_BODY });
    if (body.title !== undefined && typeof body.title !== 'string') return reply.code(400).send({ error: 'title باید متن باشد.' });
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (title.length > 200) return reply.code(400).send({ error: 'title حداکثر ۲۰۰ نویسه است.' });
    // 4 random bytes → 8 hex chars (~4.3B codes); retry the (rare) collision
    // instead of a 500. Three bytes (16M) was short enough that a patient join
    // flood could stumble into a live room.
    let room = null;
    for (let attempt = 0; attempt < 5 && !room; attempt += 1) {
      const code = crypto.randomBytes(4).toString('hex').toUpperCase();
      try {
        room = await prisma.room.create({ data: { code, title: title || 'اتاق شنیدن با هم', hostId: user.id } });
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err;
      }
    }
    if (!room) return reply.code(503).send({ error: 'ساخت اتاق ممکن نشد' });
    const createdRoom = room;
    // One room per user — swap membership and leave the old room inside one
    // transaction so a concurrent join cannot leave two memberships behind.
    let departure: { roomId: string; outcome: { broadcast: boolean; deleted: boolean; queueItemIds: string[] } } | null = null;
    try {
      departure = await prisma.$transaction(async (tx) => {
        const previous = await tx.roomMember.findUnique({ where: { userId: user.id } });
        await tx.roomMember.deleteMany({ where: { userId: user.id } });
        await tx.roomMember.create({ data: { roomId: createdRoom.id, userId: user.id } });
        if (previous && previous.roomId !== createdRoom.id) {
          const outcome = await applyHostDeparture(tx, previous.roomId, user.id);
          return { roomId: previous.roomId, outcome };
        }
        return null;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        await prisma.room.deleteMany({ where: { id: createdRoom.id } }).catch(() => undefined);
        return reply.code(409).send({ error: 'عضویت هم‌زمان انجام شد؛ دوباره تلاش کن.' });
      }
      throw err;
    }
    if (departure) {
      closeSocketsForUser(user.id, 4403, 'room changed');
      await finishHostDeparture(departure.roomId, departure.outcome);
    }
    return { room: createdRoom };
  });

  app.post('/api/v1/rooms/join', {
    // Room codes are the only secret; keep the join flood bounded so an
    // attacker cannot sweep the (now 8-hex) space by brute force.
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const gate = await writer(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const body = roomBody(req.body);
    const code = body && typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!/^[0-9A-F]{8}$/.test(code)) return reply.code(400).send({ error: 'کد اتاق باید ۸ نویسه هگز باشد.' });
    const room = await prisma.room.findUnique({ where: { code } });
    if (!room) return reply.code(404).send({ error: ERR_ROOM_NOT_FOUND });
    let departure: { roomId: string; outcome: { broadcast: boolean; deleted: boolean; queueItemIds: string[] } } | null = null;
    try {
      departure = await prisma.$transaction(async (tx) => {
        const previous = await tx.roomMember.findUnique({ where: { userId: user.id } });
        await tx.roomMember.upsert({
          where: { userId: user.id },
          update: { roomId: room.id },
          create: { roomId: room.id, userId: user.id },
        });
        // The old room's members must see the departure too, not just the new one.
        if (previous && previous.roomId !== room.id) {
          const outcome = await applyHostDeparture(tx, previous.roomId, user.id);
          return { roomId: previous.roomId, outcome };
        }
        return null;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        return reply.code(409).send({ error: 'عضویت هم‌زمان انجام شد؛ دوباره تلاش کن.' });
      }
      throw err;
    }
    if (departure) {
      closeSocketsForUser(user.id, 4403, 'room changed');
      await finishHostDeparture(departure.roomId, departure.outcome);
    }
    await broadcastRoom(room.id);
    return { room };
  });

  app.get('/api/v1/rooms/state', async (req, reply) => {
    const gate = await me(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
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
        hostId: room.hostId,
        members: room.members.map((m) => ({
          id: m.userId,
          displayName: m.user.displayName,
          muted: isMemberMuted(room.id, m.userId),
          online: isMemberOnline(room.id, m.userId),
        })),
        // Newest-first query keeps the cap on the latest messages; the UI wants
        // them oldest-first so the conversation reads top to bottom.
        messages: [...room.messages].reverse().map((message) => ({
          id: message.id,
          body: message.body,
          createdAt: message.createdAt.toISOString(),
          user: message.user,
        })),
        queue: (() => {
          // Same priority as the WS snapshot and `next`: votes first, then position.
          const orderedQueue = room.queue.slice().sort(compareQueuePriority);
          return orderedQueue.map((q) => ({
            id: q.id,
            startedAt: q.startedAt?.toISOString() ?? null,
            track: {
              id: q.track.id, title: q.track.title, artistName: q.track.artistName,
              coverUrl: q.track.coverUrl, streamUrl: q.track.streamUrl, duration: q.track.duration,
            },
            addedBy: q.addedBy.displayName,
            addedById: q.addedById,
            votes: getQueueItemVotes(q.id),
            voted: hasUserVoted(q.id, user.id),
          }));
        })(),
      },
    };
  });

  /** Chat history for the caller's current room (members only). */
  app.get('/api/v1/rooms/messages', async (req, reply) => {
    const gate = await me(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    if (!member) return reply.code(400).send({ error: ERR_NOT_IN_ROOM });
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
    const gate = await writer(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    if (!member) return reply.code(400).send({ error: ERR_NOT_IN_ROOM });
    if (isMemberMuted(member.roomId, user.id)) return reply.code(403).send({ error: ERR_MUTED });
    const roomBodyInput = roomBody(req.body);
    const text = roomBodyInput && typeof roomBodyInput.body === 'string' ? roomBodyInput.body.trim() : '';
    if (!roomBodyInput) return reply.code(400).send({ error: ERR_JSON_BODY });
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

  app.post('/api/v1/rooms/queue', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const gate = await writer(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    if (!member) return reply.code(400).send({ error: ERR_NOT_IN_ROOM });
    if (isMemberMuted(member.roomId, user.id)) return reply.code(403).send({ error: ERR_MUTED });
    const body = roomBody(req.body);
    if (!body) return reply.code(400).send({ error: ERR_JSON_BODY });
    const trackId = typeof body.trackId === 'string' ? body.trackId.trim() : '';
    if (!trackId || trackId.length > 200) return reply.code(400).send({ error: 'trackId باید متن معتبر باشد.' });
    // Same visibility gate as the WebSocket add path: hidden tracks are not queueable.
    const track = await prisma.track.findFirst({ where: { id: trackId, hiddenFromPublic: false }, select: { id: true } });
    if (!track) return reply.code(404).send({ error: ERR_TRACK_NOT_FOUND });
    const appended = await appendRoomQueueItem(member.roomId, track.id, user.id);
    if (!appended.ok) return reply.code(409).send({ error: ERR_QUEUE_FULL });
    await broadcastRoom(member.roomId);
    return { item: appended.item };
  });

  /** Party Mode: Vote up/down on a room queue item. */
  app.post('/api/v1/rooms/queue/:itemId/vote', async (req, reply) => {
    const gate = await writer(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    if (!member) return reply.code(400).send({ error: ERR_NOT_IN_ROOM });
    const { itemId } = req.params as { itemId: string };
    const queueItem = await prisma.roomQueueItem.findUnique({ where: { id: itemId } });
    if (!queueItem || queueItem.roomId !== member.roomId) return reply.code(404).send({ error: 'آیتم صف پیدا نشد.' });
    const voteRes = toggleQueueVote(itemId, user.id, member.roomId);
    broadcastQueueVotes(member.roomId, itemId);
    await broadcastRoom(member.roomId);
    return { ok: true, ...voteRes };
  });

  /** Host marks the front item played ⇒ everyone advances together (poll sync). */
  app.post('/api/v1/rooms/next', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const gate = await writer(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
    if (!member) return reply.code(400).send({ error: ERR_NOT_IN_ROOM });
    const result = await advanceRoomQueue(member.roomId, user.id);
    if (result === 'queueEmpty') return { ok: true, queueEmpty: true };
    if (result === 'roomMissing') return reply.code(400).send({ error: ERR_ROOM_NOT_FOUND });
    if (result === 'forbidden') return reply.code(403).send({ error: 'فقط میزبان یا اضافه‌کننده می‌تواند رد شود.' });
    await broadcastRoom(member.roomId);
    return { ok: true };
  });

  /**
   * Host-only moderation. `Room.hostId` is the single source of truth: hiding
   * the buttons in the UI is cosmetic, the server always re-checks it. Mute is
   * enforced on both transports (REST here, WebSocket in rooms-ws.ts).
   */
  async function hostRoom(userId: string) {
    const member = await prisma.roomMember.findUnique({ where: { userId } });
    if (!member) return null;
    const room = await prisma.room.findUnique({ where: { id: member.roomId } });
    return room && room.hostId === userId ? room : null;
  }

  app.post('/api/v1/rooms/members/:userId/mute', async (req, reply) => {
    const gate = await writer(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const { userId } = req.params as { userId: string };
    if (userId === user.id) return reply.code(400).send({ error: 'نمی‌توانی خودت را میوت کنی.' });
    const room = await hostRoom(user.id);
    if (!room) return reply.code(403).send({ error: 'فقط میزبان می‌تواند اعضا را میوت کند.' });
    const target = await prisma.roomMember.findUnique({ where: { userId } });
    if (!target || target.roomId !== room.id) return reply.code(404).send({ error: 'عضو پیدا نشد.' });
    const body = roomBody(req.body);
    if (!body) return reply.code(400).send({ error: ERR_JSON_BODY });
    if (body.muted !== undefined && typeof body.muted !== 'boolean') return reply.code(400).send({ error: 'muted باید boolean باشد.' });
    const next = body.muted ?? true;
    setMemberMuted(room.id, userId, next);
    // Other replicas hold their own mute map; tell them about this decision.
    void publishRoomEvent({ kind: 'mute', roomId: room.id, userId, muted: next });
    await broadcastRoom(room.id);
    return { ok: true, muted: next };
  });

  app.post('/api/v1/rooms/members/:userId/kick', async (req, reply) => {
    const gate = await writer(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const { userId } = req.params as { userId: string };
    if (userId === user.id) return reply.code(400).send({ error: 'نمی‌توانی خودت را اخراج کنی.' });
    const room = await hostRoom(user.id);
    if (!room) return reply.code(403).send({ error: 'فقط میزبان می‌تواند عضوی را اخراج کند.' });
    const target = await prisma.roomMember.findUnique({ where: { userId } });
    if (!target || target.roomId !== room.id) return reply.code(404).send({ error: 'عضو پیدا نشد.' });
    const queueItems = await prisma.roomQueueItem.findMany({ where: { roomId: room.id }, select: { id: true } });
    await prisma.roomMember.delete({ where: { userId } });
    setMemberMuted(room.id, userId, false);
    clearRoomVotes(room.id, queueItems.map((item) => item.id));
    // Kick must be immediate: close the socket so the removed member stops
    // receiving snapshots and cannot act until they explicitly rejoin.
    closeSocketsForUser(userId, 4403, 'removed by host');
    await broadcastRoom(room.id);
    return { ok: true };
  });

  app.post('/api/v1/rooms/leave', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const gate = await writer(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const departure = await prisma.$transaction(async (tx) => {
      const member = await tx.roomMember.findUnique({ where: { userId: user.id } });
      await tx.roomMember.deleteMany({ where: { userId: user.id } });
      if (!member) return null;
      return { roomId: member.roomId, outcome: await applyHostDeparture(tx, member.roomId, user.id) };
    });
    if (departure) setMemberMuted(departure.roomId, user.id, false);
    // Close the live socket too: leaving over REST used to leave the socket
    // bound to the room, so the ex-member kept receiving snapshots and could
    // still queue tracks / chat until the tab was closed.
    closeSocketsForUser(user.id);
    if (departure) {
      closeSocketsForUser(user.id, 4403, 'room changed');
      await finishHostDeparture(departure.roomId, departure.outcome);
    }
    return { ok: true };
  });

  /**
   * Hand the room to another member. Hosting was frozen at creation: a host who
   * wanted out could only close the tab, which left the room unmoderatable —
   * nobody could advance the queue, mute or kick — with no way to pass it on.
   */
  app.post('/api/v1/rooms/transfer', async (req, reply) => {
    const gate = await writer(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const room = await hostRoom(user.id);
    if (!room) return reply.code(403).send({ error: 'فقط میزبان می‌تواند میزبانی را منتقل کند.' });
    const body = roomBody(req.body);
    if (!body || typeof body.userId !== 'string' || !body.userId) {
      return reply.code(400).send({ error: 'userId لازم است.' });
    }
    const targetId = body.userId;
    if (targetId === user.id) return reply.code(400).send({ error: 'میزبان همین حالاست.' });
    const target = await prisma.roomMember.findUnique({ where: { userId: targetId } });
    if (!target || target.roomId !== room.id) return reply.code(404).send({ error: 'عضو پیدا نشد.' });
    await prisma.room.update({ where: { id: room.id }, data: { hostId: targetId } });
    // Other replicas hold a cached snapshot; tell them the host changed.
    void publishRoomEvent({ kind: 'room', roomId: room.id });
    await broadcastRoom(room.id);
    return { ok: true, hostId: targetId };
  });

  /**
   * Host ends the room for everyone. Members, queue and chat cascade with the
   * row, so this is the only way to clean up after a session (everyone leaving
   * one by one used to leave orphaned rooms behind until the hourly sweep).
   */
  app.post('/api/v1/rooms/close', async (req, reply) => {
    const gate = await writer(req);
    if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
    const user = gate.user;
    const room = await hostRoom(user.id);
    if (!room) return reply.code(403).send({ error: 'فقط میزبان می‌تواند اتاق را ببندد.' });
    const members = await prisma.roomMember.findMany({ where: { roomId: room.id }, select: { userId: true } });
    const queueItems = await prisma.roomQueueItem.findMany({ where: { roomId: room.id }, select: { id: true } });
    await prisma.room.delete({ where: { id: room.id } });
    clearRoomMutes(room.id);
    clearRoomVotes(room.id, queueItems.map((item) => item.id));
    // Close every socket immediately: a deleted room must not keep streaming
    // snapshots to people who are still connected.
    for (const m of members) {
      setMemberMuted(room.id, m.userId, false);
      closeSocketsForUser(m.userId, 4404, 'room closed');
      void publishRoomEvent({ kind: 'kick', userId: m.userId, code: 4404, reason: 'room closed' });
    }
    return { ok: true };
  });
}
