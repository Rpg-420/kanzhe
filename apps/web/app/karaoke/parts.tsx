'use client';

/**
 * Karaoke's three biggest sections, kept as children of the page so the page
 * owns all state and these components only render it. Splitting them also keeps
 * the 4×/second lyric position tick from re-rendering the picker and the take
 * list.
 */
import { formatDuration, type Track } from '@jamiomusic/core';
import { useLocale } from '../i18n';
import type { Recording, TimingReport } from './recorder';
import {
  btn, btnDanger, btnGhost, card, errorStyle, h2, input, label, linkBtn,
  muted, rowBetween, select,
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
  selectedId, filter, filtered, selectedTrack, catalog, onChoose, onFilter, onRetry,
}: {
  selectedId: string;
  filter: string;
  filtered: Track[];
  selectedTrack: Track | null;
  catalog: CatalogState;
  onChoose: (id: string) => void;
  onFilter: (value: string) => void;
  onRetry: () => void;
}) {
  const { t: tr } = useLocale();
  return (
    <section style={card}>
      <label htmlFor="karaoke-track" style={label}>{tr('karaokePickTrack')}</label>
      <select id="karaoke-track" value={selectedId} onChange={(e) => onChoose(e.target.value)} style={select}>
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
      />
      {catalog === 'loading' && <p style={muted}>{tr('loading')}</p>}
      {catalog === 'error' && (
        <p style={errorStyle} role="alert">
          {tr('errLoad')}{' '}
          <button style={linkBtn} onClick={onRetry}>{tr('retryAction')}</button>
        </p>
      )}
      {catalog === 'ok' && filtered.length === 0 && <p style={muted}>{tr('noResults')}</p>}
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
  return (
    <section style={card}>
      <h2 style={h2}>{tr('karaokeRecord')}</h2>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button style={{ ...btn, opacity: canStart ? 1 : 0.5 }} onClick={onStart} disabled={!canStart}>
          {recStatus === 'requesting' ? tr('karaokeRecordRequesting') : tr('karaokeRecordStart')}
        </button>
        <button
          style={{ ...btnDanger, opacity: recStatus === 'recording' ? 1 : 0.5 }}
          onClick={onStop}
          disabled={recStatus !== 'recording'}
        >
          ⏹ {tr('karaokeRecordStop')}
        </button>
        <button style={{ ...btnGhost, opacity: recording ? 1 : 0.5 }} onClick={onToggleTake} disabled={!recording}>
          {playingTake ? tr('karaokePauseRecording') : tr('karaokePlayRecording')}
        </button>
        {recording ? (
          <a style={{ ...btn, textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }} href={recording.url} download={recording.fileName}>
            ⬇ {tr('download')}
          </a>
        ) : (
          <button style={{ ...btnGhost, opacity: 0.5 }} disabled>{tr('download')}</button>
        )}
        <button style={{ ...btn, opacity: recording && !saving ? 1 : 0.5 }} onClick={onSave} disabled={!recording || saving}>
          {saving ? tr('karaokeSaving') : tr('save')}
        </button>
        <button
          style={{ ...btnGhost, opacity: recording || recStatus === 'ready' ? 1 : 0.5 }}
          onClick={onDiscard}
          disabled={!recording && recStatus !== 'ready'}
        >
          {tr('karaokeDiscard')}
        </button>
        <button style={btnGhost} onClick={onToggleTakes}>
          {takesOpen ? tr('karaokeHideTakes') : tr('karaokeShowTakes')}
        </button>
      </div>
      {recStatus === 'recording' && <p style={{ color: 'var(--accent)' }}>● {tr('karaokeRecording')}</p>}
      {recError && <p style={errorStyle} role="alert">{recError}</p>}
      {saveMessage && <p style={{ color: 'var(--accent)' }} role="status">{saveMessage}</p>}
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
    <section style={card}>
      <h2 style={h2}>{tr('karaokeMyTakes')}</h2>
      {status === 'loading' && <p style={muted}>{tr('loading')}</p>}
      {status === 'error' && <p style={errorStyle} role="alert">{takesError}</p>}
      {status === 'ok' && takes.length === 0 && <p style={muted}>{tr('karaokeTakesEmpty')}</p>}
      {takes.map((take) => {
        const title = tracks.find((track) => track.id === take.trackId);
        return (
          <div key={take.id} style={{ ...rowBetween, borderTop: '1px solid var(--border)', padding: '10px 0' }}>
            <div style={{ minWidth: 0 }}>
              <div dir="auto" style={{ fontWeight: 700 }}>
                {title ? `${title.title} — ${title.artistName}` : take.trackId}
              </div>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                {dateTime(take.createdAt)} · {formatDuration(take.durationMs / 1000, locale)}
                {take.timingScore !== null ? ` · ${tr('karaokeScore')}: ${num(take.timingScore)}/${num(100)}` : ''}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
              <button style={btnGhost} onClick={() => onDownload(take)}>{tr('download')}</button>
              <button style={btnDanger} onClick={() => onDelete(take)}>{tr('remove')}</button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
