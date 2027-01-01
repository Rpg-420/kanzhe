/**
 * Listen-together rooms over WebSocket: the small, testable half.
 *
 * The API hub lives at /api/v1/rooms/ws and expects the session token as the
 * first message (never in the URL, where proxies log it). It then pushes a
 * `{ type: 'room', room }` snapshot on every add/next/leave/vote. This module
 * turns those frames into the queue rows the mobile RoomPanel renders and
 * keeps the reconnect decision out of React so it can be unit tested.
 */

export interface RoomSnapshotQueueItem {
  id?: string;
  votes?: number;
  voterIds?: string[];
  addedById?: string;
  voted?: boolean;
  track?: { title?: string; artistName?: string };
}

export interface RoomSnapshot {
  code?: string;
  hostId?: string;
  members?: Array<{ online?: boolean }>;
  queue?: RoomSnapshotQueueItem[];
}

export interface RoomQueueRow {
  id: string;
  trackTitle: string;
  artistName: string;
  votes: number;
  addedById?: string;
  voted?: boolean;
}

/** One chat message as RoomPanel renders it. */
export interface RoomChatMessage {
  id: string;
  body: string;
  userId: string;
  displayName: string;
  createdAt?: string;
}

/** One ephemeral live emoji reaction pushed by the room hub. */
export interface RoomLiveReaction {
  id: string;
  emoji: string;
  userName: string;
}

/** Most recent chat messages kept in memory; matches the REST state cap. */
export const ROOM_CHAT_LIMIT = 60;
/** Live reactions visible at once before the oldest falls off. */
export const ROOM_REACTION_LIMIT = 8;

export type RoomFrame =
  | { kind: 'snapshot'; room: RoomSnapshot; queue: RoomQueueRow[]; memberCount: number; onlineCount: number }
  | { kind: 'message'; id: string; body: string; displayName: string; userId: string; createdAt?: string }
  | { kind: 'reaction'; id: string; emoji: string; userName: string }
  | { kind: 'seek'; position: number }
  | { kind: 'error'; code: string }
  | { kind: 'other' };

/** Derive the ws(s) endpoint from the API base (http→ws, https→wss). */
export function roomsWsUrl(apiBase: string): string | null {
  const base = (apiBase ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return null;
  return `${base.replace(/^http/i, 'ws')}/api/v1/rooms/ws`;
}

/**
 * Turn a room's queue (WS snapshot or REST /rooms/state) into the vote-ordered
 * rows RoomPanel shows. Both transports order vote-first; rows carry the adder
 * and, when the viewer id is known, whether they already voted.
 */
export function queueRowsFromSnapshot(
  room: Pick<RoomSnapshot, 'queue'> | null | undefined,
  userId?: string | null,
): RoomQueueRow[] {
  const list = Array.isArray(room?.queue) ? room!.queue! : [];
  return list
    .filter((item): item is RoomSnapshotQueueItem & { id: string } => typeof item?.id === 'string' && item.id.length > 0)
    .map((item) => {
      const row: RoomQueueRow = {
        id: item.id,
        trackTitle: item.track?.title ?? '',
        artistName: item.track?.artistName ?? '',
        votes: typeof item.votes === 'number' && Number.isFinite(item.votes) ? item.votes : 0,
      };
      if (typeof item.addedById === 'string' && item.addedById) row.addedById = item.addedById;
      if (typeof item.voted === 'boolean') row.voted = item.voted;
      else if (userId && Array.isArray(item.voterIds)) row.voted = item.voterIds.includes(userId);
      return row;
    });
}

/** Parse one raw frame from the hub. Unknown or malformed frames are ignored. */
export function parseRoomFrame(raw: unknown, userId?: string | null): RoomFrame {
  if (typeof raw !== 'string') return { kind: 'other' };
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { kind: 'other' };
    data = parsed as Record<string, unknown>;
  } catch {
    return { kind: 'other' };
  }
  const type = typeof data.type === 'string' ? data.type : '';
  if (type === 'room' && data.room && typeof data.room === 'object') {
    const room = data.room as RoomSnapshot;
    const members = Array.isArray(room.members) ? room.members : [];
    return {
      kind: 'snapshot',
      room,
      queue: queueRowsFromSnapshot(room, userId),
      memberCount: members.length,
      onlineCount: members.filter((member) => member?.online === true).length,
    };
  }
  if (type === 'message' && data.message && typeof data.message === 'object') {
    const m = data.message as { id?: unknown; body?: unknown; createdAt?: unknown; user?: { id?: unknown; displayName?: unknown } };
    if (typeof m.id !== 'string' || typeof m.body !== 'string') return { kind: 'other' };
    return {
      kind: 'message',
      id: m.id,
      body: m.body,
      displayName: typeof m.user?.displayName === 'string' ? m.user.displayName : '',
      userId: typeof m.user?.id === 'string' ? m.user.id : '',
      ...(typeof m.createdAt === 'string' ? { createdAt: m.createdAt } : {}),
    };
  }
  if (type === 'reaction' && data.reaction && typeof data.reaction === 'object') {
    const r = data.reaction as { id?: unknown; emoji?: unknown; userName?: unknown };
    if (typeof r.id !== 'string' || typeof r.emoji !== 'string') return { kind: 'other' };
    return { kind: 'reaction', id: r.id, emoji: r.emoji, userName: typeof r.userName === 'string' ? r.userName : '' };
  }
  if (type === 'sync_seek' && typeof data.position === 'number' && Number.isFinite(data.position)) {
    return { kind: 'seek', position: data.position };
  }
  if (type === 'error' && typeof data.code === 'string') {
    return { kind: 'error', code: data.code };
  }
  return { kind: 'other' };
}

