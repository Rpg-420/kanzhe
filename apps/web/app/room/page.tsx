'use client';

/** Listen Together - polling-based room sync (v1). Create/join by code,
 * everyone sees the same queue, anyone adds, host/adder advances. */
import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import Link from 'next/link';
import { btnSolid, btnGhost as btnGhostToken, field, headerRow as headerRowToken, pageWrap, sectionTitle, surface, listRow } from '@kanzhe/ui';
import { formatDuration, mergeRoomMessages, ROOM_REACTIONS, roomReactionByEmoji, type RoomReactionId } from '@kanzhe/core';
import { usePlayer, usePlayerPosition, type PlayerTrack } from '../player';
import { LocaleToggle, useLocale } from '../i18n';
import { ResourceMessage } from '../resource-state';
import { resourceStatusOf, type ResourceStatus } from '../use-resource';
import { API } from '../api';
import { storageGet } from '../storage';
import { IconChevronUp, IconFlame, IconHands, IconHeadphones, IconHeart, IconPause, IconPlay, IconRefresh, IconSparkles, type IconProps } from '../components/Icons';

interface RoomMessage {
  id: string;
  body: string;
  createdAt: string;
  user: { id: string; displayName: string };
}

interface RoomState {
  inRoom: boolean;
  room?: {
    code: string; title: string; host: string; hostId: string;
    members: Array<{ id: string; displayName: string; muted: boolean; online?: boolean }>;
    messages?: RoomMessage[];
    queue: Array<{
      id: string;
      addedBy: string;
      addedById?: string;
      startedAt?: string | null;
      votes?: number;
      /** REST state carries the viewer's own vote; WS snapshots carry voterIds. */
      voted?: boolean;
      voterIds?: string[];
      track: { id: string; title: string; artistName: string; coverUrl: string; streamUrl: string; duration: number };
    }>;
  };
}

/**
 * Chat reactions: the catalogue (wire emoji + order) is shared with mobile via
 * `@kanzhe/core`. The emoji strings are the wire values sent to the server
 * (the room echoes them back and shows them in the pills), so they must stay
 * as-is; the button itself renders the matching stroked SVG icon.
 */
const REACTION_ICONS: Record<RoomReactionId, ComponentType<IconProps>> = {
  fire: IconFlame,
  heart: IconHeart,
  listening: IconHeadphones,
  applause: IconHands,
  sparkle: IconSparkles,
};

/**
 * A WS snapshot orders the queue vote-first and omits the per-viewer `voted`
 * flag, while REST includes it. Merge by item id and derive from `voterIds` when
 * the snapshot provides them, so the vote highlight never flickers off.
 */
function mergeQueueVotes(
  prev: RoomState | null,
  next: RoomState,
  viewerId: string | null,
): RoomState {
  const room = next.room;
  if (!room) return next;
  const previous = new Map((prev?.room?.queue ?? []).map((item) => [item.id, item.voted]));
  return {
    ...next,
    room: {
      ...room,
      queue: room.queue.map((item) => {
        let voted: boolean;
        if (Array.isArray(item.voterIds) && viewerId) voted = item.voterIds.includes(viewerId);
        else if (typeof item.voted === 'boolean') voted = item.voted;
        else voted = previous.get(item.id) ?? false;
        return { ...item, voted };
      }),
    },
  };
}

