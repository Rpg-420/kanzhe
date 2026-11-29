'use client';

import { useState } from 'react';
import { useLocale } from '../i18n';
import { api } from '../api';
import { btnSolid, btnGhost as btnGhostToken, field } from '@jamiomusic/ui';

interface T {
  id: string;
  title: string;
  artistName: string;
  coverUrl: string | null;
  isFeatured: boolean;
  albumTitle?: string | null;
  genre?: string | null;
  releaseYear?: number | null;
  syncedLyrics?: string | null;
}

export default function TrackEditor({ t }: { t: T }) {
  const { t: tr } = useLocale();
  const [title, setTitle] = useState(t.title);
  const [artistName, setArtistName] = useState(t.artistName);
  const [albumTitle, setAlbumTitle] = useState(t.albumTitle ?? '');
  const [genre, setGenre] = useState(t.genre ?? '');
  const [releaseYear, setReleaseYear] = useState(t.releaseYear ? String(t.releaseYear) : '');
  const [cover, setCover] = useState(t.coverUrl ?? '');
  const [lyrics, setLyrics] = useState(t.syncedLyrics ?? '');
  const [showLyrics, setShowLyrics] = useState(false);
  const [featured, setFeatured] = useState(t.isFeatured);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [loadingLyrics, setLoadingLyrics] = useState(false);

  const patch = async (body: Record<string, unknown>) => api.post(`/admin/tracks/${t.id}`, body);

  const fetchLyrics = async () => {
    setLoadingLyrics(true);
    setError('');
    const res = await api.get<{ syncedLyrics: string | null; found?: boolean }>(`/tracks/${t.id}/lyrics`);
    setLoadingLyrics(false);
    if (res.ok && res.data) {
      if (res.data.syncedLyrics) {
        setLyrics(res.data.syncedLyrics);
        setShowLyrics(true);
        setSaved(`${tr('save')} ✓`);
      } else {
        setError(tr('lyricsMissing'));
      }
    } else {
      setError(res.error ?? tr('error'));
    }
  };

  return (
    <div style={{ display: 'grid', gap: 8, borderBottom: '1px solid var(--border)', paddingBottom: 12 }}>
      <b>{title} — {artistName}</b>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 6 }}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} aria-label={tr('fieldTitle')} placeholder={tr('fieldTitle')} style={input} />
        <input value={artistName} onChange={(e) => setArtistName(e.target.value)} aria-label={tr('fieldArtist')} placeholder={tr('fieldArtist')} style={input} />
        <input value={albumTitle} onChange={(e) => setAlbumTitle(e.target.value)} aria-label={tr('fieldAlbum')} placeholder={tr('fieldAlbum')} style={input} />
        <input value={genre} onChange={(e) => setGenre(e.target.value)} aria-label={tr('fieldGenre')} placeholder={tr('fieldGenre')} style={input} />
        <input value={releaseYear} onChange={(e) => setReleaseYear(e.target.value)} aria-label={tr('fieldYear')} placeholder={tr('fieldYear')} dir="ltr" style={input} />
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <input value={cover} onChange={(e) => setCover(e.target.value)} aria-label={tr('fieldCover')} placeholder={tr('fieldCover')} dir="ltr" style={{ ...input, flex: 2, minWidth: 200 }} />
        <button style={btn} onClick={async () => {
          const res = await patch({
            title,
            artistName,
            albumTitle: albumTitle.trim() || null,
            genre: genre.trim() || null,
            releaseYear: releaseYear.trim() ? Number(releaseYear) : null,
            coverUrl: cover.trim() || null,
            isFeatured: featured,
            syncedLyrics: lyrics.trim() || null,
          });
          setError(res.ok ? '' : (res.error ?? tr('error')));
          setSaved(res.ok ? `${tr('save')} ✓` : '');
        }}>{tr('save')}</button>
        <button style={btnGhost} onClick={async () => {
          const res = await patch({ isFeatured: !featured });
          if (res.ok) {
            setFeatured(!featured);
            setError('');
            setSaved(featured ? tr('unfeaturedState') : tr('featuredState'));
          } else {
            setSaved('');
            setError(res.error ?? tr('error'));
          }
        }}>{featured ? tr('unfeatureAction') : tr('featureAction')}</button>
        <button style={btnGhost} onClick={() => setShowLyrics(!showLyrics)}>
          {tr('lyricsEditAction')}
        </button>
        <button style={btnGhost} disabled={loadingLyrics} onClick={fetchLyrics}>
          {loadingLyrics ? '…' : tr('lyricsFetchAction')}
        </button>
        <button style={{ ...btnGhost, color: 'var(--danger-fg)' }} onClick={async () => {
          if (!confirm(tr('quarantineConfirm', { title: t.title }))) return;
          const res = await api.post(`/admin/tracks/${t.id}/delete`);
          setError(res.ok ? '' : (res.error ?? tr('error')));
          setSaved(res.ok ? tr('quarantined') : '');
        }}>{tr('deleteAction')}</button>
        {saved && <span role="status" style={{ color: 'var(--accent)', alignSelf: 'center' }}>{saved}</span>}
        {error && <span role="alert" style={{ color: 'var(--danger-fg)', alignSelf: 'center' }} dir="auto">{error}</span>}
      </div>
      {showLyrics && (
        <div style={{ display: 'grid', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <label style={{ fontSize: 12, color: 'var(--muted)' }}>LRC / Plain Lyrics:</label>
            <button
              type="button"
              style={{ ...btnGhost, fontSize: 11 }}
              onClick={() => {
                const lines = lyrics.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
                const stamped = lines.map((line, i) => {
                  if (/^\[\d{2}:\d{2}/.test(line)) return line;
                  const sec = i * 4;
                  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
                  const ss = String(sec % 60).padStart(2, '0');
                  return `[${mm}:${ss}.00] ${line}`;
                });
                setLyrics(stamped.join('\n'));
              }}
            >
              ⏱ زمان‌بندی خودکار LRC
            </button>
          </div>
          <textarea
            value={lyrics}
            onChange={(e) => setLyrics(e.target.value)}
            rows={6}
            dir="auto"
            style={{ ...field, width: '100%', fontFamily: 'monospace', fontSize: 12, resize: 'vertical' }}
            placeholder="[00:01.00] ..."
          />
        </div>
      )}
    </div>
  );
}

const input: React.CSSProperties = { ...field, padding: '6px 10px' };
const btn: React.CSSProperties = { ...btnSolid, padding: '6px 14px' };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '5px 10px' };
