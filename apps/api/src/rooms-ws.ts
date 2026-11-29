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
import { hasPersonalAccess, hasPersonalWrite } from './acl';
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

/**
 * Party Mode: Collaborative Queue Voting.
 * queueItemId → Set of userIds who upvoted this item.
 */
const queueVotes = new Map<string, Set<string>>();

export function getQueueItemVotes(queueItemId: string): number {
  return queueVotes.get(queueItemId)?.size ?? 0;
}

export function hasUserVoted(queueItemId: string, userId: string): boolean {
  return queueVotes.get(queueItemId)?.has(userId) ?? false;
}

export function toggleQueueVote(queueItemId: string, userId: string): { votes: number; voted: boolean } {
  const voters = queueVotes.get(queueItemId) ?? new Set<string>();
  let voted = false;
  if (voters.has(userId)) {
    voters.delete(userId);
    voted = false;
  } else {
    voters.add(userId);
    voted = true;
  }
  if (voters.size === 0) queueVotes.delete(queueItemId);
  else queueVotes.set(queueItemId, voters);
  return { votes: voters.size, voted };
}

/** roomId → user ids with at least one live socket here (merged across replicas). */
const presence = new Map<string, Set<string>>();
/** Durable fallback: last socket sighting from RoomMember, so presence survives
 *  a full process restart until the short TTL expires. */
const lastSeen = new Map<string, number>();
const PRESENCE_TTL_MS = 90_000;
const LAST_SEEN_MAX_ENTRIES = 10_000;

function presenceKey(roomId: string, userId: string): string {
  return `${roomId}:${userId}`;
}

/** TTL-prune on writes, refresh recency, and bound memory with LRU eviction. */
export function rememberLastSeen(
  cache: Map<string, number>,
  roomId: string,
  userId: string,
  seenAt: number,
  now = Date.now(),
  maxEntries = LAST_SEEN_MAX_ENTRIES,
): void {
  for (const [key, at] of cache) {
    if (!presenceFresh(at, now)) cache.delete(key);
  }
  const key = presenceKey(roomId, userId);
  cache.delete(key);
  cache.set(key, seenAt);
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function touchLastSeen(roomId: string, userId: string, at = Date.now()) {
  rememberLastSeen(lastSeen, roomId, userId, at);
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
  } else {
    set.delete(userId);
    lastSeen.delete(presenceKey(roomId, userId));
  }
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
  const key = presenceKey(roomId, userId);
  const fresh = presenceFresh(lastSeen.get(key), now);
  if (!fresh) lastSeen.delete(key);
  return fresh;
}

/** Hydrate the durable sighting when a socket joins, so a fresh process can
 *  still show "recently online" before its first live NOTIFY. */
