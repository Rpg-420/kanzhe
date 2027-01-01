/**
 * Listen-together rooms: list, join by code, create, leave, react and poll the
 * vote-ordered party queue.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl, getApiBase } from '../../config';
import { MOBILE_STRINGS } from '../../strings';
import type { RoomSummary } from '../../types';
import type { PartyQueueEntry } from '../../RoomPanel';
import { authFrame, parseRoomFrame, planReconnect, roomsWsUrl } from './rooms-ws';

export interface RoomsOptions {
  token: string | null;
  displayName: string | null;
  authHeaders: () => Record<string, string>;
  announce: (message: string) => void;
}

export interface Rooms {
  rooms: RoomSummary[];
  setRooms: (rooms: RoomSummary[]) => void;
  showRooms: boolean;
  setShowRooms: (next: boolean) => void;
  roomCode: string;
  setRoomCode: (code: string) => void;
  activeRoomId: string | null;
  activeRoomCode: string | null;
  setActiveRoomId: (id: string | null) => void;
  partyQueue: PartyQueueEntry[];
  /** Live member count from the room WebSocket snapshot (null before the first push). */
  liveMembers: number | null;
  liveOnline: number | null;
  loadRooms: () => Promise<void>;
  loadPartyQueue: (roomId: string) => Promise<void>;
  votePartyItem: (itemId: string) => Promise<void>;
  joinRoom: () => Promise<void>;
  createRoom: () => Promise<void>;
  leaveRoom: () => Promise<void>;
  reactRoom: (emoji: string) => Promise<void>;
  toggleRooms: (next: boolean) => void;
}

