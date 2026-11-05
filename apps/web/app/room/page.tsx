'use client';

/** Listen Together — polling-based room sync (v1). Create/join by code,
 * everyone sees the same queue, anyone adds, host/adder advances. */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { formatDuration } from '@jamiomusic/core';
import { usePlayer, type PlayerTrack } from '../player';
import { LocaleToggle, useLocale } from '../i18n';
import { API } from '../api';

interface RoomMessage {
  id: string;
  body: string;
  createdAt: string;
  user: { id: string; displayName: string };
}

interface RoomState {
  inRoom: boolean;
  room?: {
    code: string; title: string; host: string;
    members: string[];
    messages?: RoomMessage[];
    queue: Array<{ id: string; addedBy: string; startedAt?: string | null; track: { id: string; title: string; artistName: string; coverUrl: string; streamUrl: string; duration: number } }>;
  };
}

/** Snapshots and chat frames arrive out of order; dedupe by id and cap the log. */
function mergeMessages(prev: RoomMessage[], incoming: RoomMessage[]): RoomMessage[] {
  if (incoming.length === 0) return prev;
  const seen = new Set(prev.map((m) => m.id));
  const next = [...prev];
  for (const message of incoming) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    next.push(message);
  }
  next.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return next.slice(-100);
}

export default function RoomPage() {
  const { locale, t: tr, num } = useLocale();
  const trRef = useRef(tr);
  trRef.current = tr;
  const player = usePlayer();
  /** Effects subscribe once; this keeps them pointed at the live API object. */
  const playerRef = useRef(player);
  playerRef.current = player;
  const { playing, position } = player.state;
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<RoomState | null>(null);
  const [catalog, setCatalog] = useState<Array<{ id: string; title: string; artistName: string }>>([]);
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [meId, setMeId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const chatListRef = useRef<HTMLUListElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const H = useCallback((): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const refresh = useCallback(async () => {
    if (!token) return;
    const res = await fetch(`${API}/api/v1/rooms/state`, { headers: H() });
    if (!res.ok) return;
    const data = (await res.json()) as RoomState;
    setState(data);
    if (data.room?.messages) {
      const history = data.room.messages;
      setMessages((prev) => mergeMessages(prev, history));
    } else if (!data.inRoom) {
      setMessages([]);
    }
  }, [token, H]);

  useEffect(() => {
    const saved = localStorage.getItem('jm_token');
    if (!saved) return;
    setToken(saved);
  }, []);

  // Only used to align our own chat bubbles.
  useEffect(() => {
    if (!token) { setMeId(null); return; }
    fetch(`${API}/api/v1/auth/me`, { headers: H() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { user?: { id?: string } } | null) => setMeId(d?.user?.id ?? null))
      .catch(() => {});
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
    fetch(`${API}/api/v1/tracks`).then((r) => r.json()).then((d) => setCatalog(d.tracks ?? [])).catch(() => {});
  }, [token]);

  const roomCode = state?.inRoom ? state.room?.code ?? null : null;
  useEffect(() => {
    if (!token || !roomCode) return;
    // real-time: WebSocket snapshot on every add/next/leave. The session token is
    // sent as the first message (never in the URL, where proxies would log it).
    const wsUrl = `${API.replace(/^http/, 'ws')}/api/v1/rooms/ws`;
    let ws: WebSocket | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout>;
    let backoff = 1000;
    const connect = () => {
      if (closed) return;
      ws = new WebSocket(wsUrl);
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
          };
          // Snapshots are `{ type: 'room', room }`; REST state is `{ inRoom, room }`.
          if (d.type === 'room' && d.room) {
            const snapshot = d.room;
            setState({ inRoom: true, room: snapshot });
            if (snapshot.messages) setMessages((prev) => mergeMessages(prev, snapshot.messages ?? []));
          } else if (d.type === 'message' && d.message) {
            const message = d.message;
            setMessages((prev) => mergeMessages(prev, [message]));
          } else {
            setState(d as RoomState);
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

  const api = async (path: string, body?: unknown) => {
    const res = await fetch(`${API}${path}`, {
      method: 'POST',
      // Only declare a JSON body when one is actually sent — Fastify rejects an
      // empty body that claims to be application/json.
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...H() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) setMsg(d.error ?? trRef.current('error')); else setMsg('');
    refresh();
    return d;
  };

  const sendMessage = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'chat', body: text }));
      return;
    }
    // Socket down: the REST route persists the message and broadcasts it, so
    // the conversation keeps working behind a proxy that blocks upgrades.
    await api('/api/v1/rooms/messages', { body: text });
  };

  const front = state?.inRoom ? state.room?.queue?.[0] : undefined;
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

  // A natural end asks the server to advance; returning true keeps the provider
  // from guessing a "next" of its own (only the host/adder may advance).
  const nextRef = useRef<() => void>(() => {});
  nextRef.current = () => { void api('/api/v1/rooms/next'); };
  useEffect(() => playerRef.current.onEnded(() => { nextRef.current(); return true; }), []);

  // Leaving the room page ends room playback (the dock is hidden here, so
  // nothing else would offer transport controls).
  useEffect(() => () => { playerRef.current.stop(); }, []);

  const header = (
    <header style={headerRow}>
      <h1 style={{ fontSize: 24, margin: 0 }}>{tr('roomTitle')}</h1>
      <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <LocaleToggle />
        <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
      </span>
    </header>
  );

  if (!token) {
    return (
      <main id="main" style={wrap}>
        {header}
        <p style={{ color: 'var(--muted)' }}>{tr('roomNeedsLogin')}</p>
      </main>
    );
  }

  return (
    <main id="main" style={wrap}>
      {header}
      {msg && <p style={msgStyle} role="alert">{msg}</p>}

      {!state?.inRoom && (
        <div style={twoCols}>
          <form onSubmit={(e) => { e.preventDefault(); api('/api/v1/rooms', { title: new FormData(e.currentTarget).get('title') }); }} style={card}>
            <b>{tr('createRoomTitle')}</b>
            <input name="title" aria-label={tr('createRoomTitle')} placeholder={tr('roomNamePlaceholder')} style={input} />
            <button style={btn}>{tr('createRoomAction')}</button>
          </form>
          <form onSubmit={(e) => { e.preventDefault(); api('/api/v1/rooms/join', { code: new FormData(e.currentTarget).get('code') }); }} style={card}>
            <b>{tr('joinRoomTitle')}</b>
            <input
              name="code"
              aria-label={tr('joinRoomTitle')}
              placeholder={tr('roomCodePlaceholder')}
              autoComplete="off"
              autoCapitalize="characters"
              style={input}
            />
            <button style={btn}>{tr('joinRoomAction')}</button>
          </form>
        </div>
      )}

      {state?.inRoom && state.room && (
        <>
          <section style={card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <b style={{ fontSize: 18 }}>{state.room.title}</b>
                <span style={{ ...codeBox, fontFamily: 'monospace' }}>{state.room.code}</span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button style={btn} onClick={() => api('/api/v1/rooms/next')}>{tr('next')}</button>
                <button style={btnGhost} onClick={async () => {
                  await api('/api/v1/rooms/leave');
                  player.stop();
                  // Drop `roomCode`, which tears the WebSocket down — leaving
                  // used to keep the socket (and the ghost member) alive.
                  setState({ inRoom: false });
                  setMessages([]);
                  setDraft('');
                }}>{tr('leaveRoom')}</button>
              </div>
            </div>
            <p style={{ color: 'var(--muted)', fontSize: 13, margin: '8px 0 0' }}>
              {tr('hostMembers', { host: state.room.host, n: num(state.room.members.length), names: state.room.members.join(tr('listSeparator')) })}
            </p>
          </section>

          <section style={card}>
            <h2 style={h2}>{tr('sharedQueue', { n: num(state.room.queue.length) })}</h2>
            <ol style={{ listStyle: 'none', padding: 0 }}>
              {state.room.queue.map((q, i) => (
                <li key={q.id} style={{ ...row, fontWeight: i === 0 ? 700 : 400 }}>
                  {i === 0 ? '▶ ' : ''}{q.track.title} — {q.track.artistName}
                  <span style={{ color: 'var(--muted)', fontSize: 12, marginInlineStart: 8 }}>{tr('addedBy', { name: q.addedBy })}</span>
                </li>
              ))}
              {state.room.queue.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('roomQueueEmpty')}</li>}
            </ol>
          </section>

          <section style={card}>
            <h2 style={h2}>{tr('addToQueue')}</h2>
            <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 4 }}>
              {catalog.slice(0, 20).map((track) => (
                <li key={track.id} style={row}>
                  {track.title} — <span style={{ color: 'var(--muted)' }}>{track.artistName}</span>
                  <button
                    style={btnGhost}
                    onClick={() => api('/api/v1/rooms/queue', { trackId: track.id })}
                    aria-label={`${tr('addToQueue')}: ${track.title}`}
                  >+</button>
                </li>
              ))}
            </ul>
          </section>

          <section style={card}>
            <h2 style={h2}>{tr('roomChatTitle')}</h2>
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
                    <span style={{ ...chatBubble, ...(mine ? chatBubbleMine : {}) }} dir="auto">{message.body}</span>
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
            <div style={transport} role="region" aria-label={tr('roomSyncedPlayback')}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {front.track.title} — {front.track.artistName}
                </div>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('roomSyncedPlayback')}</div>
              </div>
              <button style={btn} onClick={() => player.toggle()} aria-label={playing ? tr('pause') : tr('play')}>{playing ? '⏸' : '▶'}</button>
              <input
                type="range"
                min={0}
                max={Math.max(front.track.duration || 0, 1)}
                value={Math.min(position, Math.max(front.track.duration || 0, 1))}
                onChange={(e) => player.seek(Number(e.target.value))}
                aria-label={tr('seekPosition')}
                style={{ flex: 1, minWidth: 120 }}
              />
              <span
                style={{ color: 'var(--muted)', fontSize: 12, whiteSpace: 'nowrap' }}
                dir="ltr"
              >
                {formatDuration(position, locale)} / {formatDuration(front.track.duration, locale)}
              </span>
            </div>
          )}
        </>
      )}
    </main>
  );
}

const wrap: React.CSSProperties = { maxWidth: 780, marginInline: 'auto', padding: '36px 20px 90px' };
const headerRow: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 18px', marginBottom: 14 };
const h2: React.CSSProperties = { fontSize: 16, margin: '0 0 8px' };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '7px 14px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontFamily: 'inherit' };
const input: React.CSSProperties = { display: 'block', background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 8, padding: '8px 12px', margin: '8px 0', fontFamily: 'inherit', width: '100%' };
const msgStyle: React.CSSProperties = { color: 'var(--accent)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
const row: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' };
const twoCols: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 };
const codeBox: React.CSSProperties = { background: 'var(--bg)', border: '1px dashed var(--accent)', color: 'var(--accent)', borderRadius: 8, padding: '2px 10px', marginInlineStart: 10 };
const transport: React.CSSProperties = { position: 'fixed', bottom: 12, insetInline: 12, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '10px 14px', zIndex: 10, display: 'flex', gap: 10, alignItems: 'center' };
const chatList: React.CSSProperties = { listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8, maxHeight: 280, overflowY: 'auto' };
const chatBubble: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '6px 10px', maxWidth: '85%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const chatBubbleMine: React.CSSProperties = { borderColor: 'var(--accent)' };
