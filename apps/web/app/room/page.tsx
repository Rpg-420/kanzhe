'use client';

/** Listen Together — polling-based room sync (v1). Create/join by code,
 * everyone sees the same queue, anyone adds, host/adder advances. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { faNum } from '@jamiomusic/core';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';

interface RoomState {
  inRoom: boolean;
  room?: {
    code: string; title: string; host: string;
    members: string[];
    queue: Array<{ id: string; addedBy: string; track: { id: string; title: string; artistName: string; coverUrl: string; streamUrl: string; duration: number } }>;
  };
}

export default function RoomPage() {
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<RoomState | null>(null);
  const [catalog, setCatalog] = useState<Array<{ id: string; title: string; artistName: string }>>([]);
  const [msg, setMsg] = useState('');
  const audioRef = useRef<HTMLAudioElement>(null);

  const H = useCallback((): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const refresh = useCallback(async () => {
    if (!token) return;
    const res = await fetch(`${API}/api/v1/rooms/state`, { headers: H() });
    if (res.ok) setState(await res.json());
  }, [token, H]);

  useEffect(() => {
    const saved = localStorage.getItem('jm_token');
    if (!saved) return;
    setToken(saved);
  }, []);

  useEffect(() => {
    if (!token) return;
    refresh();
    fetch(`${API}/api/v1/tracks`).then((r) => r.json()).then((d) => setCatalog(d.tracks ?? [])).catch(() => {});
    // real-time: WebSocket snapshot on every add/next/leave
    const wsUrl = `${API.replace(/^http/, 'ws')}/api/v1/rooms/ws?token=${token}`;
    let ws: WebSocket | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout>;
    const connect = () => {
      if (closed) return;
      ws = new WebSocket(wsUrl);
      ws.onmessage = (e) => { try { setState(JSON.parse(e.data)); } catch {} };
      ws.onclose = () => { if (!closed) retry = setTimeout(connect, 3000); };
      ws.onerror = () => ws?.close();
    };
    connect();
    return () => { closed = true; clearTimeout(retry); ws?.close(); };
  }, [token, refresh]);

  const api = async (path: string, body?: unknown) => {
    const res = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: body ? JSON.stringify(body) : undefined });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) setMsg(d.error ?? 'خطا'); else setMsg('');
    refresh();
    return d;
  };

  if (!token) return <main id="main" style={wrap}><p style={{ color: 'var(--muted)' }}>برای اتاق ابتدا از صفحهی اصلی وارد شو.</p></main>;

  const front = state?.room?.queue?.[0];
  const frontSrc = front
    ? (front.track.streamUrl.startsWith('http') ? front.track.streamUrl : `${API}${front.track.streamUrl}`)
    : null;

  // auto-advance: when the broadcast front changes, everyone plays it
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    if (frontSrc) {
      if (a.getAttribute('src') !== frontSrc) { a.src = frontSrc; void a.play().catch(() => {}); }
    } else {
      a.pause();
      a.removeAttribute('src');
    }
  }, [frontSrc]);

  return (
    <main id="main" style={wrap}>
      <header style={headerRow}>
        <h1 style={{ fontSize: 24, margin: 0 }}>🎧 شنیدن با هم</h1>
        <a href="/" style={{ color: 'var(--accent)' }}>← پلیر</a>
      </header>
      {msg && <p style={msgStyle}>{msg}</p>}

      {!state?.inRoom && (
        <div style={twoCols}>
          <form onSubmit={(e) => { e.preventDefault(); api('/api/v1/rooms', { title: new FormData(e.currentTarget).get('title') }); }} style={card}>
            <b>ساخت اتاق</b>
            <input name="title" placeholder="نام اتاق…" style={input} />
            <button style={btn}>بساز</button>
          </form>
          <form onSubmit={(e) => { e.preventDefault(); api('/api/v1/rooms/join', { code: new FormData(e.currentTarget).get('code') }); }} style={card}>
            <b>عضویت با کد</b>
            <input name="code" placeholder="کد اتاق (مثل A1B2C3)" style={input} />
            <button style={btn}>بپیوند</button>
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
                <button style={btn} onClick={() => api('/api/v1/rooms/next')}>بعدی</button>
                <button style={btnGhost} onClick={async () => { await api('/api/v1/rooms/leave'); }}>ترک اتاق</button>
              </div>
            </div>
            <p style={{ color: 'var(--muted)', fontSize: 13, margin: '8px 0 0' }}>
              میزبان: {state.room.host} · اعضا: {faNum(state.room.members.length)} نفر ({state.room.members.join('، ')})
            </p>
          </section>

          <section style={card}>
            <h2 style={h2}>صف مشترک ({faNum(state.room.queue.length)})</h2>
            <ol style={{ listStyle: 'none', padding: 0 }}>
              {state.room.queue.map((q, i) => (
                <li key={q.id} style={{ ...row, fontWeight: i === 0 ? 700 : 400 }}>
                  {i === 0 ? '▶ ' : ''}{q.track.title} — {q.track.artistName}
                  <span style={{ color: 'var(--muted)', fontSize: 12, marginInlineStart: 8 }}>(بهخواهش {q.addedBy})</span>
                </li>
              ))}
              {state.room.queue.length === 0 && <li style={{ color: 'var(--muted)' }}>صف خالی است — از زیر اضافه کن</li>}
            </ol>
          </section>

          <section style={card}>
            <h2 style={h2}>افزودن به صف</h2>
            <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 4 }}>
              {catalog.slice(0, 20).map((t) => (
                <li key={t.id} style={row}>
                  {t.title} — <span style={{ color: 'var(--muted)' }}>{t.artistName}</span>
                  <button style={btnGhost} onClick={() => api('/api/v1/rooms/queue', { trackId: t.id })}>+</button>
                </li>
              ))}
            </ul>
          </section>

          {front && (
            <audio ref={audioRef} src={frontSrc ?? undefined} autoPlay onEnded={() => api('/api/v1/rooms/next')}
              onPlay={() => setMsg('')} controls style={{ position: 'fixed', bottom: 12, insetInline: 12, width: 'calc(100% - 24px)', zIndex: 10 }} />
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
