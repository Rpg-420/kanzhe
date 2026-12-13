/**
 * Listen-together rooms: list, join by code, create, leave, react and poll the
 * vote-ordered party queue.
 */
import { useCallback, useEffect, useState } from 'react';
import { apiUrl } from '../../config';
import { MOBILE_STRINGS } from '../../strings';
import type { RoomSummary } from '../../types';
import type { PartyQueueEntry } from '../../RoomPanel';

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
  setActiveRoomId: (id: string | null) => void;
  partyQueue: PartyQueueEntry[];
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
  const [partyQueue, setPartyQueue] = useState<PartyQueueEntry[]>([]);

  const loadRooms = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/v1/rooms'), { headers: authHeaders() });
      if (!res.ok) return;
      const data = (await res.json().catch(() => ({}))) as { rooms?: RoomSummary[] };
      setRooms(Array.isArray(data.rooms) ? data.rooms : []);
    } catch { /* offline — the list is a nicety, playback still works */ }
  }, [authHeaders]);

  const loadPartyQueue = useCallback(async (roomId: string) => {
    if (!roomId) return;
    try {
      // There is no per-room queue route: /rooms/state is the one REST snapshot
      // (room + members + messages + the vote-ordered queue) the API exposes.
      const res = await fetch(apiUrl('/api/v1/rooms/state'), { headers: authHeaders() });
      if (res.ok) {
        const data = (await res.json()) as {
          room?: {
            queue?: Array<{ id: string; votes?: number; track?: { title?: string; artistName?: string } }>;
          };
        };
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
    try {
      // The vote endpoint keys off the queue item id, not the room id.
      const res = await fetch(apiUrl(`/api/v1/rooms/queue/${encodeURIComponent(itemId)}/vote`), {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.ok) void loadPartyQueue(activeRoomId);
    } catch { /* ignore */ }
  }, [activeRoomId, authHeaders, loadPartyQueue]);

  const joinRoom = useCallback(async () => {
    const code = roomCode.trim().toUpperCase();
    if (!code) return;
    try {
      const res = await fetch(apiUrl('/api/v1/rooms/join'), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      if (!res.ok) { announce(MOBILE_STRINGS.roomJoinFailed); return; }
      const joined = (await res.json()) as { room?: { id?: string } };
      if (joined.room?.id) {
        setActiveRoomId(joined.room.id);
        void loadPartyQueue(joined.room.id);
      }
      announce(MOBILE_STRINGS.roomJoined);
      setRoomCode('');
      void loadRooms();
    } catch {
      announce(MOBILE_STRINGS.roomJoinFailed);
    }
  }, [authHeaders, loadPartyQueue, loadRooms, roomCode, announce]);

  const createRoom = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(apiUrl('/api/v1/rooms'), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ title: `${displayName ?? 'Kanzhe'} Room` }),
      });
      if (!res.ok) { announce('ساخت اتاق ناموفق بود'); return; }
      const d = (await res.json()) as { room?: { id?: string; code?: string } };
      if (d.room?.id) {
        setActiveRoomId(d.room.id);
        void loadPartyQueue(d.room.id);
      }
      announce(d.room?.code ? `اتاق ساخته شد (کد: ${d.room.code})` : 'اتاق ساخته شد');
      void loadRooms();
    } catch {
      announce('خطا در اتصال به سرور');
    }
  }, [authHeaders, displayName, loadPartyQueue, loadRooms, token, announce]);

  const leaveRoom = useCallback(async () => {
    if (!token) return;
    await fetch(apiUrl('/api/v1/rooms/leave'), {
      method: 'POST',
      headers: authHeaders(),
    }).catch(() => undefined);
    setActiveRoomId(null);
    setPartyQueue([]);
    announce('از اتاق خارج شدی');
    void loadRooms();
  }, [authHeaders, loadRooms, token, announce]);

  const reactRoom = useCallback(async (emoji: string) => {
    if (!token || !activeRoomId) return;
    await fetch(apiUrl('/api/v1/rooms/messages'), {
      method: 'POST',
      headers: { ...authHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ body: emoji }),
    }).catch(() => undefined);
  }, [activeRoomId, authHeaders, token]);

  const toggleRooms = useCallback((next: boolean) => {
    setShowRooms(next);
    if (next) void loadRooms();
  }, [loadRooms]);

  useEffect(() => {
    if (!activeRoomId || !token) return;
    const timer = setInterval(() => { void loadPartyQueue(activeRoomId); }, 10_000);
    return () => clearInterval(timer);
  }, [activeRoomId, loadPartyQueue, token]);

  return {
    rooms, setRooms, showRooms, setShowRooms, roomCode, setRoomCode,
    activeRoomId, setActiveRoomId, partyQueue,
    loadRooms, loadPartyQueue, votePartyItem, joinRoom, createRoom,
    leaveRoom, reactRoom, toggleRooms,
  };
}
