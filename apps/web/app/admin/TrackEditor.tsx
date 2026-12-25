'use client';

import { useState } from 'react';
import { lyricsPatch } from './track-edit-patch';
import { useLocale } from '../i18n';
import { api } from '../api';
import { IconCheck, IconClock } from '../components/Icons';
import { btnSolid, btnGhost as btnGhostToken, field } from '@kanzhe/ui';
import TrackTools, { type TrackMetaPatch, type ToolTrack } from './TrackTools';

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
  isrc?: string | null;
  gainDb?: number | null;
  peak?: number | null;
}

export default function TrackEditor({ t }: { t: T }) {
  const { t: tr } = useLocale();
  const [title, setTitle] = useState(t.title);
  const [artistName, setArtistName] = useState(t.artistName);
  const [albumTitle, setAlbumTitle] = useState(t.albumTitle ?? '');
  const [genre, setGenre] = useState(t.genre ?? '');
  const [releaseYear, setReleaseYear] = useState(t.releaseYear ? String(t.releaseYear) : '');
  const [cover, setCover] = useState(t.coverUrl ?? '');
  const [isrc, setIsrc] = useState(t.isrc ?? '');
  const [gainDb, setGainDb] = useState<number | null>(t.gainDb ?? null);
  const [peak, setPeak] = useState<number | null>(t.peak ?? null);
  const [lyrics, setLyrics] = useState(t.syncedLyrics ?? '');
  const [lyricsEdited, setLyricsEdited] = useState(false);
  const [showLyrics, setShowLyrics] = useState(false);
  const [featured, setFeatured] = useState(t.isFeatured);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [loadingLyrics, setLoadingLyrics] = useState(false);
  const [busyAction, setBusyAction] = useState('');

  const patch = async (body: Record<string, unknown>) => api.post(`/admin/tracks/${t.id}`, body);

  // Advanced tools (MusicBrainz, fingerprint, gain) write through their own
  // admin routes; mirror the server-confirmed fields back into the editor so
  // a later Save never overwrites them with stale local state.
  const applyMeta = (m: TrackMetaPatch) => {
    if (m.title !== undefined) setTitle(m.title);
    if (m.artistName !== undefined) setArtistName(m.artistName);
    if (m.albumTitle !== undefined) setAlbumTitle(m.albumTitle ?? '');
    if (m.genre !== undefined) setGenre(m.genre ?? '');
    if (m.releaseYear !== undefined) setReleaseYear(m.releaseYear ? String(m.releaseYear) : '');
    if (m.coverUrl !== undefined) setCover(m.coverUrl ?? '');
    if (m.isrc !== undefined) setIsrc(m.isrc ?? '');
    if (m.gainDb !== undefined) setGainDb(m.gainDb);
    if (m.peak !== undefined) setPeak(m.peak);
  };

  const fetchLyrics = async () => {
    if (busyAction) return;
    setBusyAction('lyrics');
    setLoadingLyrics(true);
    setError('');
    setSaved('');
    const res = await api.get<{ syncedLyrics: string | null; found?: boolean }>(`/tracks/${t.id}/lyrics`);
    setLoadingLyrics(false);
    setBusyAction('');
    if (res.ok && res.data) {
      if (res.data.syncedLyrics) {
        setLyrics(res.data.syncedLyrics);
        setLyricsEdited(true);
        setShowLyrics(true);
        // Fetched text lands in the editor only; it is persisted when the
        // operator presses Save, so never claim it was saved here.
        setSaved(tr('lyricsLoadedHint'));
      } else {
        setError(tr('lyricsMissing'));
      }
    } else {
      setError(res.error ?? tr('error'));
    }
  };

  const saveTrack = async () => {
    if (busyAction) return;
    const yearRaw = releaseYear.trim();
    if (yearRaw && !/^\d{4}$/.test(yearRaw)) {
      setSaved('');
      setError(tr('adminYearInvalid'));
      return;
    }
    const year = yearRaw ? Number(yearRaw) : null;
    if (year !== null && (year < 1000 || year > 2100)) {
      setSaved('');
      setError(tr('releaseYearInvalid'));
      return;
    }
    setBusyAction('save');
    const res = await patch({
      title,
      artistName,
      albumTitle: albumTitle.trim() || null,
      genre: genre.trim() || null,
      releaseYear: year,
      coverUrl: cover.trim() || null,
      isFeatured: featured,
      ...lyricsPatch(lyrics, lyricsEdited),
    });
    setBusyAction('');
    setError(res.ok ? '' : (res.error ?? tr('error')));
    setSaved(res.ok ? tr('save') : '');
  };

  const toggleFeatured = async () => {
    if (busyAction) return;
    setBusyAction('feature');
    const res = await patch({ isFeatured: !featured });
    setBusyAction('');
    if (res.ok) {
      setFeatured(!featured);
      setError('');
      setSaved(featured ? tr('unfeaturedState') : tr('featuredState'));
    } else {
      setSaved('');
      setError(res.error ?? tr('error'));
    }
  };

  const quarantineTrack = async () => {
    if (busyAction) return;
    if (!confirm(tr('quarantineConfirm', { title: t.title }))) return;
    setBusyAction('delete');
    const res = await api.post(`/admin/tracks/${t.id}/delete`);
    setBusyAction('');
    setError(res.ok ? '' : (res.error ?? tr('error')));
    setSaved(res.ok ? tr('quarantined') : '');
  };

  return (
    <div style={{ display: 'grid', gap: 8, borderBottom: '1px solid var(--border)', paddingBottom: 12 }}>
      <b>{title} · {artistName}</b>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 6 }}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} aria-label={tr('fieldTitle')} placeholder={tr('fieldTitle')} style={input} />
        <input value={artistName} onChange={(e) => setArtistName(e.target.value)} aria-label={tr('fieldArtist')} placeholder={tr('fieldArtist')} style={input} />
        <input value={albumTitle} onChange={(e) => setAlbumTitle(e.target.value)} aria-label={tr('fieldAlbum')} placeholder={tr('fieldAlbum')} style={input} />
        <input value={genre} onChange={(e) => setGenre(e.target.value)} aria-label={tr('fieldGenre')} placeholder={tr('fieldGenre')} style={input} />
        <input value={releaseYear} onChange={(e) => setReleaseYear(e.target.value)} aria-label={tr('fieldYear')} placeholder={tr('fieldYear')} dir="ltr" inputMode="numeric" maxLength={4} style={input} />
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <input value={cover} onChange={(e) => setCover(e.target.value)} aria-label={tr('fieldCover')} placeholder={tr('fieldCover')} dir="ltr" style={{ ...input, flex: 2, minWidth: 200 }} />
        <button type="button" style={btn} disabled={busyAction !== ''} data-busy={busyAction === 'save'} onClick={() => void saveTrack()}>{tr('save')}</button>
        <button type="button" style={btnGhost} disabled={busyAction !== ''} onClick={() => void toggleFeatured()}>{featured ? tr('unfeatureAction') : tr('featureAction')}</button>
        <button type="button" style={btnGhost} disabled={busyAction !== ''} onClick={() => setShowLyrics(!showLyrics)}>
          {tr('lyricsEditAction')}
        </button>
        <button type="button" style={btnGhost} disabled={busyAction !== '' || loadingLyrics} onClick={() => void fetchLyrics()}>
          {loadingLyrics ? '…' : tr('lyricsFetchAction')}
        </button>
        <button type="button" style={{ ...btnGhost, color: 'var(--danger-fg)' }} disabled={busyAction !== ''} onClick={() => void quarantineTrack()}>{tr('deleteAction')}</button>
        {saved && (
          <span role="status" style={{ color: 'var(--accent)', alignSelf: 'center', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <IconCheck size={14} /> {saved}
          </span>
        )}
        {error && <span role="alert" style={{ color: 'var(--danger-fg)', alignSelf: 'center' }} dir="auto">{error}</span>}
      </div>
      <TrackTools
        track={
          {
            id: t.id,
            title,
            artistName,
            albumTitle: albumTitle || null,
            genre: genre || null,
            releaseYear: releaseYear ? Number(releaseYear) : null,
            coverUrl: cover || null,
            isrc: isrc || null,
            gainDb,
            peak,
          } satisfies ToolTrack
        }
        onMeta={applyMeta}
      />
      {showLyrics && (
        <div style={{ display: 'grid', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <label style={{ fontSize: 12, color: 'var(--muted)' }}>{tr('adminLyricsLabel')}</label>
            <button
              type="button"
              style={{ ...btnGhost, fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}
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
                setLyricsEdited(true);
              }}
            >
              <IconClock size={13} /> {tr('adminAutoLrcTiming')}
            </button>
          </div>
          <textarea
            value={lyrics}
            onChange={(e) => { setLyrics(e.target.value); setLyricsEdited(true); }}
            aria-label={tr('adminLyricsLabel')}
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
