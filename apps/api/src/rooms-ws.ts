/**
 * Realtime room sync — WebSocket hub (Phase 3).
 * Protocol: the client opens /api/v1/rooms/ws and sends
 * `{"type":"auth","token":"<session>"}` as its first message (the token must
 * not ride in the URL, where proxies log it). The server validates the session,
 * joins the socket to the member's room channel, and broadcasts `room` state
 * snapshots on every add/next/leave. Clients that send `"next"` / `"skip"`
 * trigger the same server-side actions as the REST routes (host/adder guard
 * applies). Chat is `{"type":"chat","body":"..."}`: the server stores the row,
 * broadcasts `{"type":"message","message":{...}}` and throttles each socket;
 * queue adds carry their own per-socket budget.
 * Connections that do not authenticate within 10s are closed.
 */
import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { prisma } from './db';
import { userFromRequest, type AuthedUser } from './auth';
import { hasPersonalAccess } from './acl';
import { publishRoomEvent, setRoomBusHandlers } from './room-bus';

interface Channel {
  sockets: Set<import('ws').WebSocket>;
}

const channels = new Map<string, Channel>(); // roomId → sockets
/** socket → authenticated user id, so a REST `leave` can close the live socket. */
const socketUsers = new Map<import('ws').WebSocket, string>();
/**
 * roomId → muted user ids. Moderation state lives beside the in-memory socket
 * hub (same process, same lifecycle): a mute survives chat/queue events but is
 * intentionally not a durable account-level ban.
 */
const mutedRooms = new Map<string, Set<string>>();

/** roomId → user ids with at least one live socket here (merged across replicas). */
const presence = new Map<string, Set<string>>();
/** Durable fallback: last socket sighting from RoomMember, so presence survives
 *  a full process restart until the short TTL expires. */
const lastSeen = new Map<string, number>();
const PRESENCE_TTL_MS = 90_000;

function presenceKey(roomId: string, userId: string): string {
  return `${roomId}:${userId}`;
}

function touchLastSeen(roomId: string, userId: string, at = Date.now()) {
  lastSeen.set(presenceKey(roomId, userId), at);
  void prisma.roomMember.updateMany({
    where: { roomId, userId },
    data: { lastSeenAt: new Date(at) },
  }).catch(() => { /* presence is best-effort, never a transport failure */ });
}

function setPresence(roomId: string, userId: string, online: boolean, publish = true): boolean {
  const set = presence.get(roomId) ?? new Set<string>();
  const before = set.has(userId);
  if (online) {
    set.add(userId);
    touchLastSeen(roomId, userId);
  } else set.delete(userId);
  if (set.size === 0) presence.delete(roomId);
  else presence.set(roomId, set);
  if (publish && before !== online) void publishRoomEvent({ kind: 'presence', roomId, userId, online });
  return before !== online;
}

export function isMemberMuted(roomId: string, userId: string): boolean {
  return mutedRooms.get(roomId)?.has(userId) ?? false;
}

/** Pure TTL check, shared by the live-socket map and the durable lastSeen map. */
export function presenceFresh(seenAt: number | undefined | null, now = Date.now(), ttl = PRESENCE_TTL_MS): boolean {
  return typeof seenAt === 'number' && now - seenAt <= ttl && now >= seenAt;
}

export function isMemberOnline(roomId: string, userId: string, now = Date.now()): boolean {
  if (presence.get(roomId)?.has(userId)) return true;
  return presenceFresh(lastSeen.get(presenceKey(roomId, userId)), now);
}

/** Hydrate the durable sighting when a socket joins, so a fresh process can
 *  still show "recently online" before its first live NOTIFY. */
export async function hydratePresence(roomId: string, userId: string): Promise<void> {
  const member = await prisma.roomMember.findUnique({
    where: { userId },
    select: { roomId: true, lastSeenAt: true },
  });
  if (member?.roomId === roomId && member.lastSeenAt) {
    lastSeen.set(presenceKey(roomId, userId), member.lastSeenAt.getTime());
  }
}

