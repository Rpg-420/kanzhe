'use client';

/**
 * Karaoke's three biggest sections, kept as children of the page so the page
 * owns all state and these components only render it. Splitting them also keeps
 * the 4×/second lyric position tick from re-rendering the picker and the take
 * list.
 */
import { useEffect, useState } from 'react';
import { formatDuration, type Track } from '@jamiomusic/core';
import { useLocale } from '../i18n';
import { IconDownload } from '../components/Icons';
import type { Recording, TimingReport } from './recorder';
import {
  btn, btnDanger, btnGhost, card, errorStyle, h2, input, label, linkBtn,
  muted, select,
} from './ui';

/** One saved take as returned by GET /karaoke/takes (never carries ownerId). */
export interface SavedTake {
  id: string;
  trackId: string;
  mimeType: string;
  durationMs: number;
  lyricHash: string;
  timingScore: number | null;
  bytes: number;
  createdAt: string;
  downloadUrl: string;
}

export type CatalogState = 'loading' | 'ok' | 'error';
export type RecStatus = 'idle' | 'requesting' | 'recording' | 'stopping' | 'ready';

export function CatalogPicker({
  selectedId, filter, filtered, selectedTrack, catalog, loadedCount, total, loadingMore, moreError,
  onChoose, onFilter, onRetry, onLoadMore,
}: {
  selectedId: string;
  filter: string;
  filtered: Track[];
  selectedTrack: Track | null;
  catalog: CatalogState;
  loadedCount: number;
  total: number | null;
  loadingMore: boolean;
  moreError: string;
  onChoose: (id: string) => void;
  onFilter: (value: string) => void;
  onRetry: () => void;
  onLoadMore: () => void;
}) {
  const { t: tr } = useLocale();
  return (
    <section style={card} className="jm-karaoke-focus-ring">
      <label htmlFor="karaoke-track" style={label}>{tr('karaokePickTrack')}</label>
      <select id="karaoke-track" value={selectedId} onChange={(e) => onChoose(e.target.value)} style={select} className="jm-karaoke-focus-ring">
        <option value="">{tr('karaokePickTrack')}</option>
        {selectedTrack && !filtered.some((track) => track.id === selectedTrack.id) && (
          <option value={selectedTrack.id}>{selectedTrack.title} — {selectedTrack.artistName}</option>
        )}
        {filtered.map((track) => (
          <option key={track.id} value={track.id}>{track.title} — {track.artistName}</option>
        ))}
      </select>
      <input
        value={filter}
        onChange={(e) => onFilter(e.target.value)}
        placeholder={tr('searchPlaceholder')}
        aria-label={tr('searchPlaceholder')}
        autoComplete="off"
        style={input}
        className="jm-karaoke-focus-ring"
      />
      {catalog === 'loading' && (
        <div style={{ display: 'grid', gap: 8, marginTop: 10 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 16, width: '55%' }} />
          <div className="jm-skeleton" style={{ height: 44 }} />
        </div>
      )}
      {catalog === 'error' && (
        <p style={errorStyle} role="alert">
          {tr('errLoad')}{' '}
          <button style={linkBtn} onClick={onRetry}>{tr('retryAction')}</button>
        </p>
      )}
      {catalog === 'ok' && filtered.length === 0 && <p style={muted}>{tr('noResults')}</p>}
      {catalog === 'ok' && total !== null && total > loadedCount && (
        <div style={{ marginTop: 10 }}>
          <button type="button" style={linkBtn} onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? tr('loading') : tr('loadMore')}
          </button>
          {moreError && <p style={errorStyle} role="alert">{moreError}</p>}
        </div>
      )}
    </section>
  );
}

