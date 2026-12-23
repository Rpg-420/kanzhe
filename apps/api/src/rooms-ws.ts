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
import { isRoomBusStarted, publishRoomEvent, setRoomBusHandlers } from './room-bus';

interface Channel {
  sockets: Set<import('ws').WebSocket>;
}

const channels = new Map<string, Channel>(); // roomId → sockets
/** socket → authenticated user id, so a REST `leave` can close the live socket. */
const socketUsers = new Map<import('ws').WebSocket, string>();
const socketChecks = new Map<import('ws').WebSocket, () => Promise<boolean>>();
async function sendAuthorized(socket: import('ws').WebSocket, payload: string): Promise<void> {
  try { if (await socketChecks.get(socket)?.()) socket.send(payload); } catch { socket.close(4401, 'authorization unavailable'); }
}
/**
 * roomId → muted user ids. Moderation state lives beside the in-memory socket
 * hub (same process, same lifecycle): a mute survives chat/queue events but is
 * intentionally not a durable account-level ban.
 */
const mutedRooms = new Map<string, Set<string>>();

/**
 * Party Mode: Collaborative Queue Voting.
 * queueItemId → Set of userIds who upvoted this item.
 * queueVoteRooms remembers which room owns each item so a room close/prune/
 * delete can drop all of its vote state without a database round-trip.
 */
const queueVotes = new Map<string, Set<string>>();
const queueVoteRooms = new Map<string, string>();

export function getQueueItemVotes(queueItemId: string): number {
  return queueVotes.get(queueItemId)?.size ?? 0;
}

/** Voter ids for an item, used by the WebSocket snapshot so clients can derive `voted`. */
export function getQueueItemVoters(queueItemId: string): string[] {
  return [...(queueVotes.get(queueItemId) ?? [])];
}

export function hasUserVoted(queueItemId: string, userId: string): boolean {
  return queueVotes.get(queueItemId)?.has(userId) ?? false;
}

/** Apply an authoritative vote set received from another replica. */
export function setQueueVoteState(roomId: string, queueItemId: string, voters: string[]): void {
  const unique = [...new Set(voters)];
  if (unique.length === 0) {
    queueVotes.delete(queueItemId);
    queueVoteRooms.delete(queueItemId);
    return;
  }
  queueVotes.set(queueItemId, new Set(unique));
  queueVoteRooms.set(queueItemId, roomId);
}

/** Publish this replica's vote set so peers stay consistent. */
export function broadcastQueueVotes(roomId: string, queueItemId: string): void {
  if (isRoomBusStarted()) void publishRoomEvent({ kind: 'votes', roomId, queueItemId, voters: getQueueItemVoters(queueItemId) });
}

export function toggleQueueVote(queueItemId: string, userId: string, roomId?: string): { votes: number; voted: boolean } {
  const voters = queueVotes.get(queueItemId) ?? new Set<string>();
  let voted = false;
  if (voters.has(userId)) {
    voters.delete(userId);
    voted = false;
  } else {
    voters.add(userId);
    voted = true;
  }
  if (roomId) queueVoteRooms.set(queueItemId, roomId);
  if (voters.size === 0) {
    queueVotes.delete(queueItemId);
    queueVoteRooms.delete(queueItemId);
  } else {
    queueVotes.set(queueItemId, voters);
  }
  return { votes: voters.size, voted };
}

/**
 * Drop every vote row for a room's queue items. Called on room close, prune,
 * host-departure deletion and kick; also accepts explicit item ids in case the
 * room association was never recorded (e.g. legacy votes from before boot).
 */
export function clearRoomVotes(roomId: string, queueItemIds: Iterable<string> = []): void {
  const removed = new Set<string>();
  for (const itemId of queueItemIds) {
    queueVotes.delete(itemId);
    queueVoteRooms.delete(itemId);
    removed.add(itemId);
  }
  for (const [itemId, owner] of queueVoteRooms) {
    if (owner !== roomId) continue;
    queueVotes.delete(itemId);
    queueVoteRooms.delete(itemId);
    removed.add(itemId);
  }
  if (isRoomBusStarted()) {
    for (const itemId of removed) {
      void publishRoomEvent({ kind: 'votes', roomId, queueItemId: itemId, voters: [] });
    }
  }
}

/**
 * Fixed-window budget for raw sockets (REST routes use the Fastify limiter).
 * `take()` is false once `max` actions happened inside `windowMs`; the caller
 * just drops that message. Exported so the math is unit-testable.
 */
export function createRateBudget(windowMs: number, max: number, now = Date.now()) {
  let windowStart = now;
  let count = 0;
  return {
    take(at: number = Date.now()): boolean {
      if (at - windowStart > windowMs) {
        windowStart = at;
        count = 0;
      }
      count += 1;
      return count <= max;
    },
  };
}

type QueueItemFinder = (args: { where: { id: string; roomId: string } }) => Promise<{ id: string } | null>;

/**
 * A `queueItemId` arrives from the wire, so it must be checked against the
 * socket's own room before it can change that room's vote state. The finder is
 * injectable to keep the check testable without a database.
 */
