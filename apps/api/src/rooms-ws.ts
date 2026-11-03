/**
 * Realtime room sync — WebSocket hub (Phase 3).
 * Protocol: the client opens /api/v1/rooms/ws and sends
 * `{"type":"auth","token":"<session>"}` as its first message (the token must
 * not ride in the URL, where proxies log it). The server validates the session,
 * joins the socket to the member's room channel, and broadcasts `room` state
 * snapshots on every add/next/leave. Clients that send `"next"` / `"skip"`
 * trigger the same server-side actions as the REST routes (host/adder guard
 * applies). Connections that do not authenticate within 10s are closed.
 */
import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { prisma } from './db';
import { userFromRequest, type AuthedUser } from './auth';

interface Channel {
  sockets: Set<import('ws').WebSocket>;
}

const channels = new Map<string, Channel>(); // roomId → sockets

export async function broadcastRoom(roomId: string) {
  const channel = channels.get(roomId);
  if (!channel || channel.sockets.size === 0) return;
  const room = await prisma.room.findUnique({
    where: { id: roomId },
    include: {
      host: { select: { displayName: true } },
      members: { include: { user: { select: { displayName: true } } } },
      queue: { where: { played: false }, orderBy: { position: 'asc' }, include: { track: true, addedBy: { select: { displayName: true } } } },
    },
  });
  if (!room) return;
  const payload = JSON.stringify({
    type: 'room',
    room: {
      code: room.code,
      title: room.title,
      host: room.host.displayName,
      members: room.members.map((m) => m.user.displayName),
      queue: room.queue.map((q) => ({
        id: q.id,
        startedAt: q.startedAt?.toISOString() ?? null,
        addedBy: q.addedBy.displayName,
        track: {
          id: q.track.id, title: q.track.title, artistName: q.track.artistName,
          coverUrl: q.track.coverUrl, streamUrl: q.track.streamUrl, duration: q.track.duration,
        },
      })),
    },
  });
  for (const ws of channel.sockets) {
    try { ws.send(payload); } catch { /* connection closing */ }
  }
}

export async function registerRoomWs(app: FastifyInstance) {
  await app.register(websocket);
  app.get('/api/v1/rooms/ws', { websocket: true }, (socket: import('ws').WebSocket) => {
    let user: AuthedUser | null = null;
    let roomId: string | null = null;

    const authTimer = setTimeout(() => {
      if (!user) socket.close(4401, 'auth required');
    }, 10_000);
    authTimer.unref?.();

    const join = async (rawToken: string) => {
      const fakeReq = { headers: { authorization: `Bearer ${rawToken}` } } as never;
      user = await userFromRequest(fakeReq);
      if (!user) { socket.close(4401, 'invalid session'); return; }
      const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
      if (!member) { socket.close(4404, 'not in a room'); return; }
      roomId = member.roomId;
      const channel = channels.get(roomId) ?? { sockets: new Set() };
      channel.sockets.add(socket);
      channels.set(roomId, channel);
      await broadcastRoom(roomId); // initial snapshot
    };

    socket.on('message', async (raw: Buffer) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; token?: unknown; trackId?: unknown };
        if (!user) {
          if (msg.type === 'auth' && typeof msg.token === 'string') {
            clearTimeout(authTimer);
            await join(msg.token);
          } else {
            socket.close(4401, 'auth required');
          }
          return;
        }
        if (!roomId) return;
        if (msg.type === 'add' && typeof msg.trackId === 'string') {
          const track = await prisma.track.findUnique({ where: { id: msg.trackId } });
          if (!track) return;
          const position = await prisma.roomQueueItem.count({ where: { roomId, played: false } });
          await prisma.roomQueueItem.create({ data: { roomId, trackId: track.id, addedById: user.id, position } });
          await broadcastRoom(roomId);
        } else if (msg.type === 'next') {
          const front = await prisma.roomQueueItem.findFirst({
            where: { roomId, played: false },
            orderBy: { position: 'asc' },
          });
          if (!front) return;
          const room = await prisma.room.findUnique({ where: { id: roomId } });
          if (!room) return;
          if (room.hostId !== user.id && front.addedById !== user.id) return; // guard
          await prisma.roomQueueItem.update({ where: { id: front.id }, data: { played: true } });
          const next = await prisma.roomQueueItem.findFirst({
            where: { roomId, played: false },
            orderBy: { position: 'asc' },
          });
          if (next) await prisma.roomQueueItem.update({ where: { id: next.id }, data: { startedAt: new Date() } });
          await broadcastRoom(roomId);
        }
      } catch { /* malformed message — ignore */ }
    });

    socket.on('close', () => {
      clearTimeout(authTimer);
      if (!roomId) return;
      const channel = channels.get(roomId);
      channel?.sockets.delete(socket);
      // Empty channels used to stay in the map forever (one per room ever opened).
      if (channel && channel.sockets.size === 0) channels.delete(roomId);
    });
  });
}