export async function hydratePresence(roomId: string, userId: string): Promise<void> {
  const member = await prisma.roomMember.findUnique({
    where: { userId },
    select: { roomId: true, lastSeenAt: true },
  });
  if (member?.roomId === roomId && member.lastSeenAt) {
    rememberLastSeen(lastSeen, roomId, userId, member.lastSeenAt.getTime());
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
  const unplayed = room.queue;
  const currentItem = unplayed[0];
  const upcoming = unplayed.slice(1).sort((a, b) => {
    const vA = getQueueItemVotes(a.id);
    const vB = getQueueItemVotes(b.id);
    if (vB !== vA) return vB - vA;
    return a.position - b.position;
  });
  const orderedQueue = currentItem ? [currentItem, ...upcoming] : [];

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
      queue: orderedQueue.map((q) => ({
        id: q.id,
        startedAt: q.startedAt?.toISOString() ?? null,
        addedBy: q.addedBy.displayName,
        addedById: q.addedById,
        votes: getQueueItemVotes(q.id),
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

const ALLOWED_REACTIONS = new Set(['🔥', '❤️', '👏', '🎵', '💃', '🤩']);

/** Push an ephemeral live emoji reaction to everyone in the room. */
export function broadcastRoomReaction(roomId: string, reaction: { id: string; emoji: string; userName: string }) {
  const channel = channels.get(roomId);
  if (!channel || channel.sockets.size === 0) return;
  const payload = JSON.stringify({ type: 'reaction', reaction });
  for (const ws of channel.sockets) {
    try { ws.send(payload); } catch { /* connection closing */ }
  }
}

/** Push host seek position to all room listeners for synchronized playback. */
export function broadcastRoomSeek(roomId: string, position: number, senderSocket?: import('ws').WebSocket) {
  const channel = channels.get(roomId);
  if (!channel || channel.sockets.size === 0) return;
  const payload = JSON.stringify({ type: 'sync_seek', position, at: Date.now() });
  for (const ws of channel.sockets) {
    if (ws === senderSocket) continue;
    try { ws.send(payload); } catch { /* connection closing */ }
  }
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

export type RoomAdvanceResult = 'advanced' | 'queueEmpty' | 'roomMissing' | 'forbidden';

function roomLockKey(roomId: string): number {
  return [...`room:${roomId}`].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) | 0, 0);
}

/** Serialize room-wide queue mutations without needing a new uniqueness constraint. */
export async function appendRoomQueueItem(roomId: string, trackId: string, userId: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${roomLockKey(roomId)})`;
    const last = await tx.roomQueueItem.aggregate({ where: { roomId, played: false }, _max: { position: true } });
    const position = (last._max.position ?? -1) + 1;
    return tx.roomQueueItem.create({
      data: { roomId, trackId, addedById: userId, position, startedAt: position === 0 ? new Date() : null },
    });
  });
}

/** Advance exactly one queue item while rechecking the host/adder guard under lock. */
export async function advanceRoomQueue(roomId: string, userId: string): Promise<RoomAdvanceResult> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${roomLockKey(roomId)})`;
    const front = await tx.roomQueueItem.findFirst({
      where: { roomId, played: false },
      orderBy: { position: 'asc' },
    });
    if (!front) return 'queueEmpty' as const;
    const room = await tx.room.findUnique({ where: { id: roomId }, select: { hostId: true } });
    if (!room) return 'roomMissing' as const;
    if (room.hostId !== userId && front.addedById !== userId) return 'forbidden' as const;
    await tx.roomQueueItem.update({ where: { id: front.id }, data: { played: true } });
    const candidates = await tx.roomQueueItem.findMany({
      where: { roomId, played: false },
      orderBy: { position: 'asc' },
    });
    if (candidates.length > 0) {
      const next = candidates.slice().sort((a, b) => {
        const vA = getQueueItemVotes(a.id);
        const vB = getQueueItemVotes(b.id);
        if (vB !== vA) return vB - vA;
        return a.position - b.position;
      })[0];
      if (next) await tx.roomQueueItem.update({ where: { id: next.id }, data: { startedAt: new Date() } });
    }
    return 'advanced' as const;
  });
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
    let nextWindowStart = Date.now();
    let nextCount = 0;
    let joining = false;

    const authTimer = setTimeout(() => {
      if (!user) socket.close(4401, 'auth required');
    }, 10_000);
    authTimer.unref?.();

    const join = async (rawToken: string) => {
      if (joining || user) return;
      joining = true;
      try {
        const fakeReq = { headers: { authorization: `Bearer ${rawToken}` } } as never;
        const candidate = await userFromRequest(fakeReq);
        if (!candidate || !hasPersonalAccess(candidate)) { socket.close(4401, 'invalid session'); return; }
        const member = await prisma.roomMember.findUnique({ where: { userId: candidate.id } });
        if (!member) { socket.close(4404, 'not in a room'); return; }
        roomId = member.roomId;
        await hydratePresence(roomId, candidate.id);
        user = candidate;
        socketUsers.set(socket, user.id);
        setPresence(roomId, user.id, true);
        const channel = channels.get(roomId) ?? { sockets: new Set() };
        channel.sockets.add(socket);
        channels.set(roomId, channel);
        clearTimeout(authTimer);
        await broadcastRoom(roomId); // initial snapshot
      } catch (err) {
        // Auth and hydration failures must not leave an open unauthenticated
        // socket whose timer was already cancelled by the message handler.
        console.warn('[rooms-ws] join failed:', (err as Error)?.message ?? err);
        socket.close(user ? 1011 : 4401, user ? 'join failed' : 'authentication failed');
      } finally {
        joining = false;
      }
    };

    socket.on('message', async (raw: Buffer) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; token?: unknown; trackId?: unknown; body?: unknown };
        if (!user) {
          if (msg.type === 'auth' && typeof msg.token === 'string') {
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
        // A read-only personal key may subscribe to snapshots, never mutate one.
        // vote / react / sync_seek are mutations too — they used to slip past this
        // gate while the equivalent REST routes all required writer access.
        if (
          (msg.type === 'add' || msg.type === 'next' || msg.type === 'skip' || msg.type === 'chat' ||
            msg.type === 'vote' || msg.type === 'react' || msg.type === 'sync_seek') &&
          !hasPersonalWrite(user)
        ) {
          socket.close(4403, 'personal:write required');
          return;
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
          // Rest and WebSocket share the same transaction/advisory lock.
          await appendRoomQueueItem(roomId, track.id, user.id);
          await broadcastRoom(roomId);
        } else if (msg.type === 'next' || msg.type === 'skip') {
          const now = Date.now();
          if (now - nextWindowStart > 10_000) {
            nextWindowStart = now;
            nextCount = 0;
          }
          nextCount += 1;
          if (nextCount > 10) return;
          if (await advanceRoomQueue(roomId, user.id) !== 'advanced') return;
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
        } else if (msg.type === 'vote' && typeof (msg as { queueItemId?: unknown }).queueItemId === 'string') {
          const queueItemId = (msg as { queueItemId: string }).queueItemId;
          toggleQueueVote(queueItemId, user.id);
          await broadcastRoom(roomId);
        } else if (msg.type === 'react' && typeof (msg as { emoji?: unknown }).emoji === 'string') {
          if (isMemberMuted(roomId, user.id)) return;
          const emoji = (msg as { emoji: string }).emoji.trim();
          if (!ALLOWED_REACTIONS.has(emoji)) return;
          broadcastRoomReaction(roomId, {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            emoji,
            userName: user.displayName,
          });
        } else if (msg.type === 'sync_seek' && typeof (msg as { position?: unknown }).position === 'number') {
          const pos = (msg as { position: number }).position;
          if (!Number.isFinite(pos) || pos < 0) return;
          const room = await prisma.room.findUnique({ where: { id: roomId }, select: { hostId: true } });
          if (room && room.hostId === user.id) {
            broadcastRoomSeek(roomId, pos, socket);
          }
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