export function RecorderControls({
  recStatus, canStart, recording, playingTake, saving, takesOpen, recError, saveMessage, score,
  onStart, onStop, onToggleTake, onSave, onDiscard, onToggleTakes,
}: {
  recStatus: RecStatus;
  canStart: boolean;
  recording: Recording | null;
  playingTake: boolean;
  saving: boolean;
  takesOpen: boolean;
  recError: string;
  saveMessage: string;
  score: TimingReport | null;
  onStart: () => void;
  onStop: () => void;
  onToggleTake: () => void;
  onSave: () => void;
  onDiscard: () => void;
  onToggleTakes: () => void;
}) {
  const { locale, t: tr, num } = useLocale();
  const isRecording = recStatus === 'recording';
  const isReady = recStatus === 'ready';
  // While capturing there is no finished Recording yet (recording stays null),
  // so the live elapsed clock has to tick on its own.
  const [elapsedMs, setElapsedMs] = useState(0);
  useEffect(() => {
    if (!isRecording) {
      setElapsedMs(0);
      return;
    }
    const started = Date.now();
    const id = window.setInterval(() => setElapsedMs(Date.now() - started), 250);
    return () => window.clearInterval(id);
  }, [isRecording]);
  return (
    <section style={card} className="jm-karaoke-focus-ring">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h2 style={h2}>{tr('karaokeRecord')}</h2>
          <span className={`jm-karaoke-record-chip jm-karaoke-record-chip--${recStatus}`}>
            <span className="jm-karaoke-record-dot" aria-hidden="true" />
            {recStatus === 'recording' && tr('karaokeRecording')}
            {recStatus === 'ready' && (locale === 'fa' ? 'آماده' : 'Ready')}
            {recStatus === 'idle' && (locale === 'fa' ? 'بسته' : 'Idle')}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {isRecording && (
            <span className="jm-karaoke-timer" aria-label={tr('karaokeDuration')}>
              {formatDuration(elapsedMs / 1000, locale)}
            </span>
          )}
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button style={{ ...btn, opacity: canStart ? 1 : 0.5 }} onClick={onStart} disabled={!canStart} className="jm-karaoke-focus-ring">
          {recStatus === 'requesting' ? tr('karaokeRecordRequesting') : tr('karaokeRecordStart')}
        </button>
        <button
          style={{ ...btnDanger, opacity: isRecording ? 1 : 0.5 }}
          onClick={onStop}
          disabled={!isRecording}
          className="jm-karaoke-focus-ring"
        >
          <span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, background: 'currentColor', borderRadius: 2, marginInlineEnd: 4 }} />
          {tr('karaokeRecordStop')}
        </button>
        <button style={{ ...btnGhost, opacity: recording ? 1 : 0.5 }} onClick={onToggleTake} disabled={!recording} className="jm-karaoke-focus-ring">
          {playingTake ? tr('karaokePauseRecording') : tr('karaokePlayRecording')}
        </button>
        {recording ? (
          <a style={{ ...btn, textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }} href={recording.url} download={recording.fileName} className="jm-karaoke-focus-ring">
            <IconDownload size={16} /> {tr('download')}
          </a>
        ) : (
          <button style={{ ...btnGhost, opacity: 0.5 }} disabled>{tr('download')}</button>
        )}
        <button style={{ ...btn, opacity: recording && !saving ? 1 : 0.5 }} onClick={onSave} disabled={!recording || saving} className="jm-karaoke-focus-ring">
          {saving ? tr('karaokeSaving') : tr('save')}
        </button>
        <button
          style={{ ...btnGhost, opacity: recording || isReady ? 1 : 0.5 }}
          onClick={onDiscard}
          disabled={!recording && !isReady}
          className="jm-karaoke-focus-ring"
        >
          {tr('karaokeDiscard')}
        </button>
        <button style={btnGhost} onClick={onToggleTakes} className="jm-karaoke-focus-ring">
          {takesOpen ? tr('karaokeHideTakes') : tr('karaokeShowTakes')}
        </button>
      </div>
      {recError && <p style={errorStyle} role="alert">{recError}</p>}
      {saveMessage && <p style={{ color: 'var(--accent-text)' }} role="status">{saveMessage}</p>}
      {recording ? (
        <p style={muted}>
          {tr('karaokeDuration')}: {formatDuration(recording.durationMs / 1000, locale)} · {recording.mimeType} · {recording.fileName}
        </p>
      ) : (
        <p style={muted}>{tr('karaokeNoRecording')}</p>
      )}
      {score ? (
        <p style={muted}>
          {tr('karaokeScore')}: {num(score.score)}/{num(100)} · {tr('karaokeScoreDetail', { hits: num(score.hits), expected: num(score.expected), error: num(score.meanAbsErrorMs) })}
        </p>
      ) : (
        !recording && <p style={muted}>{tr('karaokeNoScore')}</p>
      )}
      <p style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('karaokeRecordedNote')}</p>
    </section>
  );
}

export function SavedTakes({
  takes, tracks, status, error: takesError, onDownload, onDelete,
}: {
  takes: SavedTake[];
  tracks: Track[];
  status: 'idle' | 'loading' | 'ok' | 'error';
  error: string;
  onDownload: (take: SavedTake) => void;
  onDelete: (take: SavedTake) => void;
}) {
  const { locale, t: tr, num, dateTime } = useLocale();
  return (
    <section style={card} className="jm-karaoke-focus-ring">
      <h2 style={h2}>{tr('karaokeMyTakes')}</h2>
      {status === 'loading' && <p style={muted}>{tr('loading')}</p>}
      {status === 'error' && <p style={errorStyle} role="alert">{takesError}</p>}
      {status === 'ok' && takes.length === 0 && <p style={muted}>{tr('karaokeTakesEmpty')}</p>}
      {takes.map((take) => {
        const title = tracks.find((track) => track.id === take.trackId);
        return (
          <div key={take.id} className="jm-karaoke-take-row">
            <div className="jm-karaoke-take-info">
              <div dir="auto" className="jm-karaoke-take-title">
                {title ? `${title.title} — ${title.artistName}` : take.trackId}
              </div>
              <div className="jm-karaoke-take-meta">
                {dateTime(take.createdAt)} · {formatDuration(take.durationMs / 1000, locale)}
                {take.timingScore !== null ? ` · ${tr('karaokeScore')}: ${num(take.timingScore)}/${num(100)}` : ''}
              </div>
            </div>
            <div className="jm-karaoke-take-actions">
              <button style={btnGhost} onClick={() => onDownload(take)} className="jm-karaoke-focus-ring">{tr('download')}</button>
              <button style={btnDanger} onClick={() => onDelete(take)} className="jm-karaoke-focus-ring">{tr('remove')}</button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
