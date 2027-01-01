/**
 * Listen-together rooms: list, join by code, create, leave, chat, live
 * reactions, vote-ordered party queue and a WebSocket connection with a REST
 * fallback when the upgrade is blocked.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl, getApiBase } from '../../config';
import { MOBILE_STRINGS } from '../../strings';
import type { RoomSummary } from '../../types';
import type { PartyQueueEntry } from '../../RoomPanel';
import {
  addFrame, appendLiveReaction, appendRoomMessage, authFrame, canAdvanceQueue, chatFrame,
  messagesFromState, nextFrame, parseRoomFrame, planReconnect, queueRowsFromSnapshot,
  reactFrame, roomsWsUrl, voteFrame,
  type RoomChatMessage, type RoomLiveReaction, type RoomStatePayload,
} from './rooms-ws';

/** How long a live emoji reaction stays on screen. */
const REACTION_TTL_MS = 3500;

export interface RoomsOptions {
  token: string | null;
  userId: string | null;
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
  /** Recent room chat (from /rooms/state, then pushed over the socket). */
  messages: RoomChatMessage[];
  /** Ephemeral live reactions; each removes itself after a few seconds. */
  liveReactions: RoomLiveReaction[];
  /** Host, or adder of the front item, may advance the queue. */
  canAdvance: boolean;
  loadRooms: () => Promise<void>;
  loadPartyQueue: (roomId: string) => Promise<void>;
  votePartyItem: (itemId: string) => Promise<void>;
  joinRoom: () => Promise<void>;
  createRoom: () => Promise<void>;
  leaveRoom: () => Promise<void>;
  reactRoom: (emoji: string) => Promise<void>;
  sendChat: (body: string) => Promise<boolean>;
  advanceQueue: () => Promise<void>;
  addTrackToRoom: (trackId: string) => Promise<void>;
  toggleRooms: (next: boolean) => void;
}

