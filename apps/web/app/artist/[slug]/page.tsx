'use client';

/** Artist page — avatar, all tracks, follow button, inline play. */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { formatDuration, type Track } from '@jamiomusic/core';
import { LocaleToggle, useLocale } from '../../i18n';
import { usePlayer } from '../../player';
import { api } from '../../api';

interface ArtistData {
  artist: { id: string; name: string; avatarUrl: string | null };
  tracks: Track[];
}

export default function ArtistPage({ params }: { params: Promise<{ slug: string }> }) {
  const player = usePlayer();
  const { locale, t: tr, num } = useLocale();
  const currentId = player.current?.id;
  const [slug, setSlug] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [data, setData] = useState<ArtistData | null>(null);
  const [following, setFollowing] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    setToken(localStorage.getItem('jm_token'));
  }, []);

  useEffect(() => { params.then((p) => setSlug(p.slug)); }, [params]);

  const load = useCallback(async () => {
    if (!slug) return;
    const bySlug = await api.get<ArtistData>(`/artists/by-slug/${encodeURIComponent(slug)}`);
    let d = bySlug.ok ? bySlug.data : null;
    if (!d) {
      const byId = await api.get<ArtistData>(`/artists/by-id/${encodeURIComponent(slug)}`);
      if (byId.ok) d = byId.data;
    }
    if (d) setData(d);
    if (token && d) {
      const f = await api.get<{ artists?: { id: string }[] }>('/follows');
      if (f.ok && f.data) {
        setFollowing((f.data.artists ?? []).some((a) => a.id === d!.artist.id));
      }
    }
  }, [slug, token]);

  useEffect(() => { load(); }, [load]);

  const toggleFollow = async () => {
    if (!data) return;
    if (!token) { setMsg(tr('followNeedsLogin')); return; }
    const res = following
      ? await api.del(`/artists/${data.artist.id}/follow`)
      : await api.post(`/artists/${data.artist.id}/follow`);
    if (res.ok) {
      setFollowing(!following);
      setMsg(following ? tr('artistUnfollowed') : tr('artistFollowedToast'));
    }
  };

  const play = (track: Track) => {
    if (!data) return;
    player.playTrack(track, data.tracks);
  };

  return (
    <main id="main" style={wrap}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        <LocaleToggle />
      </div>
      {data && (
        <header style={hero}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={data.artist.avatarUrl ?? '/icon.svg'} alt="" width={96} height={96} style={{ borderRadius: 20, objectFit: 'cover', background: 'var(--border)' }} />
          <div>
            <h1 style={{ margin: 0, fontSize: 30 }}>{data.artist.name}</h1>
            <p style={{ color: 'var(--muted)', margin: '6px 0' }}>{tr('artistTrackCount', { n: num(data.tracks.length) })}</p>
            <button
              onClick={toggleFollow}
              aria-pressed={following}
              style={following ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btn}
            >
              {following ? tr('followed') : `⭐ ${tr('followCta')}`}
            </button>
          </div>
        </header>
      )}
      {msg && <p style={msgStyle} role="status" aria-live="polite">{msg}</p>}

      {data && (
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
          {data.tracks.map((track) => (
            <li key={track.id} style={{ ...row, background: currentId === track.id ? 'var(--card)' : undefined }}>
              <button onClick={() => play(track)} style={{ ...inlineBtn, flex: 1, justifyContent: 'flex-start' }}>
                <span style={{ fontWeight: 600 }}>{track.title}</span>
                <span style={{ color: 'var(--muted)', fontSize: 13 }}>
                  {num(track.qualityBitrate)} kbps{track.duration ? ` · ${formatDuration(track.duration, locale)}` : ''}
                </span>
              </button>
            </li>
          ))}
          {data.tracks.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('artistNoTracks')}</li>}
        </ul>
      )}
      {!data && <p style={{ color: 'var(--muted)' }}>{tr('loading')}</p>}
    </main>
  );
}

const wrap: React.CSSProperties = { maxWidth: 760, marginInline: 'auto', padding: '36px 20px 120px' };
const hero: React.CSSProperties = { display: 'flex', gap: 18, alignItems: 'center', margin: '18px 0 24px' };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '8px 18px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '7px 14px', cursor: 'pointer', fontFamily: 'inherit' };
const row: React.CSSProperties = { display: 'flex', gap: 10, alignItems: 'center', padding: '8px 10px', borderRadius: 10 };
const inlineBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, fontFamily: 'inherit' };
const msgStyle: React.CSSProperties = { color: 'var(--accent)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