export default function RoomPage() {
  const { locale, t: tr, num } = useLocale();
  const trRef = useRef(tr);
  trRef.current = tr;
  const player = usePlayer();
  /** Effects subscribe once; this keeps them pointed at the live API object. */
  const playerRef = useRef(player);
  playerRef.current = player;
  const { playing } = player.state;
  const [token, setToken] = useState<string | null>(null);
  const [tokenReady, setTokenReady] = useState(false);
  const [state, setState] = useState<RoomState | null>(null);
  const [catalog, setCatalog] = useState<Array<{ id: string; title: string; artistName: string }>>([]);
  const [trackFilter, setTrackFilter] = useState('');
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [reactions, setReactions] = useState<Array<{ id: string; emoji: string; userName: string }>>([]);
  const [draft, setDraft] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [meId, setMeId] = useState<string | null>(null);
  const meIdRef = useRef<string | null>(null);
  meIdRef.current = meId;
  const [msg, setMsg] = useState('');
  /** Synchronous WebSocket construction can throw (bad/empty URL); say so. */
  const [wsError, setWsError] = useState('');
  /**
   * The room polls instead of using `useResource` (it also owns a WebSocket and
   * a 5s clock), but the first snapshot still needs real failure states: the
   * page used to ignore a 401/403/404 and sit on an empty shell.
   */
  const [loadStatus, setLoadStatus] = useState<ResourceStatus>('loading');
  const chatListRef = useRef<HTMLUListElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const H = useCallback((): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(`${API}/api/v1/rooms/state`, { headers: H() });
      if (!res.ok) {
        setLoadStatus(resourceStatusOf(res.status));
        return;
      }
      const data = (await res.json()) as RoomState;
      setLoadStatus('ok');
      setState((prev) => mergeQueueVotes(prev, data, meIdRef.current));
      if (data.room?.messages) {
        const history = data.room.messages;
        setMessages((prev) => mergeRoomMessages(prev, history));
      } else if (!data.inRoom) {
        setMessages([]);
      }
    } catch {
      // Network blip: say so once, then keep the last snapshot; the poll retries.
      setLoadStatus((prev) => (prev === 'ok' ? prev : 'offline'));
    }
  }, [token, H]);

  useEffect(() => {
    const sync = () => {
      setToken(storageGet('jm_token'));
      setTokenReady(true);
    };
    sync();
    window.addEventListener('jm-auth-changed', sync);
    return () => window.removeEventListener('jm-auth-changed', sync);
  }, []);

  // Only used to align our own chat bubbles.
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('code');
    if (code) setJoinCode(code.trim().toUpperCase());
  }, []);

  useEffect(() => {
    if (!token) { setMeId(null); return; }
    fetch(`${API}/api/v1/auth/me`, { headers: H() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { user?: { id?: string } } | null) => setMeId(d?.user?.id ?? null))
      .catch(() => { });
  }, [token, H]);

  // Keep the chat pinned to the newest message without scrolling the whole page.
  useEffect(() => {
    const el = chatListRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  // Polling is the fallback for the WebSocket: the room state must still move
  // when a proxy strips the upgrade or the socket dies silently.
  useEffect(() => {
    if (!token) return;
    refresh();
    const id = setInterval(refresh, 5000);
    return () => clearInterval(id);
  }, [token, refresh]);

  useEffect(() => {
    if (!token) return;
    // Guard the status too: a 500 answers HTML, and `r.json()` on it would
    // reject into an unhandled error instead of just leaving the list empty.
    fetch(`${API}/api/v1/tracks`, { headers: H() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setCatalog(d?.tracks ?? []))
      .catch(() => { });
  }, [token, H]);

  const voteQueueItem = (queueItemId: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'vote', queueItemId }));
    } else {
      void api(`/api/v1/rooms/queue/${queueItemId}/vote`);
    }
  };

  const sendReaction = (emoji: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'react', emoji }));
      return;
    }
    // Reactions only travel over the live socket; say so instead of swallowing the tap.
    setMsg(locale === 'fa' ? 'برای فرستادن واکنش، اتصال زنده لازم است.' : 'A live connection is required to send reactions.');
  };

  const broadcastHostSeek = (pos: number) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'sync_seek', position: pos }));
      return;
    }
    // The local player already seeks; tell the host the others were not moved.
    setMsg(locale === 'fa' ? 'اتصال زنده برقرار نیست؛ همگام‌سازی با بقیه اعضا انجام نشد.' : 'No live connection; the other members were not synced.');
  };

  const roomCode = state?.inRoom ? state.room?.code ?? null : null;
  useEffect(() => {
    if (!token || !roomCode) return;
    // real-time: WebSocket snapshot on every add/next/leave. The session token is
    // sent as the first message (never in the URL, where proxies would log it).
    // On a same-origin deploy NEXT_PUBLIC_API_URL is empty: `''.replace(...)`
    // would be an invalid URL and `new WebSocket('')` throws synchronously.
    // Derive an absolute ws(s) URL from the page's own origin in that case.
    const base = API || (typeof location !== 'undefined' ? location.origin : 'http://localhost:3000');
    const wsUrl = `${base.replace(/^http/, 'ws')}/api/v1/rooms/ws`;
    let ws: WebSocket | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout>;
    let backoff = 1000;
    const connect = () => {
      if (closed) return;
      let socket: WebSocket;
      try {
        socket = new WebSocket(wsUrl);
      } catch {
        // A malformed URL throws before any socket exists. Show it, and leave
        // the 5s REST poll as the room's fallback transport.
        setWsError(`${trRef.current('error')}: WebSocket`);
        return;
      }
      setWsError('');
      ws = socket;
      wsRef.current = ws;
      ws.onopen = () => {
        backoff = 1000;
        ws?.send(JSON.stringify({ type: 'auth', token }));
      };
      ws.onmessage = (e) => {
        try {
          const d = JSON.parse(e.data) as {
            type?: string;
            inRoom?: boolean;
            room?: RoomState['room'];
            message?: RoomMessage;
            reaction?: { id: string; emoji: string; userName: string };
            position?: number;
          };
          // Snapshots are `{ type: 'room', room }`; REST state is `{ inRoom, room }`.
          if (d.type === 'room' && d.room) {
            const snapshot = d.room;
            setState((prev) => mergeQueueVotes(prev, { inRoom: true, room: snapshot }, meIdRef.current));
            if (snapshot.messages) setMessages((prev) => mergeRoomMessages(prev, snapshot.messages ?? []));
          } else if (d.type === 'message' && d.message) {
            const message = d.message;
            setMessages((prev) => mergeRoomMessages(prev, [message]));
          } else if (d.type === 'reaction' && d.reaction) {
            const r = d.reaction;
            setReactions((prev) => [...prev.slice(-11), r]);
            setTimeout(() => {
              setReactions((prev) => prev.filter((item) => item.id !== r.id));
            }, 3500);
          } else if (d.type === 'sync_seek' && typeof d.position === 'number') {
            playerRef.current.seek(d.position);
          } else {
            const nextState = d as RoomState;
            setState((prev) => mergeQueueVotes(prev, nextState, meIdRef.current));
          }
        } catch { /* malformed frame */ }
      };
      ws.onclose = (e) => {
        if (wsRef.current === ws) wsRef.current = null;
        if (closed) return;
        if (e.code === 4401) { setToken(null); return; }
        // 4404 = the server no longer has us in a room (leave/kick). Refresh the
        // REST state; if we are still a member, reconnect with backoff.
        if (e.code === 4404) { void refresh(); backoff = 1000; retry = setTimeout(connect, 3000); return; }
        retry = setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 15000);
      };
      ws.onerror = () => ws?.close();
    };
    connect();
    return () => { closed = true; clearTimeout(retry); wsRef.current = null; ws?.close(); };
  }, [token, roomCode, refresh]);

  const apiFetch = async (path: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> => {
    let res: Response;
    try {
      res = await fetch(`${API}${path}`, {
        method: 'POST',
        // Only declare a JSON body when one is actually sent - Fastify rejects an
        // empty body that claims to be application/json.
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...H() },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      setMsg(trRef.current('error'));
      return { ok: false, data: {} };
    }
    const d = await res.json().catch(() => ({}));
    if (!res.ok) setMsg(d.error ?? trRef.current('error')); else setMsg('');
    refresh();
    return { ok: res.ok, data: d };
  };
  const api = async (path: string, body?: unknown) => (await apiFetch(path, body)).data;

  const sendMessage = async () => {
    const text = draft.trim();
    if (!text) return;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'chat', body: text }));
      setDraft('');
      return;
    }
    // Socket down: the REST route persists the message and broadcasts it, so
    // the conversation keeps working behind a proxy that blocks upgrades. Keep
    // the typed text when the request fails so the listener can retry it.
    setDraft('');
    const out = await apiFetch('/api/v1/rooms/messages', { body: text });
    if (!out.ok) setDraft(text);
  };

  const front = state?.inRoom ? state.room?.queue?.[0] : undefined;
  const isHost = !!state?.inRoom && !!state.room && state.room.hostId === meId;
  // The API must provide addedById for the adder branch; a display name is not
  // a safe identity check. Until then this deliberately permits only the host.
  const canAdvance = !!front && (isHost || (!!meId && front.addedById === meId));
  const roomTracks: PlayerTrack[] = (state?.inRoom ? state.room?.queue ?? [] : []).map((q) => ({
    id: q.track.id,
    title: q.track.title,
    artistName: q.track.artistName,
    coverUrl: q.track.coverUrl,
    streamUrl: q.track.streamUrl,
    duration: q.track.duration,
  }));
  const roomTracksRef = useRef<PlayerTrack[]>([]);
  roomTracksRef.current = roomTracks;

  // The broadcast queue is authoritative: when the front item changes, everyone
  // plays it. Adding to the back of the queue does not restart the current song.
  const frontItemId = front?.id ?? null;
  const frontStartedAt = front?.startedAt ?? null;
  const frontDuration = front?.track.duration ?? 0;
  useEffect(() => {
    const p = playerRef.current;
    if (!frontItemId) { p.stop(); return; }
    p.playQueue(roomTracksRef.current, 0);
    // A late joiner lands mid-track: the server stamped when the front item
    // started, so seek to the elapsed position instead of restarting it.
    if (!frontStartedAt) return;
    const elapsed = Math.max(0, (Date.now() - new Date(frontStartedAt).getTime()) / 1000);
    if (elapsed < 1) return;
    const id = setTimeout(() => p.seek(elapsed), 700);
    return () => clearTimeout(id);
  }, [frontItemId, frontStartedAt]);

  // Drift correction: the one-shot seek above only helps a joiner at the moment
  // the front item changes. A buffer stall or a tab throttled in the background
  // can then leave local playback seconds behind. Every 15s, while we are in a
  // room and actually playing, snap back if we are more than 4s off the time the
  // server stamped for this track.
  useEffect(() => {
    if (!frontItemId || !frontStartedAt) return;
    const id = setInterval(() => {
      const p = playerRef.current;
      if (!p.state.playing) return;
      const expected = (Date.now() - new Date(frontStartedAt).getTime()) / 1000;
      if (expected < 0) return;
      // Read the live playhead, not the React state slot: the context no longer
      // carries `position` (it would re-render every consumer on each tick).
      if (Math.abs(p.getPosition() - expected) <= 4) return;
      // Clamp inside the track so a stalled-ahead clock does not seek past the
      // end and fire a spurious `ended` (which would try to advance the room).
      p.seek(Math.max(0, Math.min(expected, (frontDuration || expected) - 0.5)));
    }, 15000);
    return () => clearInterval(id);
  }, [frontItemId, frontStartedAt, frontDuration]);

  // A natural end asks the server to advance - but only for a track that is
  // actually in this room's queue. Otherwise the global player must keep its
  // normal "advance to the next track" behaviour (e.g. when the listener left
  // the room but its transport had not been torn down yet).
  const nextRef = useRef<() => void>(() => { });
  nextRef.current = () => { if (canAdvance) void api('/api/v1/rooms/next'); };
  useEffect(() => playerRef.current.onEnded(() => {
    const currentId = playerRef.current.current?.id;
    if (!currentId || !roomTracksRef.current.some((t) => t.id === currentId)) return false;
    nextRef.current();
    return true;
  }), []);

  // Leaving the room page ends room playback (the dock is hidden here, so
  // nothing else would offer transport controls).
  useEffect(() => () => { playerRef.current.stop(); }, []);

  const header = (
    <header className="jm-page-head" style={{ ...headerRow, marginBottom: 0 }}>
      <div>
        <h1 className="jm-page-title"><IconHeadphones size={20} /> {tr('roomTitle')}</h1>
        <p className="jm-page-sub">{tr('roomSubtitle')}</p>
      </div>
      <span className="jm-page-actions">
        <LocaleToggle />
        <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
      </span>
    </header>
  );

  if (!tokenReady) {
    return (
      <div id="main" style={wrap}>
        {header}
        <div style={{ display: 'grid', gap: 10 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 96, borderRadius: 14 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
        </div>
      </div>
    );
  }

  if (!token) {
    return (
      <div id="main" style={wrap}>
        {header}
        <p style={{ color: 'var(--muted)' }}>{tr('roomNeedsLogin')}</p>
      </div>
    );
  }

  return (
    <div id="main" style={wrap}>
      {header}
      {msg && <p style={msgStyle} role="alert">{msg}</p>}
      {wsError && <p style={msgStyle} role="alert" dir="auto">{wsError}</p>}

      {loadStatus === 'loading' && !state && (
        <div style={{ display: 'grid', gap: 10 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 96, borderRadius: 14 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
        </div>
      )}

      {loadStatus !== 'ok' && loadStatus !== 'loading' && (
        <ResourceMessage
          status={loadStatus}
          error={null}
          retry={() => { void refresh(); }}
        />
      )}

      {!state?.inRoom && (
        <div className="jm-cols-2" style={{ gap: 14 }}>
          <form onSubmit={(e) => { e.preventDefault(); api('/api/v1/rooms', { title: new FormData(e.currentTarget).get('title') }); }} style={card} className="jm-karaoke-focus-ring">
            <b>{tr('createRoomTitle')}</b>
            <input name="title" aria-label={tr('createRoomTitle')} placeholder={tr('roomNamePlaceholder')} style={input} />
            <button style={btn}>{tr('createRoomAction')}</button>
          </form>
          <form onSubmit={(e) => { e.preventDefault(); api('/api/v1/rooms/join', { code: joinCode.trim() }); }} style={card} className="jm-karaoke-focus-ring">
            <b>{tr('joinRoomTitle')}</b>
            <input
              name="code"
              aria-label={tr('joinRoomTitle')}
              placeholder={tr('roomCodePlaceholder')}
              autoComplete="off"
              autoCapitalize="characters"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              style={input}
            />
            <button style={btn}>{tr('joinRoomAction')}</button>
          </form>
        </div>
      )}

      {state?.inRoom && state.room && (
        <>
          <section style={card} className="jm-karaoke-focus-ring">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <b style={{ fontSize: 18 }}>{state.room.title}</b>
                <span className="jm-filter-pill">{state.room.code}</span>
                <button
                  type="button"
                  style={{ ...btnGhost, marginInlineStart: 8 }}
                  onClick={async () => {
                    const link = `${window.location.origin}/room?code=${encodeURIComponent(state.room?.code ?? '')}`;
                    try {
                      await navigator.clipboard.writeText(link);
                      setMsg(locale === 'fa' ? 'لینک دعوت کپی شد.' : 'Invite link copied.');
                    } catch {
                      setMsg(link);
                    }
                  }}
                >
                  {locale === 'fa' ? 'کپی لینک دعوت' : 'Copy invite link'}
                </button>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {canAdvance && <button style={btn} onClick={() => api('/api/v1/rooms/next')}>{tr('next')}</button>}
                <button style={btnGhost} onClick={async () => {
                  const out = await apiFetch('/api/v1/rooms/leave');
                  if (!out.ok) return;
                  player.stop();
                  // Drop `roomCode`, which tears the WebSocket down - leaving
                  // used to keep the socket (and the ghost member) alive.
                  setState({ inRoom: false });
                  setMessages([]);
                  setDraft('');
                }}>{tr('leaveRoom')}</button>
              </div>
            </div>
            <p style={{ color: 'var(--muted)', fontSize: 13, margin: '8px 0 0' }}>
              {tr('hostMembers', { host: state.room.host, n: num(state.room.members.length), names: state.room.members.map((m) => m.displayName).join(tr('listSeparator')) })}
            </p>
            {/* Moderation is host-only: the server rechecks Room.hostId on every
                call, so a hidden button is never the actual authorization. */}
            {isHost && state.room.members.length > 1 && (
              <div style={{ marginTop: 10, display: 'grid', gap: 6 }}>
                <b style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {tr('memberModeration')}
                </b>
                {state.room.members.filter((m) => m.id !== meId).map((m) => (
                  <div key={m.id} style={{ ...row, padding: '6px 10px', borderRadius: 10, background: 'var(--bg)' }}>
                    <span>
                      {m.displayName}{' '}
                      <span
                        title={m.online ? tr('online') : tr('offline')}
                        style={{ color: m.online ? 'var(--accent)' : 'var(--muted)', fontSize: 11 }}
                      >●</span>{' '}
                      {m.muted && (
                        <span style={{ color: 'var(--muted)', fontSize: 11 }}>
                          ({tr('mutedState')})
                        </span>
                      )}
                    </span>
                    <span style={{ display: 'flex', gap: 6 }}>
                      <button
                        style={btnGhost}
                        onClick={() => {
                          if (window.confirm(tr('confirmTransferHost', { name: m.displayName }))) {
                            void api('/api/v1/rooms/transfer', { userId: m.id });
                          }
                        }}
                        aria-label={`${tr('transferHostAction')}: ${m.displayName}`}
                      >
                        {tr('transferHostAction')}
                      </button>
                      <button
                        style={btnGhost}
                        onClick={() => api(`/api/v1/rooms/members/${encodeURIComponent(m.id)}/mute`, { muted: !m.muted })}
                        aria-label={`${m.muted ? tr('unmuteAction') : tr('muteAction')}: ${m.displayName}`}
                      >
                        {m.muted ? tr('unmuteAction') : tr('muteAction')}
                      </button>
                      <button
                        style={btnGhost}
                        onClick={() => api(`/api/v1/rooms/members/${encodeURIComponent(m.id)}/kick`)}
                        aria-label={`${tr('kickAction')}: ${m.displayName}`}
                      >
                        {tr('kickAction')}
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            )}
            {/* Host-only, and available to a solo host too: closing is the only
                way to clean up a room after a session. */}
            {isHost && (
              <button
                style={{ ...btnGhost, marginTop: 10, borderColor: 'var(--danger)', color: 'var(--danger-fg)' }}
                onClick={() => {
                  if (window.confirm(tr('confirmCloseRoom'))) void api('/api/v1/rooms/close');
                }}
              >
                {tr('closeRoomAction')}
              </button>
            )}
          </section>

          <section style={card} className="jm-karaoke-focus-ring">
            <h2 style={h2}>{tr('sharedQueue', { n: num(state.room.queue.length) })}</h2>
            <ol style={{ listStyle: 'none', padding: 0 }}>
              {state.room.queue.map((q, i) => (
                <li key={q.id} style={{ ...listRow, fontWeight: i === 0 ? 700 : 400, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {i === 0 ? <IconPlay size={14} /> : `${num(i + 1)}. `}
                    <span>{q.track.title} · {q.track.artistName}</span>
                    <span style={{ color: 'var(--muted)', fontSize: 12, marginInlineStart: 8 }}>{tr('addedBy', { name: q.addedBy })}</span>
                  </span>
                  {i > 0 && (
                    <button
                      type="button"
                      onClick={() => voteQueueItem(q.id)}
                      style={{ ...btnGhost, fontSize: 13, minHeight: 44, minWidth: 44, padding: '6px 12px', display: 'inline-flex', alignItems: 'center', gap: 4, color: q.voted ? 'var(--accent)' : 'inherit' }}
                      title={tr('roomVoteSong')}
                      aria-label={tr('roomVoteSong')}
                    >
                      <IconChevronUp size={14} />
                      <span>{num(q.votes ?? 0)}</span>
                    </button>
                  )}
                </li>
              ))}
              {state.room.queue.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('roomQueueEmpty')}</li>}
            </ol>
          </section>

          <section style={card} className="jm-karaoke-focus-ring">
            <h2 style={h2}>{tr('addToQueue')}</h2>
            {state.room.queue.length === 0 && <p style={{ color: 'var(--muted)', marginTop: 0, fontSize: 13 }}>{tr('roomQueueEmpty')}</p>}
            <input
              value={trackFilter}
              onChange={(e) => setTrackFilter(e.target.value)}
              placeholder={tr('roomSearchPlaceholder')}
              aria-label={tr('roomSearchPlaceholder')}
              style={{ ...input, marginTop: 0 }}
            />
            <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 4 }}>
              {(trackFilter.trim()
                ? catalog.filter((t) => `${t.title} ${t.artistName}`.toLowerCase().includes(trackFilter.trim().toLowerCase()))
                : catalog.slice(0, 20)
              ).map((track) => (
                <li key={track.id} style={row}>
                  {track.title} · <span style={{ color: 'var(--muted)' }}>{track.artistName}</span>
                  <button
                    style={btnGhost}
                    onClick={() => api('/api/v1/rooms/queue', { trackId: track.id })}
                    aria-label={`${tr('addToQueue')}: ${track.title}`}
                  >+</button>
                </li>
              ))}
              {trackFilter.trim() && !catalog.some((t) => `${t.title} ${t.artistName}`.toLowerCase().includes(trackFilter.trim().toLowerCase())) && (
                <li style={{ color: 'var(--muted)' }}>{tr('roomNoTracks')}</li>
              )}
            </ul>
          </section>

          <section style={card} className="jm-karaoke-focus-ring">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
              <h2 style={{ ...h2, margin: 0 }}>{tr('roomChatTitle')}</h2>
              <div style={{ display: 'flex', gap: 4 }}>
                {ROOM_REACTIONS.map(({ id, emoji }) => {
                  const Icon = REACTION_ICONS[id];
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => sendReaction(emoji)}
                      style={{ ...btnGhost, minWidth: 44, minHeight: 44, padding: '8px', borderRadius: 999 }}
                      aria-label={tr('roomReact')}
                    >
                      <Icon size={18} />
                    </button>
                  );
                })}
              </div>
            </div>
            {reactions.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                {reactions.map((r) => {
                  const reaction = roomReactionByEmoji(r.emoji);
                  const ReactionIcon = reaction ? REACTION_ICONS[reaction.id] : undefined;
                  return (
                    <span
                      key={r.id}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, background: 'var(--bg)', border: '1px solid var(--accent)', borderRadius: 999, padding: '2px 10px' }}
                    >
                      {ReactionIcon ? <ReactionIcon size={13} /> : null}
                      <span>{r.userName}</span>
                    </span>
                  );
                })}
              </div>
            )}
            <ul
              ref={chatListRef}
              role="log"
              aria-live="polite"
              aria-label={tr('roomChatTitle')}
              style={chatList}
            >
              {messages.map((message) => {
                const mine = meId !== null && message.user.id === meId;
                return (
                  <li key={message.id} style={{ display: 'flex', flexDirection: 'column', alignItems: mine ? 'flex-end' : 'flex-start' }}>
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {mine ? tr('roomChatYou') : message.user.displayName}
                    </span>
                    <span style={{ ...chatBubble, ...(mine ? { ...chatBubbleMine, background: 'var(--accent-soft)', color: 'var(--accent-text)' } : {}) }} dir="auto">{message.body}</span>
                  </li>
                );
              })}
              {messages.length === 0 && <li style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('roomChatEmpty')}</li>}
            </ul>
            <form
              onSubmit={(e) => { e.preventDefault(); void sendMessage(); }}
              style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}
            >
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={tr('roomChatPlaceholder')}
                aria-label={tr('roomChatPlaceholder')}
                maxLength={500}
                autoComplete="off"
                style={{ ...input, margin: 0, flex: 1 }}
              />
              <button style={btn} disabled={!draft.trim()}>{tr('roomChatSend')}</button>
            </form>
            {draft.length >= 450 && (
              <p style={{ color: 'var(--muted)', fontSize: 11, margin: '6px 0 0' }}>{tr('roomChatLimit')}</p>
            )}
          </section>

          {front && (
            <RoomTransport
              title={front.track.title}
              artistName={front.track.artistName}
              duration={front.track.duration}
              playing={playing}
              isHost={meId !== null && state.room.hostId === meId}
              onHostSeek={broadcastHostSeek}
            />
          )}
        </>
      )}
    </div>
  );
}

