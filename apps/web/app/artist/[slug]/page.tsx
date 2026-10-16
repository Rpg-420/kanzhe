'use client';

/** Artist page — avatar, all tracks, follow button, inline play. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Track } from '@jamiomusic/core';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';
const faNum = (n: number | string) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

export default function ArtistPage({ params }: { params: Promise<{ slug: string }> }) {
  const [slug, setSlug] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [data, setData] = useState<{ artist: { id: string; name: string; avatarUrl: string | null }; tracks: Track[] } | null>(null);
  const [following, setFollowing] = useState(false);
  const [current, setCurrent] = useState<Track | null>(null);
  const [msg, setMsg] = useState('');
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    setToken(localStorage.getItem('jm_token'));
  }, []);

  useEffect(() => { params.then((p) => setSlug(p.slug)); }, [params]);

  const load = useCallback(async () => {
    if (!slug) return;
    let d = await fetch(`${API}/api/v1/artists/by-slug/${encodeURIComponent(slug)}`).then((r) => (r.ok ? r.json() : null));
    if (!d) d = await fetch(`${API}/api/v1/artists/by-id/${encodeURIComponent(slug)}`).then((r) => (r.ok ? r.json() : null));
    if (d) setData(d);
    if (token && d) {
      const f = await fetch(`${API}/api/v1/follows`, { headers: { Authorization: `Bearer ${token}` } });
      if (f.ok) {
        const list = (await f.json()).artists ?? [];
        setFollowing(list.some((a: { id: string }) => a.id === d.artist.id));
      }
    }
  }, [slug, token]);

  useEffect(() => { load(); }, [load]);

  const toggleFollow = async () => {
    if (!data) return;
    if (!token) { setMsg('برای فالو وارد شو'); return; }
    const res = await fetch(`${API}/api/v1/artists/${data.artist.id}/follow`, { method: following ? 'DELETE' : 'POST', headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) { setFollowing(!following); setMsg(following ? 'آنفالو شد' : 'فالو شد — ریلیزها در پروفایلت میآید'); }
  };

  const play = (t: Track) => {
    setCurrent(t);
    fetch(`${API}/api/v1/tracks/${t.id}/plays`).catch(() => {});
  };

  return (
    <main style={wrap}>
      <a href="/" style={{ color: 'var(--accent)' }}>← پلیر</a>
      {data && (
        <header style={hero}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={data.artist.avatarUrl ?? '/icon.svg'} alt="" width={96} height={96} style={{ borderRadius: 20, objectFit: 'cover', background: 'var(--border)' }} />
          <div>
            <h1 style={{ margin: 0, fontSize: 30 }}>{data.artist.name}</h1>
            <p style={{ color: 'var(--muted)', margin: '6px 0' }}>{faNum(data.tracks.length)} ترانه در آرشیو</p>
            <button onClick={toggleFollow} style={following ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btn}>
              {following ? '✓ فالو شده' : '⭐ فالو'}
            </button>
          </div>
        </header>
      )}
      {msg && <p style={msgStyle}>{msg}</p>}

      {data && (
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
          {data.tracks.map((t) => (
            <li key={t.id} style={{ ...row, background: current?.id === t.id ? 'var(--card)' : undefined }}>
              <button onClick={() => play(t)} style={{ ...inlineBtn, flex: 1, justifyContent: 'flex-start' }}>
                <span style={{ fontWeight: 600 }}>{t.title}</span>
                <span style={{ color: 'var(--muted)', fontSize: 13 }}>{faNum(t.qualityBitrate)}kbps{t.duration ? ` · ${faNum(Math.floor(t.duration / 60))}:${faNum(String(t.duration % 60).padStart(2, '0'))}` : ''}</span>
              </button>
            </li>
          ))}
          {data.tracks.length === 0 && <li style={{ color: 'var(--muted)' }}>ترکه‌ای از این هنرمند در آرشیو نیست</li>}
        </ul>
      )}
      {!data && <p style={{ color: 'var(--muted)' }}>در حال بارگذاری…</p>}

      {current && (
        <div style={now}>
          <audio ref={audioRef} src={current.streamUrl} autoPlay controls
            onEnded={() => { const i = data!.tracks.findIndex((t) => t.id === current.id); const n = data!.tracks[(i + 1) % data!.tracks.length]; if (n) play(n); }}
            style={{ width: '100%' }} />
          <div style={{ fontWeight: 700, marginTop: 6 }}>{current.title} — {current.artistName}</div>
        </div>
      )}
    </main>
  );
}

const wrap: React.CSSProperties = { maxWidth: 760, marginInline: 'auto', padding: '36px 20px 120px' };
const hero: React.CSSProperties = { display: 'flex', gap: 18, alignItems: 'center', margin: '18px 0 24px' };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 18px', marginBottom: 14 };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '8px 18px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '7px 14px', cursor: 'pointer', fontFamily: 'inherit' };
const row: React.CSSProperties = { display: 'flex', gap: 10, alignItems: 'center', padding: '8px 10px', borderRadius: 10 };
const inlineBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, fontFamily: 'inherit' };
const msgStyle: React.CSSProperties = { color: 'var(--accent)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
const now: React.CSSProperties = { position: 'fixed', insetInline: 12, bottom: 12, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 12, zIndex: 10 };