export async function queueItemBelongsToRoom(
  queueItemId: string,
  roomId: string,
  find: QueueItemFinder = (args) => prisma.roomQueueItem.findFirst(args) as Promise<{ id: string } | null>,
): Promise<boolean> {
  const item = await find({ where: { id: queueItemId, roomId } });
  return item !== null;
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

/** Close all live WebSocket clients currently attached to a room (e.g. room deleted). */
export function closeSocketsForRoom(roomId: string, code = 4404, reason = 'room closed') {
  const channel = channels.get(roomId);
  if (!channel) return;
  for (const socket of Array.from(channel.sockets)) {
    try { socket.close(code, reason); } catch { /* already closing */ }
  }
  channels.delete(roomId);
}

/**
 * Party Mode priority: most votes first, ties keep insertion order. The
 * snapshot and `advanceRoomQueue` share it, because they used to disagree —
 * the queue was sorted by votes for "next" but by position for the snapshot,
 * so the track drawn as playing was not the one the host's skip started.
 */
export function compareQueuePriority(a: { id: string; position: number; startedAt?: Date | null }, b: { id: string; position: number; startedAt?: Date | null }): number {
  if (Boolean(a.startedAt) !== Boolean(b.startedAt)) return a.startedAt ? -1 : 1;
  const diff = getQueueItemVotes(b.id) - getQueueItemVotes(a.id);
  return diff !== 0 ? diff : a.position - b.position;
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
  const orderedQueue = room.queue.slice().sort(compareQueuePriority);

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
        voterIds: getQueueItemVoters(q.id),
        track: {
          id: q.track.id, title: q.track.title, artistName: q.track.artistName,
          coverUrl: q.track.coverUrl, streamUrl: q.track.streamUrl, duration: q.track.duration,
        },
      })),
    },
  });
  for (const ws of channel.sockets) {
    void sendAuthorized(ws, payload);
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
    void sendAuthorized(ws, payload);
  }
}

function emitRoomSeek(roomId: string, position: number, at: number, senderSocket?: import('ws').WebSocket) {
  const channel = channels.get(roomId);
  if (!channel || channel.sockets.size === 0) return;
  const payload = JSON.stringify({ type: 'sync_seek', position, at });
  for (const ws of channel.sockets) {
    if (ws === senderSocket) continue;
    void sendAuthorized(ws, payload);
  }
}

/** Push host seek position to all room listeners, including other replicas. */
export function broadcastRoomSeek(roomId: string, position: number, senderSocket?: import('ws').WebSocket) {
  const at = Date.now();
  if (isRoomBusStarted()) void publishRoomEvent({ kind: 'seek', roomId, position, at });
  emitRoomSeek(roomId, position, at, senderSocket);
}

/** Push one chat message to the room channel without resending the whole queue. */
export async function broadcastRoomMessage(roomId: string, message: RoomMessagePayload, publish = true) {
  if (publish) void publishRoomEvent({ kind: 'message', roomId, message });
  const channel = channels.get(roomId);
  if (!channel || channel.sockets.size === 0) return;
  const payload = JSON.stringify({ type: 'message', message });
  for (const ws of channel.sockets) {
    void sendAuthorized(ws, payload);
  }
}

export type RoomAdvanceResult = 'advanced' | 'queueEmpty' | 'roomMissing' | 'forbidden';

/** Upper bound on unplayed tracks per room; keeps a room's queue bounded. */
export const ROOM_QUEUE_MAX_UNPLAYED = 100;

export type RoomQueueAppendResult =
  | { ok: true; item: Awaited<ReturnType<typeof prisma.roomQueueItem.create>> }
  | { ok: false; reason: 'queueFull' };

function roomLockKey(roomId: string): number {
  return [...`room:${roomId}`].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) | 0, 0);
}