export function useRooms({ token, displayName, authHeaders, announce }: RoomsOptions): Rooms {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [showRooms, setShowRooms] = useState(false);
  const [roomCode, setRoomCode] = useState('');
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(null);
  const [partyQueue, setPartyQueue] = useState<PartyQueueEntry[]>([]);
  const [liveMembers, setLiveMembers] = useState<number | null>(null);
  const [liveOnline, setLiveOnline] = useState<number | null>(null);
  // Responses and timers from a previous login or server must not write into
  // the new session's rooms/queue or report the new account as logged out.
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const roomsRequest = useRef(0);
  const queueRequest = useRef(0);

  const loadRooms = useCallback(async () => {
    const startedToken = tokenRef.current;
    const request = ++roomsRequest.current;
    try {
      const res = await fetch(apiUrl('/api/v1/rooms'), { headers: authHeaders() });
      if (tokenRef.current !== startedToken || request !== roomsRequest.current) return;
      if (!res.ok) return;
      const data = (await res.json().catch(() => ({}))) as { rooms?: RoomSummary[] };
      if (tokenRef.current !== startedToken || request !== roomsRequest.current) return;
      setRooms(Array.isArray(data.rooms) ? data.rooms : []);
    } catch { /* offline — the list is a nicety, playback still works */ }
  }, [authHeaders]);

  const loadPartyQueue = useCallback(async (roomId: string) => {
    if (!roomId) return;
    const startedToken = tokenRef.current;
    const request = ++queueRequest.current;
    try {
      // There is no per-room queue route: /rooms/state is the one REST snapshot
      // (room + members + messages + the vote-ordered queue) the API exposes.
      const res = await fetch(apiUrl('/api/v1/rooms/state'), { headers: authHeaders() });
      if (res.ok) {
        const data = (await res.json()) as {
          room?: {
            code?: string;
            queue?: Array<{ id: string; votes?: number; track?: { title?: string; artistName?: string } }>;
          };
        };
        if (tokenRef.current !== startedToken || request !== queueRequest.current) return;
        setActiveRoomCode(data.room?.code ?? null);
        setPartyQueue(
          (data.room?.queue ?? []).map((item) => ({
            id: item.id,
            trackTitle: item.track?.title ?? '',
            artistName: item.track?.artistName ?? '',
            votes: item.votes ?? 0,
          })),
        );
      }
    } catch { /* ignore */ }
  }, [authHeaders]);

  const votePartyItem = useCallback(async (itemId: string) => {
    if (!activeRoomId) return;
    const startedToken = tokenRef.current;
    try {
      // The vote endpoint keys off the queue item id, not the room id.
      const res = await fetch(apiUrl(`/api/v1/rooms/queue/${encodeURIComponent(itemId)}/vote`), {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.ok && tokenRef.current === startedToken) void loadPartyQueue(activeRoomId);
    } catch { /* ignore */ }
  }, [activeRoomId, authHeaders, loadPartyQueue]);

  const joinRoom = useCallback(async () => {
    const code = roomCode.trim().toUpperCase();
    if (!code) return;
    const startedToken = tokenRef.current;
    try {
      const res = await fetch(apiUrl('/api/v1/rooms/join'), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      if (tokenRef.current !== startedToken) return;
      if (!res.ok) { announce(MOBILE_STRINGS.roomJoinFailed); return; }
      const joined = (await res.json()) as { room?: { id?: string; code?: string } };
      if (tokenRef.current !== startedToken) return;
      if (joined.room?.id) {
        setActiveRoomId(joined.room.id);
        if (joined.room.code) setActiveRoomCode(joined.room.code);
        void loadPartyQueue(joined.room.id);
      }
      announce(MOBILE_STRINGS.roomJoined);
      setRoomCode('');
      void loadRooms();
    } catch {
      if (tokenRef.current === startedToken) announce(MOBILE_STRINGS.roomJoinFailed);
    }
  }, [authHeaders, loadPartyQueue, loadRooms, roomCode, announce]);

  const createRoom = useCallback(async () => {
    if (!token) return;
    const startedToken = tokenRef.current;
    try {
      const res = await fetch(apiUrl('/api/v1/rooms'), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ title: `${displayName ?? 'Kanzhe'} Room` }),
      });
      if (tokenRef.current !== startedToken) return;
      if (!res.ok) { announce('ساخت اتاق ناموفق بود'); return; }
      const d = (await res.json()) as { room?: { id?: string; code?: string } };
      if (tokenRef.current !== startedToken) return;
      if (d.room?.id) {
        setActiveRoomId(d.room.id);
        setActiveRoomCode(d.room.code ?? null);
        void loadPartyQueue(d.room.id);
      }
      announce(d.room?.code ? `اتاق ساخته شد (کد: ${d.room.code})` : 'اتاق ساخته شد');
      void loadRooms();
    } catch {
      if (tokenRef.current === startedToken) announce('خطا در اتصال به سرور');
    }
  }, [authHeaders, displayName, loadPartyQueue, loadRooms, token, announce]);

  const leaveRoom = useCallback(async () => {
    if (!token) return;
    const startedToken = tokenRef.current;
    await fetch(apiUrl('/api/v1/rooms/leave'), {
      method: 'POST',
      headers: authHeaders(),
    }).catch(() => undefined);
    if (tokenRef.current !== startedToken) return;
    setActiveRoomId(null);
    setActiveRoomCode(null);
    setPartyQueue([]);
    setLiveMembers(null);
    setLiveOnline(null);
    announce('از اتاق خارج شدی');
    void loadRooms();
  }, [authHeaders, loadRooms, token, announce]);

  const reactRoom = useCallback(async (emoji: string) => {
    if (!token || !activeRoomId) return;
    const startedToken = tokenRef.current;
    await fetch(apiUrl('/api/v1/rooms/messages'), {
      method: 'POST',
      headers: { ...authHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ body: emoji }),
    }).catch(() => undefined);
    if (tokenRef.current !== startedToken) return;
  }, [activeRoomId, authHeaders, token]);

  const toggleRooms = useCallback((next: boolean) => {
    setShowRooms(next);
    if (next) void loadRooms();
  }, [loadRooms]);

  // Live room updates over the API's WebSocket hub. The 10s REST poll stays as
  // a fallback for networks that block upgrades; while the socket is open the
  // snapshot pushes already cover changes, so the poll is skipped.
  const wsOpenRef = useRef(false);
  useEffect(() => {
    if (!activeRoomId || !token) { wsOpenRef.current = false; return; }
    const wsUrl = roomsWsUrl(getApiBase());
    if (!wsUrl) return;
    let closed = false;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let backoff = 1000;
    const connect = () => {
      if (closed) return;
      let next: WebSocket;
      try {
        next = new WebSocket(wsUrl);
      } catch {
        return; // malformed URL; REST polling remains
      }
      socket = next;
      next.onopen = () => {
        backoff = 1000;
        wsOpenRef.current = true;
        try { next.send(authFrame(token)); } catch { /* closes below */ }
      };
      next.onmessage = (event) => {
        const frame = parseRoomFrame((event as { data?: unknown }).data);
        if (frame.kind !== 'snapshot') return;
        wsOpenRef.current = true;
        setActiveRoomCode(frame.room.code ?? null);
        setPartyQueue(frame.queue);
        setLiveMembers(frame.memberCount);
        setLiveOnline(frame.onlineCount);
      };
      next.onerror = () => { try { next.close(); } catch { /* already closed */ } };
      next.onclose = (event) => {
        if (socket === next) { socket = null; wsOpenRef.current = false; }
        if (closed) return;
        const code = (event as { code?: number }).code ?? 1006;
        const plan = planReconnect(code, backoff);
        if (plan.delay == null) return; // 4401: session rejected; stop trying
        backoff = plan.backoff;
        retry = setTimeout(() => {
          if (code === 4404) void loadPartyQueue(activeRoomId);
          connect();
        }, plan.delay);
      };
    };
    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      wsOpenRef.current = false;
      try { socket?.close(); } catch { /* already closed */ }
    };
  }, [activeRoomId, loadPartyQueue, token]);

  useEffect(() => {
    if (!activeRoomId || !token) return;
    const timer = setInterval(() => {
      if (wsOpenRef.current) return;
      void loadPartyQueue(activeRoomId);
    }, 10_000);
    return () => clearInterval(timer);
  }, [activeRoomId, loadPartyQueue, token]);

  return {
    rooms, setRooms, showRooms, setShowRooms, roomCode, setRoomCode,
    activeRoomId, activeRoomCode, setActiveRoomId, partyQueue, liveMembers, liveOnline,
    loadRooms, loadPartyQueue, votePartyItem, joinRoom, createRoom,
    leaveRoom, reactRoom, toggleRooms,
  };
}
