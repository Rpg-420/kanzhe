'use client';

import { useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { lyricsPatch } from './track-edit-patch';
import { useConfirm } from '../components/confirm-dialog';
import { useLocale } from '../i18n';
import { api } from '../api';
import { adminRequest } from './admin-fetch';
import { IconCheck, IconClock } from '../components/Icons';
import { btnSolid, btnGhost as btnGhostToken, field } from '@kanzhe/ui';
import TrackTools, { type TrackMetaPatch, type ToolTrack } from './TrackTools';
import RecordHistory from './RecordHistory';
import ContentNotes from './ContentNotes';
import { useAdmin } from './admin-context';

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
  streamUrl?: string | null;
  hiddenFromPublic?: boolean;
  hiddenReason?: string | null;
}

export default function TrackEditor({
  t,
  onSaved,
  onRemoved,
}: {
  t: T;
  onSaved?: (patch: Partial<T>) => void;
  onRemoved?: () => void;
}) {
  const { t: tr } = useLocale();
  const { confirm, dialog } = useConfirm();
  const { canRead } = useAdmin();
  const [title, setTitle] = useState(t.title);
  const [artistName, setArtistName] = useState(t.artistName);
  const [albumTitle, setAlbumTitle] = useState(t.albumTitle ?? '');
  const [genre, setGenre] = useState(t.genre ?? '');
  const [releaseYear, setReleaseYear] = useState(t.releaseYear ? String(t.releaseYear) : '');
  const [cover, setCover] = useState(t.coverUrl ?? '');
  const [isrc, setIsrc] = useState(t.isrc ?? '');
  const [isrcEdited, setIsrcEdited] = useState(false);
  const [gainDb, setGainDb] = useState<number | null>(t.gainDb ?? null);
  const [peak, setPeak] = useState<number | null>(t.peak ?? null);
  const [lyrics, setLyrics] = useState(t.syncedLyrics ?? '');
  const [lyricsEdited, setLyricsEdited] = useState(false);
  const [showLyrics, setShowLyrics] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [featured, setFeatured] = useState(t.isFeatured);
  const [hidden, setHidden] = useState(Boolean(t.hiddenFromPublic));
  const [hiddenReason, setHiddenReason] = useState(t.hiddenReason ?? '');
  const [approvalId, setApprovalId] = useState('');
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [loadingLyrics, setLoadingLyrics] = useState(false);
  const [busyAction, setBusyAction] = useState('');

  const patch = (body: Record<string, unknown>) =>
    adminRequest<{ track?: Partial<T> }>(`/admin/tracks/${t.id}`, { method: 'POST', body });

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
    if (m.isrc !== undefined) { setIsrc(m.isrc ?? ''); setIsrcEdited(false); }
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
    if (year !== null && (year < 1900 || year > 2100)) {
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
      hiddenFromPublic: hidden,
      hiddenReason: hidden ? (hiddenReason.trim() || null) : null,
      ...(isrcEdited ? { isrc: isrc.trim() || null } : {}),
      ...lyricsPatch(lyrics, lyricsEdited),
    });
    setBusyAction('');
    if (!res.ok) {
      setSaved('');
      setError(res.error ?? tr('error'));
      return;
    }
    const stored = res.data?.track;
    const nextTitle = stored?.title ?? title.trim();
    const nextArtist = stored?.artistName ?? artistName.trim();
    if (stored?.title !== undefined) setTitle(stored.title);
    if (stored?.artistName !== undefined) setArtistName(stored.artistName);
    if (stored?.albumTitle !== undefined) setAlbumTitle(stored.albumTitle ?? '');
    if (stored?.genre !== undefined) setGenre(stored.genre ?? '');
    if (stored?.releaseYear !== undefined) setReleaseYear(stored.releaseYear === null ? '' : String(stored.releaseYear));
    if (stored?.coverUrl !== undefined) setCover(stored.coverUrl ?? '');
    if (stored?.isrc !== undefined) setIsrc(stored.isrc ?? '');
    if (stored?.isFeatured !== undefined) setFeatured(stored.isFeatured);
    if (stored?.hiddenFromPublic !== undefined) setHidden(stored.hiddenFromPublic);
    if (stored?.hiddenReason !== undefined) setHiddenReason(stored.hiddenReason ?? '');
    if (stored?.syncedLyrics !== undefined) setLyrics(stored.syncedLyrics ?? '');
    setIsrcEdited(false);
    setLyricsEdited(false);
    setError('');
    setSaved(tr('adminSavedChanges'));
    onSaved?.({
      title: nextTitle,
      artistName: nextArtist,
      albumTitle: stored?.albumTitle !== undefined ? stored.albumTitle : (albumTitle.trim() || null),
      genre: stored?.genre !== undefined ? stored.genre : (genre.trim() || null),
      releaseYear: stored?.releaseYear !== undefined ? stored.releaseYear : year,
      coverUrl: stored?.coverUrl !== undefined ? stored.coverUrl : (cover.trim() || null),
      isFeatured: stored?.isFeatured ?? featured,
      hiddenFromPublic: stored?.hiddenFromPublic ?? hidden,
      hiddenReason: stored?.hiddenReason !== undefined ? stored.hiddenReason : (hidden ? (hiddenReason.trim() || null) : null),
      isrc: stored?.isrc !== undefined ? stored.isrc : (isrcEdited ? (isrc.trim() || null) : (t.isrc ?? null)),
    });
  };

  const toggleFeatured = async () => {
    if (busyAction) return;
    setBusyAction('feature');
    const res = await patch({ isFeatured: !featured });
    setBusyAction('');
    if (res.ok) {
      const nextFeatured = res.data?.track?.isFeatured ?? !featured;
      setFeatured(nextFeatured);
      onSaved?.({ isFeatured: nextFeatured });
      setError('');
      setSaved(nextFeatured ? tr('featuredState') : tr('unfeaturedState'));
    } else {
      setSaved('');
      setError(res.error ?? tr('error'));
    }
  };

  const toggleHidden = async () => {
    if (busyAction) return;
    const nextHidden = !hidden;
    setBusyAction('visibility');
    const res = await patch({
      hiddenFromPublic: nextHidden,
      hiddenReason: nextHidden ? (hiddenReason.trim() || null) : null,
    });
    setBusyAction('');
    if (!res.ok) {
      setSaved('');
      setError(res.error ?? tr('error'));
      return;
    }
    const stored = res.data?.track;
    const nextHiddenValue = stored?.hiddenFromPublic ?? nextHidden;
    const nextReason = stored?.hiddenReason !== undefined ? (stored.hiddenReason ?? '') : (nextHidden ? hiddenReason.trim() : '');
    setHidden(nextHiddenValue);
    setHiddenReason(nextReason);
    onSaved?.({ hiddenFromPublic: nextHiddenValue, hiddenReason: nextReason || null });
    setError('');
    setSaved(tr('adminHiddenSaved'));
  };

  const quarantineTrack = async () => {
    if (busyAction) return;
    if (!(await confirm(tr('quarantineConfirm', { title })))) return;
    setBusyAction('delete');
    const res = await adminRequest<{ requiresApproval?: boolean; approvalId?: string }>(
      `/admin/tracks/${t.id}/delete`,
      { method: 'POST', body: approvalId ? { approvalId } : {} },
    );
    setBusyAction('');
    if (res.ok && res.data?.requiresApproval) {
      const proposedId = res.data.approvalId ?? '';
      if (!proposedId) {
        setSaved('');
        setError(tr('error'));
        return;
      }
      setApprovalId(proposedId);
      setError('');
      setSaved(tr('adminApprovalPendingHint'));
      return;
    }
    setError(res.ok ? '' : (res.error ?? tr('error')));
    setSaved(res.ok ? tr('quarantined') : '');
    if (res.ok) {
      setApprovalId('');
      onRemoved?.();
    }
  };

  return (
    <div style={{ display: 'grid', gap: 8, borderBottom: '1px solid var(--border)', paddingBottom: 12 }}>
      {dialog}
      <b>
        {title} · {artistName}
        {hidden && (
          <span style={{ marginInlineStart: 8, fontSize: 11.5, fontWeight: 600, color: 'var(--warning)' }}>
            {tr('adminHiddenBadge')}
          </span>
        )}
      </b>
      {(t.streamUrl || /^https?:\/\//.test(cover.trim())) && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          {t.streamUrl && (
            <div style={{ display: 'grid', gap: 2 }}>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>{tr('adminPreviewAudio')}</span>
              <audio controls preload="none" src={t.streamUrl} style={{ height: 32, maxWidth: 280 }} />
            </div>
          )}
          {/^https?:\/\//.test(cover.trim()) && (
            <div style={{ display: 'grid', gap: 2 }}>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>{tr('adminPreviewCover')}</span>
              <Image
                src={cover.trim()}
                alt={tr('adminPreviewCover')}
                width={56}
                height={56}
                unoptimized
                style={{ borderRadius: 8, objectFit: 'cover', background: 'var(--border)' }}
              />
            </div>
          )}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 6 }}>
        <input name="title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label={tr('fieldTitle')} placeholder={tr('fieldTitle')} style={input} />
        <input name="artistName" value={artistName} onChange={(e) => setArtistName(e.target.value)} aria-label={tr('fieldArtist')} placeholder={tr('fieldArtist')} style={input} />
        <input name="albumTitle" value={albumTitle} onChange={(e) => setAlbumTitle(e.target.value)} aria-label={tr('fieldAlbum')} placeholder={tr('fieldAlbum')} style={input} />
        <input name="genre" value={genre} onChange={(e) => setGenre(e.target.value)} aria-label={tr('fieldGenre')} placeholder={tr('fieldGenre')} style={input} />
        <input name="releaseYear" value={releaseYear} onChange={(e) => setReleaseYear(e.target.value)} aria-label={tr('fieldYear')} placeholder={tr('fieldYear')} dir="ltr" inputMode="numeric" maxLength={4} style={input} />
        <input name="isrc" value={isrc} onChange={(e) => { setIsrc(e.target.value); setIsrcEdited(true); }} aria-label={tr('adminIsrcField')} placeholder={tr('adminIsrcField')} dir="ltr" maxLength={12} style={input} />
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <input name="coverUrl" value={cover} onChange={(e) => setCover(e.target.value)} aria-label={tr('fieldCover')} placeholder={tr('fieldCover')} dir="ltr" style={{ ...input, flex: 2, minWidth: 200 }} />
        <button type="button" style={btn} disabled={busyAction !== ''} data-busy={busyAction === 'save'} onClick={() => void saveTrack()}>{tr('save')}</button>
        <button type="button" style={btnGhost} disabled={busyAction !== ''} onClick={() => void toggleFeatured()}>{featured ? tr('unfeatureAction') : tr('featureAction')}</button>
        <button type="button" style={btnGhost} disabled={busyAction !== ''} onClick={() => void toggleHidden()}>
          {hidden ? tr('adminUnhideAction') : tr('adminHideAction')}
        </button>
        <button type="button" style={btnGhost} disabled={busyAction !== ''} onClick={() => setShowLyrics(!showLyrics)}>
          {tr('lyricsEditAction')}
        </button>
        <button type="button" style={btnGhost} disabled={busyAction !== '' || loadingLyrics} onClick={() => void fetchLyrics()}>
          {loadingLyrics ? '…' : tr('lyricsFetchAction')}
        </button>
        <button type="button" style={{ ...btnGhost, color: 'var(--danger-fg)' }} disabled={busyAction !== ''} onClick={() => void quarantineTrack()}>
          {approvalId ? tr('retryAction') : tr('deleteAction')}
        </button>
        {canRead('audit') && (
          <button type="button" style={btnGhost} aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)}>
            {showHistory ? tr('adminRecordHistoryHide') : tr('adminRecordHistory')}
          </button>
        )}
        {approvalId && (
          <Link href={`/admin/approvals?id=${encodeURIComponent(approvalId)}`} style={{ ...btnGhost, textDecoration: 'none' }}>
            {tr('adminApprovalOpen')}
          </Link>
        )}
        {saved && (
          <span role="status" style={{ color: 'var(--accent)', alignSelf: 'center', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <IconCheck size={14} /> {saved}
          </span>
        )}
        {error && <span role="alert" style={{ color: 'var(--danger-fg)', alignSelf: 'center' }} dir="auto">{error}</span>}
      </div>
      {showHistory && canRead('audit') && (
        <div style={{ marginTop: 4 }}>
          <RecordHistory targetType="track" targetId={t.id} />
        </div>
      )}
      {canRead('tracks') && <ContentNotes targetType="track" targetId={t.id} />}
      {hidden && (
        <input
          name="hiddenReason"
          value={hiddenReason}
          onChange={(e) => setHiddenReason(e.target.value)}
          aria-label={tr('adminHiddenReasonLabel')}
          placeholder={tr('adminHiddenReasonPlaceholder')}
          maxLength={500}
          style={{ ...input, maxWidth: 420 }}
        />
      )}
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
            name="syncedLyrics"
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