/** Host moderation: mute or unmute a member in the given room. */
export function setMemberMuted(roomId: string, userId: string, muted: boolean) {
  if (muted) {
    const set = mutedRooms.get(roomId) ?? new Set<string>();
    set.add(userId);
    mutedRooms.set(roomId, set);
    return;
  }
  const set = mutedRooms.get(roomId);
  if (set) {
    set.delete(userId);
    if (set.size === 0) mutedRooms.delete(roomId);
  }
}

/** Drop all mute state for a room (e.g. once it has been pruned). */
export function clearRoomMutes(roomId: string) {
  mutedRooms.delete(roomId);
}

function detach(socket: import('ws').WebSocket, roomId: string | null) {
  if (!roomId) return;
  const channel = channels.get(roomId);
  channel?.sockets.delete(socket);
  if (channel && channel.sockets.size === 0) channels.delete(roomId);
}

/**
 * Close every live socket of a user. Called when they leave the room over REST:
 * membership is re-checked on every socket action too, but closing immediately
 * also stops the snapshot stream (which carries track stream URLs).
 */
export function closeSocketsForUser(userId: string, code = 4403, reason = 'left the room', publish = true) {
  for (const [socket, uid] of socketUsers) {
    if (uid !== userId) continue;
    try { socket.close(code, reason); } catch { /* already closing */ }
  }
  if (publish) void publishRoomEvent({ kind: 'kick', userId, code, reason });
}