export function useRooms({ token, userId, displayName, authHeaders, announce }: RoomsOptions): Rooms {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [showRooms, setShowRooms] = useState(false);
  const [roomCode, setRoomCode] = useState('');
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(null);
  const [hostId, setHostId] = useState<string | null>(null);
  const [partyQueue, setPartyQueue] = useState<PartyQueueEntry[]>([]);
  const [liveMembers, setLiveMembers] = useState<number | null>(null);
  const [liveOnline, setLiveOnline] = useState<number | null>(null);
  const [messages, setMessages] = useState<RoomChatMessage[]>([]);
  const [liveReactions, setLiveReactions] = useState<RoomLiveReaction[]>([]);
  // Responses and timers from a previous login or server must not write into
  // the new session's rooms/queue or report the new account as logged out.
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const userIdRef = useRef<string | null>(userId);
  userIdRef.current = userId;
  const roomsRequest = useRef(0);
  const queueRequest = useRef(0);
  const wsOpenRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const reactionTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const clearReactions = useCallback(() => {
    for (const timer of reactionTimers.current.values()) clearTimeout(timer);
    reactionTimers.current.clear();
    setLiveReactions([]);
  }, []);

  const clearRoom = useCallback(() => {
    setActiveRoomId(null);
    setActiveRoomCode(null);
    setHostId(null);
    setPartyQueue([]);
    setMessages([]);
    setLiveMembers(null);
    setLiveOnline(null);
    clearReactions();
  }, [clearReactions]);

  useEffect(() => () => {
    for (const timer of reactionTimers.current.values()) clearTimeout(timer);
    reactionTimers.current.clear();
  }, []);

  /** Send a frame over the open room socket; false means "use REST instead". */
  const sendFrame = useCallback((frame: string): boolean => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== 1) return false;
    try {
      socket.send(frame);
      return true;
    } catch {
      return false;
    }
  }, []);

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
        const data = (await res.json()) as RoomStatePayload;
        if (tokenRef.current !== startedToken || request !== queueRequest.current) return;
        const room = data.room;
        if (!room) return;
        setActiveRoomCode(room.code ?? null);
        if (room.hostId) setHostId(room.hostId);
        setPartyQueue(queueRowsFromSnapshot(room, userIdRef.current) as PartyQueueEntry[]);
        setMessages(messagesFromState(data));
        const members = Array.isArray(room.members) ? room.members : [];
        if (members.length > 0) {
          setLiveMembers(members.length);
          setLiveOnline(members.filter((member) => member?.online === true).length);
        }
      }
    } catch { /* ignore */ }
  }, [authHeaders]);

  const votePartyItem = useCallback(async (itemId: string) => {
    if (!activeRoomId) return;
    if (sendFrame(voteFrame(itemId))) return;
    const startedToken = tokenRef.current;
    try {
      // The vote endpoint keys off the queue item id, not the room id.
      const res = await fetch(apiUrl(`/api/v1/rooms/queue/${encodeURIComponent(itemId)}/vote`), {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.ok && tokenRef.current === startedToken) void loadPartyQueue(activeRoomId);
    } catch { /* ignore */ }
  }, [activeRoomId, authHeaders, loadPartyQueue, sendFrame]);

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
        setActiveRoomCode(joined.room.code ?? null);
        setHostId(null);
        setMessages([]);
        clearReactions();
        void loadPartyQueue(joined.room.id);
      }
      announce(MOBILE_STRINGS.roomJoined);
      setRoomCode('');
      void loadRooms();
    } catch {
      if (tokenRef.current === startedToken) announce(MOBILE_STRINGS.roomJoinFailed);
    }
  }, [authHeaders, clearReactions, loadPartyQueue, loadRooms, roomCode, announce]);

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
        setHostId(null);
        setMessages([]);
        clearReactions();
        void loadPartyQueue(d.room.id);
      }
      announce(d.room?.code ? `اتاق ساخته شد (کد: ${d.room.code})` : 'اتاق ساخته شد');
      void loadRooms();
    } catch {
      if (tokenRef.current === startedToken) announce('خطا در اتصال به سرور');
    }
  }, [authHeaders, clearReactions, displayName, loadPartyQueue, loadRooms, token, announce]);

  const leaveRoom = useCallback(async () => {
    if (!token) return;
    const startedToken = tokenRef.current;
    await fetch(apiUrl('/api/v1/rooms/leave'), {
      method: 'POST',
      headers: authHeaders(),
    }).catch(() => undefined);
    if (tokenRef.current !== startedToken) return;
    clearRoom();
    announce('از اتاق خارج شدی');
    void loadRooms();
  }, [authHeaders, clearRoom, loadRooms, token, announce]);

  const sendChat = useCallback(async (body: string): Promise<boolean> => {
    const text = body.trim();
    if (!text || text.length > 500 || !activeRoomId || !token) return false;
    if (sendFrame(chatFrame(text))) return true;
    const startedToken = tokenRef.current;
    try {
      const res = await fetch(apiUrl('/api/v1/rooms/messages'), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ body: text }),
      });
      if (tokenRef.current !== startedToken) return true;
      if (!res.ok) { announce(MOBILE_STRINGS.roomActionFailed); return false; }
      const data = (await res.json().catch(() => ({}))) as {
        message?: { id?: string; body?: string; createdAt?: string; user?: { id?: string; displayName?: string } };
      };
      const m = data.message;
      if (m && typeof m.id === 'string' && typeof m.body === 'string') {
        setMessages((prev) => appendRoomMessage(prev, {
          id: m.id!,
          body: m.body!,
          userId: m.user?.id ?? '',
          displayName: m.user?.displayName ?? '',
          ...(m.createdAt ? { createdAt: m.createdAt } : {}),
        }));
      }
      return true;
    } catch {
      if (tokenRef.current === startedToken) announce(MOBILE_STRINGS.networkFailed);
      return false;
    }
  }, [activeRoomId, token, sendFrame, authHeaders, announce]);

  const reactRoom = useCallback(async (emoji: string) => {
    if (!token || !activeRoomId) return;
    if (sendFrame(reactFrame(emoji))) return;
    // Fallback when the upgrade is blocked: a short chat message still reaches
    // the room, where the chat list shows it.
    await sendChat(emoji);
  }, [activeRoomId, token, sendFrame, sendChat]);

  const advanceQueue = useCallback(async () => {
    if (!activeRoomId || !token) return;
    if (sendFrame(nextFrame())) return;
    const startedToken = tokenRef.current;
    try {
      const res = await fetch(apiUrl('/api/v1/rooms/next'), { method: 'POST', headers: authHeaders() });
      if (tokenRef.current !== startedToken) return;
      if (res.status === 403) { announce(MOBILE_STRINGS.roomNextForbidden); return; }
      if (!res.ok) { announce(MOBILE_STRINGS.roomActionFailed); return; }
      const data = (await res.json().catch(() => ({}))) as { queueEmpty?: boolean };
      if (data.queueEmpty) announce(MOBILE_STRINGS.roomQueueEmpty);
      else void loadPartyQueue(activeRoomId);
    } catch {
      if (tokenRef.current === startedToken) announce(MOBILE_STRINGS.networkFailed);
    }
  }, [activeRoomId, token, sendFrame, authHeaders, announce, loadPartyQueue]);

  const addTrackToRoom = useCallback(async (trackId: string) => {
    if (!activeRoomId || !token) { announce(MOBILE_STRINGS.roomNotIn); return; }
    if (!trackId) return;
    if (sendFrame(addFrame(trackId))) { announce(MOBILE_STRINGS.roomAddedToQueue); return; }
    const startedToken = tokenRef.current;
    try {
      const res = await fetch(apiUrl('/api/v1/rooms/queue'), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ trackId }),
      });
      if (tokenRef.current !== startedToken) return;
      if (res.status === 409) { announce(MOBILE_STRINGS.roomQueueFull); return; }
      if (!res.ok) { announce(MOBILE_STRINGS.roomAddFailed); return; }
      announce(MOBILE_STRINGS.roomAddedToQueue);
      void loadPartyQueue(activeRoomId);
    } catch {
      if (tokenRef.current === startedToken) announce(MOBILE_STRINGS.networkFailed);
    }
  }, [activeRoomId, token, sendFrame, authHeaders, announce, loadPartyQueue]);

  const toggleRooms = useCallback((next: boolean) => {
    setShowRooms(next);
    if (next) void loadRooms();
  }, [loadRooms]);

  // A logged-out session owns no room: drop everything so a later account
  // never sees the previous listener's chat or queue.
  useEffect(() => {
    if (token) return;
    clearRoom();
    setRooms([]);
  }, [token, clearRoom]);

  // Live room updates over the API's WebSocket hub. The 10s REST poll stays as
  // a fallback for networks that block upgrades; while the socket is open the
  // snapshot pushes already cover changes, so the poll is skipped.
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
      wsRef.current = next;
      next.onopen = () => {
        backoff = 1000;
        wsOpenRef.current = true;
        try { next.send(authFrame(token)); } catch { /* closes below */ }
      };
      next.onmessage = (event) => {
        const frame = parseRoomFrame((event as { data?: unknown }).data, userIdRef.current);
        if (frame.kind === 'snapshot') {
          wsOpenRef.current = true;
          setActiveRoomCode(frame.room.code ?? null);
          if (frame.room.hostId) setHostId(frame.room.hostId);
          setPartyQueue(frame.queue);
          setLiveMembers(frame.memberCount);
          setLiveOnline(frame.onlineCount);
        } else if (frame.kind === 'message') {
          const message: RoomChatMessage = {
            id: frame.id,
            body: frame.body,
            userId: frame.userId,
            displayName: frame.displayName,
            ...(frame.createdAt ? { createdAt: frame.createdAt } : {}),
          };
          setMessages((prev) => appendRoomMessage(prev, message));
        } else if (frame.kind === 'reaction') {
          const reaction: RoomLiveReaction = { id: frame.id, emoji: frame.emoji, userName: frame.userName };
          setLiveReactions((prev) => appendLiveReaction(prev, reaction));
          const existing = reactionTimers.current.get(frame.id);
          if (existing) clearTimeout(existing);
          reactionTimers.current.set(frame.id, setTimeout(() => {
            reactionTimers.current.delete(frame.id);
            setLiveReactions((prev) => prev.filter((r) => r.id !== frame.id));
          }, REACTION_TTL_MS));
        } else if (frame.kind === 'error' && frame.code === 'queueFull') {
          announce(MOBILE_STRINGS.roomQueueFull);
        }
      };
      next.onerror = () => { try { next.close(); } catch { /* already closed */ } };
      next.onclose = (event) => {
        if (socket === next) {
          socket = null;
          if (wsRef.current === next) wsRef.current = null;
          wsOpenRef.current = false;
        }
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
      if (wsRef.current) wsRef.current = null;
      try { socket?.close(); } catch { /* already closed */ }
    };
  }, [activeRoomId, announce, loadPartyQueue, token]);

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
    messages, liveReactions, canAdvance: canAdvanceQueue(partyQueue, hostId, userId),
    loadRooms, loadPartyQueue, votePartyItem, joinRoom, createRoom,
    leaveRoom, reactRoom, sendChat, advanceQueue, addTrackToRoom, toggleRooms,
  };
}