export interface RoomReconnectPlan {
  /** Milliseconds to wait before the next attempt, or null to stop. */
  delay: number | null;
  /** Backoff to use on the attempt after that. */
  backoff: number;
  /** True when the server rejected the session (close code 4401). */
  unauthorized: boolean;
}

/**
 * Decide what to do after a socket closes. 4401 is a dead session: stop.
 * 4404 means the server dropped us from the room; make a full refresh cheap by
 * retrying soon rather than after a long backoff. Everything else backs off up
 * to 15s so a tunnel or an offline phone does not spin.
 */
export function planReconnect(code: number, backoff: number): RoomReconnectPlan {
  if (code === 4401) return { delay: null, backoff, unauthorized: true };
  if (code === 4404) return { delay: 3000, backoff: 1000, unauthorized: false };
  const wait = Math.max(1000, Math.min(backoff, 15000));
  return { delay: wait, backoff: Math.min(wait * 2, 15000), unauthorized: false };
}

/** First frame after a socket opens: authenticate without putting the token in the URL. */
export function authFrame(token: string): string {
  return JSON.stringify({ type: 'auth', token });
}

// Outgoing room mutations over the authenticated socket. The hub answers each
// with a fresh snapshot (and an error frame for queueFull), so no client-side
// state is invented here.
export function chatFrame(body: string): string {
  return JSON.stringify({ type: 'chat', body });
}

export function reactFrame(emoji: string): string {
  return JSON.stringify({ type: 'react', emoji });
}

export function voteFrame(queueItemId: string): string {
  return JSON.stringify({ type: 'vote', queueItemId });
}

export function addFrame(trackId: string): string {
  return JSON.stringify({ type: 'add', trackId });
}

export function nextFrame(): string {
  return JSON.stringify({ type: 'next' });
}

export interface RoomStatePayload {
  inRoom?: boolean;
  room?: RoomSnapshot & {
    title?: string;
    host?: string;
    messages?: Array<{
      id?: unknown;
      body?: unknown;
      createdAt?: unknown;
      user?: { id?: unknown; displayName?: unknown };
    }>;
  };
}

/** Chat history from GET /rooms/state, oldest-first and capped. */
export function messagesFromState(state: RoomStatePayload | null | undefined, cap = ROOM_CHAT_LIMIT): RoomChatMessage[] {
  const list = Array.isArray(state?.room?.messages) ? state!.room!.messages! : [];
  const out: RoomChatMessage[] = [];
  for (const m of list) {
    if (typeof m?.id !== 'string' || !m.id || typeof m?.body !== 'string') continue;
    out.push({
      id: m.id,
      body: m.body,
      userId: typeof m.user?.id === 'string' ? m.user.id : '',
      displayName: typeof m.user?.displayName === 'string' ? m.user.displayName : '',
      ...(typeof m.createdAt === 'string' ? { createdAt: m.createdAt } : {}),
    });
  }
  return out.slice(-Math.max(1, cap));
}

/** Append a chat message once (WS echo and REST fallback can both deliver it). */
export function appendRoomMessage(
  list: RoomChatMessage[],
  message: RoomChatMessage,
  cap = ROOM_CHAT_LIMIT,
): RoomChatMessage[] {
  if (list.some((m) => m.id === message.id)) return list;
  return [...list, message].slice(-Math.max(1, cap));
}

/** Append an ephemeral reaction once, keeping only the newest entries. */
export function appendLiveReaction(
  list: RoomLiveReaction[],
  reaction: RoomLiveReaction,
  cap = ROOM_REACTION_LIMIT,
): RoomLiveReaction[] {
  if (list.some((r) => r.id === reaction.id)) return list;
  return [...list, reaction].slice(-Math.max(1, cap));
}

/** Whether the viewer may advance the queue: host, or the adder of the front item. */
export function canAdvanceQueue(
  queue: RoomQueueRow[],
  hostId: string | null | undefined,
  userId: string | null | undefined,
): boolean {
  const front = queue[0];
  if (!front || !userId) return false;
  return hostId === userId || front.addedById === userId;
}
