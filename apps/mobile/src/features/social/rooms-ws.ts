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
}

export type RoomFrame =
  | { kind: 'snapshot'; room: RoomSnapshot; queue: RoomQueueRow[]; memberCount: number; onlineCount: number }
  | { kind: 'message'; id: string; body: string; displayName: string }
  | { kind: 'reaction'; id: string; emoji: string; userName: string }
  | { kind: 'seek'; position: number }
  | { kind: 'other' };

/** Derive the ws(s) endpoint from the API base (http→ws, https→wss). */
export function roomsWsUrl(apiBase: string): string | null {
  const base = (apiBase ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return null;
  return `${base.replace(/^http/i, 'ws')}/api/v1/rooms/ws`;
}

/** Turn a snapshot's queue into the vote-ordered rows RoomPanel shows. */
export function queueRowsFromSnapshot(room: RoomSnapshot | null | undefined): RoomQueueRow[] {
  const list = Array.isArray(room?.queue) ? room!.queue! : [];
  return list
    .filter((item): item is RoomSnapshotQueueItem & { id: string } => typeof item?.id === 'string' && item.id.length > 0)
    .map((item) => ({
      id: item.id,
      trackTitle: item.track?.title ?? '',
      artistName: item.track?.artistName ?? '',
      votes: typeof item.votes === 'number' && Number.isFinite(item.votes) ? item.votes : 0,
    }));
}

/** Parse one raw frame from the hub. Unknown or malformed frames are ignored. */
export function parseRoomFrame(raw: unknown): RoomFrame {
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
      queue: queueRowsFromSnapshot(room),
      memberCount: members.length,
      onlineCount: members.filter((member) => member?.online === true).length,
    };
  }
  if (type === 'message' && data.message && typeof data.message === 'object') {
    const m = data.message as { id?: unknown; body?: unknown; user?: { displayName?: unknown } };
    if (typeof m.id !== 'string' || typeof m.body !== 'string') return { kind: 'other' };
    return {
      kind: 'message',
      id: m.id,
      body: m.body,
      displayName: typeof m.user?.displayName === 'string' ? m.user.displayName : '',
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