/**
 * The room's synced transport. It owns its own playhead subscription so the
 * room page (queue, chat, catalog) does not re-render four times a second.
 */
function RoomTransport({ title, artistName, duration, playing, isHost, onHostSeek }: {
  title: string;
  artistName: string;
  duration: number;
  playing: boolean;
  isHost: boolean;
  onHostSeek: (pos: number) => void;
}) {
  const { t: tr, locale } = useLocale();
  const { toggle, seek } = usePlayer();
  const position = usePlayerPosition();
  const max = Math.max(duration || 0, 1);
  return (
    <div style={transport} role="region" aria-label={tr('roomSyncedPlayback')} className="jm-karaoke-focus-ring">
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {title} · {artistName}
        </div>
        <div style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('roomSyncedPlayback')}</div>
      </div>
      <button
        type="button"
        style={{ ...btn, minWidth: 44, minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
        onClick={() => toggle()}
        aria-label={playing ? tr('pause') : tr('play')}
      >
        {playing ? <IconPause size={18} /> : <IconPlay size={18} />}
      </button>
      <input
        type="range"
        dir="ltr"
        min={0}
        max={max}
        value={Math.min(position, max)}
        onChange={(e) => {
          const val = Number(e.target.value);
          seek(val);
          if (isHost) onHostSeek(val);
        }}
        aria-label={tr('seekPosition')}
        style={{ flex: 1, minWidth: 120 }}
      />
      {isHost && (
        <button
          type="button"
          style={{ ...btnGhost, fontSize: 13, minHeight: 44, padding: '8px 14px', gap: 6 }}
          onClick={() => onHostSeek(position)}
          title={tr('roomSyncListeners')}
        >
          <IconRefresh size={16} /> {tr('roomSyncAction')}
        </button>
      )}
      <span style={{ color: 'var(--muted)', fontSize: 12, whiteSpace: 'nowrap' }} dir="ltr">
        {formatDuration(position, locale)} / {formatDuration(duration, locale)}
      </span>
    </div>
  );
}

const wrap: React.CSSProperties = { ...pageWrap, maxWidth: 780, padding: '36px 20px 90px' };
const headerRow: React.CSSProperties = { ...headerRowToken, marginBottom: 18 };
const card: React.CSSProperties = { ...surface, padding: '14px 18px', marginBottom: 14 };
const h2: React.CSSProperties = { ...sectionTitle, fontSize: 16, margin: '0 0 8px' };
const btn: React.CSSProperties = { ...btnSolid, padding: '7px 14px' };
const btnGhost: React.CSSProperties = btnGhostToken;
const input: React.CSSProperties = { ...field, display: 'block', margin: '8px 0', width: '100%' };
const msgStyle: React.CSSProperties = { color: 'var(--accent)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
const row: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' };
const transport: React.CSSProperties = { position: 'fixed', bottom: 12, insetInline: 12, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '10px 14px', zIndex: 10, display: 'flex', gap: 10, alignItems: 'center' };
const chatList: React.CSSProperties = { listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8, maxHeight: 280, overflowY: 'auto' };
const chatBubble: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '6px 10px', maxWidth: '85%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const chatBubbleMine: React.CSSProperties = { borderColor: 'var(--accent)' };