export async function broadcastRoom(roomId: string, publish = true) {
  if (publish) void publishRoomEvent({ kind: 'room', roomId });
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
      hostId: room.hostId,
      members: room.members.map((m) => ({
        id: m.userId,
        displayName: m.user.displayName,
        muted: isMemberMuted(roomId, m.userId),
        online: isMemberOnline(roomId, m.userId),
      })),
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

export interface RoomMessagePayload {
  id: string;
  body: string;
  createdAt: string;
  user: { id: string; displayName: string };
}

/** Push one chat message to the room channel without resending the whole queue. */
export async function broadcastRoomMessage(roomId: string, message: RoomMessagePayload, publish = true) {
  if (publish) void publishRoomEvent({ kind: 'message', roomId, message });
  const channel = channels.get(roomId);
  if (!channel || channel.sockets.size === 0) return;
  const payload = JSON.stringify({ type: 'message', message });
  for (const ws of channel.sockets) {
    try { ws.send(payload); } catch { /* connection closing */ }
  }
}

export async function registerRoomWs(app: FastifyInstance) {
  // A NOTIFY from another replica is already persisted; only fan it out to our
  // own sockets. `publish: false` below breaks the loop.
  setRoomBusHandlers({
    onRoom: (roomId) => { void broadcastRoom(roomId, false); },
    onMessage: (roomId, message) => { void broadcastRoomMessage(roomId, message as RoomMessagePayload, false); },
    onMute: (roomId, userId, muted) => {
      setMemberMuted(roomId, userId, muted);
      void broadcastRoom(roomId, false);
    },
    onKick: (userId, code, reason) => closeSocketsForUser(userId, code ?? 4403, reason ?? 'removed by host', false),
    onPresence: (roomId, userId, online) => {
      if (setPresence(roomId, userId, online, false)) void broadcastRoom(roomId, false);
    },
  });
  await app.register(websocket);
  app.get('/api/v1/rooms/ws', { websocket: true }, (socket: import('ws').WebSocket) => {
    let user: AuthedUser | null = null;
    let roomId: string | null = null;
    // Per-socket budgets; the REST routes have a Fastify limiter, raw sockets
    // need their own so one client cannot flood the room.
    let chatWindowStart = Date.now();
    let chatCount = 0;
    let addWindowStart = Date.now();
    let addCount = 0;

    const authTimer = setTimeout(() => {
      if (!user) socket.close(4401, 'auth required');
    }, 10_000);
    authTimer.unref?.();

    const join = async (rawToken: string) => {
      const fakeReq = { headers: { authorization: `Bearer ${rawToken}` } } as never;
      user = await userFromRequest(fakeReq);
      if (!user || !hasPersonalAccess(user)) { socket.close(4401, 'invalid session'); return; }
      const member = await prisma.roomMember.findUnique({ where: { userId: user.id } });
      if (!member) { socket.close(4404, 'not in a room'); return; }
      roomId = member.roomId;
      await hydratePresence(roomId, user.id);
      socketUsers.set(socket, user.id);
      setPresence(roomId, user.id, true);
      const channel = channels.get(roomId) ?? { sockets: new Set() };
      channel.sockets.add(socket);
      channels.set(roomId, channel);
      await broadcastRoom(roomId); // initial snapshot
    };

    socket.on('message', async (raw: Buffer) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; token?: unknown; trackId?: unknown; body?: unknown };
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
        // Membership can change while the socket stays open (REST leave/join).
        // `roomId` is bound once at auth time, so every action re-validates it:
        // a former member used to keep adding tracks and chatting, and kept
        // receiving snapshots, after leaving the room.
        const current = await prisma.roomMember.findUnique({ where: { userId: user.id } });
        if (!current) {
          socket.close(4403, 'left the room');
          return;
        }
        if (current.roomId !== roomId) {
          detach(socket, roomId);
          setPresence(roomId, user.id, false);
          roomId = current.roomId;
          setPresence(roomId, user.id, true);
          const switched = channels.get(roomId) ?? { sockets: new Set() };
          switched.sockets.add(socket);
          channels.set(roomId, switched);
          await broadcastRoom(roomId);
        }
        if (msg.type === 'add' && typeof msg.trackId === 'string') {
          // A muted member can listen but cannot add tracks or chat.
          if (isMemberMuted(roomId, user.id)) return;
          const now = Date.now();
          if (now - addWindowStart > 10_000) {
            addWindowStart = now;
            addCount = 0;
          }
          addCount += 1;
          if (addCount > 20) return;
          const track = await prisma.track.findUnique({ where: { id: msg.trackId } });
          if (!track) return;
          const last = await prisma.roomQueueItem.aggregate({ where: { roomId, played: false }, _max: { position: true } });
          const position = (last._max.position ?? -1) + 1;
          // The first item is already playing, so its clock starts now (the REST
          // route did this; the socket path left it null, so late joiners could
          // not seek until the first `next`).
          await prisma.roomQueueItem.create({
            data: { roomId, trackId: track.id, addedById: user.id, position, startedAt: position === 0 ? new Date() : null },
          });
          await broadcastRoom(roomId);
        } else if (msg.type === 'next' || msg.type === 'skip') {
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
        } else if (msg.type === 'chat' && typeof msg.body === 'string') {
          if (isMemberMuted(roomId, user.id)) return;
          const text = msg.body.trim();
          if (!text || text.length > 500) return;
          const now = Date.now();
          if (now - chatWindowStart > 10_000) {
            chatWindowStart = now;
            chatCount = 0;
          }
          chatCount += 1;
          if (chatCount > 10) return;
          const message = await prisma.roomMessage.create({
            data: { roomId, userId: user.id, body: text },
            include: { user: { select: { id: true, displayName: true } } },
          });
          await broadcastRoomMessage(roomId, {
            id: message.id,
            body: message.body,
            createdAt: message.createdAt.toISOString(),
            user: message.user,
          });
        }
      } catch { /* malformed message — ignore */ }
    });

    socket.on('close', () => {
      clearTimeout(authTimer);
      socketUsers.delete(socket);
      // Empty channels used to stay in the map forever (one per room ever opened).
      detach(socket, roomId);
      if (roomId) {
        const stillHere = [...(channels.get(roomId)?.sockets ?? [])]
          .some((ws) => socketUsers.get(ws) === user?.id);
        if (!stillHere && user) setPresence(roomId, user.id, false);
      }
    });
  });
}