/** Serialize room-wide queue mutations without needing a new uniqueness constraint. */
export async function appendRoomQueueItem(roomId: string, trackId: string, userId: string): Promise<RoomQueueAppendResult> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${roomLockKey(roomId)})`;
    const count = await tx.roomQueueItem.count({ where: { roomId, played: false } });
    if (count >= ROOM_QUEUE_MAX_UNPLAYED) return { ok: false as const, reason: 'queueFull' as const };
    const last = await tx.roomQueueItem.aggregate({ where: { roomId, played: false }, _max: { position: true } });
    const position = (last._max.position ?? -1) + 1;
    const item = await tx.roomQueueItem.create({
      data: { roomId, trackId, addedById: userId, position, startedAt: position === 0 ? new Date() : null },
    });
    return { ok: true as const, item };
  });
}

/** Advance exactly one queue item while rechecking the host/adder guard under lock. */
export async function advanceRoomQueue(roomId: string, userId: string): Promise<RoomAdvanceResult> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${roomLockKey(roomId)})`;
    const candidates = await tx.roomQueueItem.findMany({
      where: { roomId, played: false },
      orderBy: { position: 'asc' },
    });
    if (candidates.length === 0) return 'queueEmpty' as const;
    // The snapshot and `next` share compareQueuePriority: the head drawn as
    // playing is always the item the host's next/skip marks played.
    const front = candidates.slice().sort(compareQueuePriority)[0]!;
    const room = await tx.room.findUnique({ where: { id: roomId }, select: { hostId: true } });
    if (!room) return 'roomMissing' as const;
    if (room.hostId !== userId && front.addedById !== userId) return 'forbidden' as const;
    await tx.roomQueueItem.update({ where: { id: front.id }, data: { played: true } });
    queueVotes.delete(front.id);
    queueVoteRooms.delete(front.id);
    if (isRoomBusStarted()) void publishRoomEvent({ kind: 'votes', roomId, queueItemId: front.id, voters: [] });
    const remaining = candidates.filter((item) => item.id !== front.id).sort(compareQueuePriority);
    const next = remaining[0];
    if (next) await tx.roomQueueItem.update({ where: { id: next.id }, data: { startedAt: new Date() } });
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
    onVotes: (roomId, queueItemId, voters) => {
      setQueueVoteState(roomId, queueItemId, voters);
      void broadcastRoom(roomId, false);
    },
    onSeek: (roomId, position, at) => {
      emitRoomSeek(roomId, position, at);
    },
  });
  // 64 KiB is far above any room message (chat line, queue item, seek) and far
  // below what a socket could otherwise buffer: without a cap one client could
  // send a giant frame and pin memory for the whole server.
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  app.get('/api/v1/rooms/ws', { websocket: true }, (socket: import('ws').WebSocket) => {
    let user: AuthedUser | null = null;
    let authHeaders: { authorization: string } | null = null;
    let roomId: string | null = null;
    // Per-socket budgets; the REST routes have a Fastify limiter, raw sockets
    // need their own so one client cannot flood the room. vote / react /
    // sync_seek share a single "signal" budget — they are all cheap broadcasts.
    const addBudget = createRateBudget(10_000, 20);
    const nextBudget = createRateBudget(10_000, 10);
    const chatBudget = createRateBudget(10_000, 10);
    const signalBudget = createRateBudget(10_000, 20);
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
        authHeaders = { authorization: `Bearer ${rawToken}` };
        socketUsers.set(socket, user.id);
        socketChecks.set(socket, async () => {
          if (!authHeaders || !user || !roomId) return false;
          const principal = await userFromRequest({ headers: authHeaders });
          const member = principal ? await prisma.roomMember.findUnique({ where: { userId: principal.id } }) : null;
          if (!principal || !member || member.roomId !== roomId) { detach(socket, roomId); socket.close(4403, 'subscription revoked'); return false; }
          return true;
        });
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
        if (!roomId || !authHeaders) return;
        const principal = await userFromRequest({ headers: authHeaders });
        if (!principal || principal.id !== user.id) { socket.close(4401, 'session revoked'); return; }
        user = principal;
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
          if (!addBudget.take()) return;
          const track = await prisma.track.findFirst({ where: { id: msg.trackId, hiddenFromPublic: false } });
          if (!track) return;
          // Rest and WebSocket share the same transaction/advisory lock.
          const appended = await appendRoomQueueItem(roomId, track.id, user.id);
          if (!appended.ok) {
            try {
              socket.send(JSON.stringify({
                type: 'error',
                code: 'queueFull',
                error: `صف اتاق پر است؛ حداکثر ${ROOM_QUEUE_MAX_UNPLAYED} ترک در صف.`,
              }));
            } catch { /* connection closing */ }
            return;
          }
          await broadcastRoom(roomId);
        } else if (msg.type === 'next' || msg.type === 'skip') {
          if (!nextBudget.take()) return;
          if (await advanceRoomQueue(roomId, user.id) !== 'advanced') return;
          await broadcastRoom(roomId);
        } else if (msg.type === 'chat' && typeof msg.body === 'string') {
          if (isMemberMuted(roomId, user.id)) return;
          const text = msg.body.trim();
          if (!text || text.length > 500) return;
          if (!chatBudget.take()) return;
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
          if (!signalBudget.take()) return;
          const queueItemId = (msg as { queueItemId: string }).queueItemId;
          // A client cannot vote on an item from a room it is not in.
          if (!(await queueItemBelongsToRoom(queueItemId, roomId))) return;
          toggleQueueVote(queueItemId, user.id, roomId);
          broadcastQueueVotes(roomId, queueItemId);
          await broadcastRoom(roomId);
        } else if (msg.type === 'react' && typeof (msg as { emoji?: unknown }).emoji === 'string') {
          if (isMemberMuted(roomId, user.id)) return;
          if (!signalBudget.take()) return;
          const emoji = (msg as { emoji: string }).emoji.trim();
          if (!ALLOWED_REACTIONS.has(emoji)) return;
          broadcastRoomReaction(roomId, {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            emoji,
            userName: user.displayName,
          });
        } else if (msg.type === 'sync_seek' && typeof (msg as { position?: unknown }).position === 'number') {
          if (!signalBudget.take()) return;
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
      socketChecks.delete(socket);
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
