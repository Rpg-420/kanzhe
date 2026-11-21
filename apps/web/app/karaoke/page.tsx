'use client';

/**
 * Karaoke — choose a real catalogue track, read its synced lyrics from the API,
 * and record a vocal take with MediaRecorder. The highlighted line follows the
 * backing track's real playhead via the app's shared player; every lyric cue is
 * parsed by @jamiomusic/core (parseLrc/activeLrcIndex/activeLrcWord).
 *
 * No lyrics are invented: a missing `syncedLyrics` is reported as missing, and
 * plain text without time tags is shown as unsynchronised. A take can now be
 * saved to the server (session only), where it is stored under `.karaoke/`
 * with an owner check on every read/download/delete. The local object URL is
 * still used for instant playback before saving.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  activeLrcIndex,
  activeLrcWord,
  formatDuration,
  parseLrc,
  type LrcLine,
  type Track,
} from '@jamiomusic/core';
import { api, API, authHeaders } from '../api';
import { usePlayer, usePlayerPosition } from '../player';
import { LocaleToggle, useLocale } from '../i18n';
import {
  MicRecorder,
  MicError,
  blobToBase64,
  describeMicError,
  hashLyrics,
  timingScore,
  type LineChange,
  type Recording,
  type TimingReport,
} from './recorder';

// Feature-specific bilingual fallbacks; shared labels use the message catalog.
const fa = {
  intro: 'آهنگی انتخاب کن، متن همزمان را دنبال کن و صدایت را ضبط و دانلود کن.',
  pickTrack: 'انتخاب آهنگ',
  chooseFirst: 'ابتدا یک آهنگ انتخاب کن.',
  notTimed: 'متن این آهنگ دارای زمانبندی نیست، بنابراین همزمان با پخش برجسته نمی شود:',
  backingPlay: 'پخش آهنگ همراه',
  backingPause: 'توقف آهنگ همراه',
  record: 'ضبط صدا',
  recordStart: 'شروع ضبط',
  recordRequesting: 'در حال آماده سازی میکروفن…',
  recordStop: 'توقف ضبط',
  recording: 'در حال ضبط…',
  playRecording: 'پخش ضبط',
  pauseRecording: 'توقف پخش ضبط',
  discard: 'پاک کردن ضبط',
  noRecording: 'هنوز ضبطی نداری.',
  emptyRecording: 'هیچ صدایی ضبط نشد. میکروفن را بررسی کن.',
  playbackFailed: 'پخش ضبط امکان پذیر نبود.',
  duration: 'مدت ضبط',
  recordedNote: 'ضبط‌های ذخیرهشده روی سرور نگهداری می‌شوند و فقط حساب تو می‌تواند آنها را ببیند.',
  saving: 'در حال ذخیره…',
  saved: 'ضبط ذخیره شد.',
  saveFailed: 'ذخیره ضبط ناموفق بود. وارد حساب شو و دوباره تلاش کن.',
  loginToSave: 'برای ذخیره ضبط ابتدا وارد حساب شو.',
  score: 'امتیاز زمانبندی',
  scoreDetail: 'خطوط: %hits از %expected · میانگین خطا: %error میلی ثانیه',
  noScore: 'برای محاسبه امتیاز زمانبندی، متن همزمان لازم است.',
  myTakes: 'ضبط های من',
  showTakes: 'نمایش ضبط های من',
  hideTakes: 'پنهان کردن ضبط ها',
  takesEmpty: 'هنوز ضبط ذخیره شده ای نداری.',
  removeFailed: 'حذف ضبط ناموفق بود.',
} as const;

const en: Record<keyof typeof fa, string> = {
  intro: 'Choose a track, follow its synced lyrics, then record and download your vocal take.',
  pickTrack: 'Choose a track',
  chooseFirst: 'Choose a track first.',
  notTimed: 'These lyrics have no timing tags, so they will not be highlighted with playback:',
  backingPlay: 'Play backing track',
  backingPause: 'Pause backing track',
  record: 'Record vocals',
  recordStart: 'Start recording',
  recordRequesting: 'Preparing microphone…',
  recordStop: 'Stop recording',
  recording: 'Recording…',
  playRecording: 'Play recording',
  pauseRecording: 'Pause recording',
  discard: 'Discard recording',
  noRecording: 'You have not recorded anything yet.',
  emptyRecording: 'No audio was recorded. Check your microphone.',
  playbackFailed: 'Could not play the recording.',
  duration: 'Recording duration',
  recordedNote: 'Saved recordings are stored on the server and visible only to your account.',
  saving: 'Saving…',
  saved: 'Recording saved.',
  saveFailed: 'Could not save the recording. Sign in and try again.',
  loginToSave: 'Sign in to save recordings.',
  score: 'Timing score',
  scoreDetail: 'Lines: %hits of %expected · mean error: %error ms',
  noScore: 'Synced lyrics are required to calculate a timing score.',
  myTakes: 'My recordings',
  showTakes: 'Show my recordings',
  hideTakes: 'Hide recordings',
  takesEmpty: 'You have no saved recordings yet.',
  removeFailed: 'Could not delete the recording.',
};

/** One saved take as returned by GET /karaoke/takes (never carries ownerId). */
interface SavedTake {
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

type CatalogState = 'loading' | 'ok' | 'error';
type LyricStatus = 'idle' | 'loading' | 'ok' | 'missing' | 'error';
type RecStatus = 'idle' | 'requesting' | 'recording' | 'stopping' | 'ready';

export default function KaraokePage() {
  const { locale, t: tr, num, dateTime } = useLocale();
  const s = locale === 'fa' ? fa : en;
  const [catalog, setCatalog] = useState<CatalogState>('loading');
  const [tracks, setTracks] = useState<Track[]>([]);
  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [lyricStatus, setLyricStatus] = useState<LyricStatus>('idle');
  const [rawLyrics, setRawLyrics] = useState<string | null>(null);
  const [recStatus, setRecStatus] = useState<RecStatus>('idle');
  const [recording, setRecording] = useState<Recording | null>(null);
  const [recError, setRecError] = useState('');
  const [playingTake, setPlayingTake] = useState(false);
  const [score, setScore] = useState<TimingReport | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [takes, setTakes] = useState<SavedTake[]>([]);
  const [takesOpen, setTakesOpen] = useState(false);
  const [takesStatus, setTakesStatus] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [takesError, setTakesError] = useState('');

  const recorderRef = useRef<MicRecorder | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const changesRef = useRef<LineChange[]>([]);
  const recStartRef = useRef(0);
  const songStartMsRef = useRef(0);
  const positionRef = useRef(0);
  const activeLineRef = useRef(-1);
  const recStatusRef = useRef<RecStatus>('idle');
  recStatusRef.current = recStatus;
  const player = usePlayer();
  const playerRef = useRef(player);
  playerRef.current = player;

  /** Page-level callbacks stay stable so LyricStage's position effects don't churn. */
  const trackPosition = useCallback((value: number) => { positionRef.current = value; }, []);
  const recordActiveLine = useCallback((index: number) => {
    if (index < 0) return;
    activeLineRef.current = index;
    if (recStatusRef.current !== 'recording' || !recStartRef.current) return;
    const last = changesRef.current[changesRef.current.length - 1];
    if (last && last.lineIndex === index) return;
    const atMs = Math.max(0, Date.now() - recStartRef.current + songStartMsRef.current);
    changesRef.current.push({ lineIndex: index, atMs });
  }, []);

  const loadTakes = useCallback(async () => {
    setTakesStatus('loading');
    const res = await api.get<{ takes: SavedTake[] }>('/karaoke/takes');
    if (res.ok && res.data) {
      setTakes(res.data.takes ?? []);
      setTakesStatus('ok');
    } else {
      setTakesStatus('error');
      setTakesError(res.status === 401 ? s.loginToSave : tr('errLoad'));
    }
  }, [s, tr]);

  const getRecorder = useCallback((): MicRecorder => {
    if (!recorderRef.current) recorderRef.current = new MicRecorder();
    return recorderRef.current;
  }, []);

  const loadTracks = useCallback(async () => {
    setCatalog('loading');
    // Public endpoint; the shared client adds /api/v1 and handles retries.
    const res = await api.get<{ tracks: Track[] }>('/tracks', { limit: 100 });
    if (res.ok && res.data) {
      setTracks(res.data.tracks ?? []);
      setCatalog('ok');
    } else {
      setCatalog('error');
    }
  }, []);

  useEffect(() => {
    void loadTracks();
  }, [loadTracks]);

  // One hidden element plays the recorded take; its src is swapped per take.
  useEffect(() => {
    const audio = new Audio();
    audioRef.current = audio;
    const ended = () => setPlayingTake(false);
    audio.addEventListener('ended', ended);
    return () => {
      audio.pause();
      audio.removeEventListener('ended', ended);
      audio.removeAttribute('src');
      audio.load();
      audioRef.current = null;
    };
  }, []);

  // Free the mic and revoke the object URL on unmount.
  useEffect(() => () => {
    recorderRef.current?.dispose();
    playerRef.current.stop();
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    setPlayingTake(false);
    if (audio && recording) {
      audio.src = recording.url;
      audio.load();
    }
  }, [recording]);

  // Real synced lyrics, fetched fresh for every selected track.
  useEffect(() => {
    if (!selectedId) {
      setLyricStatus('idle');
      setRawLyrics(null);
      return;
    }
    let cancelled = false;
    setLyricStatus('loading');
    setRawLyrics(null);
    void api.get<{ syncedLyrics: string | null }>(`/tracks/${encodeURIComponent(selectedId)}/lyrics`)
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setLyricStatus('error');
          return;
        }
        const raw = res.data?.syncedLyrics ?? null;
        setRawLyrics(raw);
        setLyricStatus(raw ? 'ok' : 'missing');
      });
    return () => { cancelled = true; };
  }, [selectedId]);

  const selectedTrack = tracks.find((track) => track.id === selectedId) ?? null;
  const cues = useMemo(() => parseLrc(rawLyrics), [rawLyrics]);
  const filtered = useMemo(() => {
    const q = filter.trim().toLocaleLowerCase();
    if (!q) return tracks;
    return tracks.filter((track) => `${track.title} ${track.artistName}`.toLocaleLowerCase().includes(q));
  }, [filter, tracks]);

  const choose = (id: string) => {
    setSelectedId(id);
    setRecError('');
    playerRef.current.stop();
    // A stale take must never be downloadable under a different song.
    getRecorder().cancel();
    audioRef.current?.pause();
    setRecording(null);
    setPlayingTake(false);
    setRecStatus('idle');
    setScore(null);
    setSaveMessage('');
    changesRef.current = [];
  };

  const startTake = async () => {
    setRecError('');
    const take = getRecorder();
    take.cancel();
    audioRef.current?.pause();
    setRecording(null);
    setPlayingTake(false);
    setSaveMessage('');
    setScore(null);
    setRecStatus('requesting');
    try {
      await take.start();
      changesRef.current = [];
      // Anchor changes to the song's playhead so a mid-song start or a seek
      // still scores against the real cue times, not wall-clock guesswork.
      songStartMsRef.current = Math.round(positionRef.current * 1000);
      recStartRef.current = Date.now();
      // The line already lit at the moment capture began is a real change too.
      if (activeLineRef.current >= 0) {
        changesRef.current.push({ lineIndex: activeLineRef.current, atMs: songStartMsRef.current });
      }
      setRecStatus('recording');
    } catch (err) {
      setRecStatus('idle');
      setRecError(err instanceof MicError && err.code === 'denied'
        ? tr('voiceDenied')
        : describeMicError(err, locale));
    }
  };

  const stopTake = async () => {
    setRecStatus('stopping');
    const result = await getRecorder().stop();
    setRecStatus('ready');
    if (result) {
      setRecording(result);
      setScore(cues.length > 0 ? timingScore(cues, changesRef.current) : null);
    } else {
      setRecError(s.emptyRecording);
    }
  };

  const toggleTake = () => {
    const audio = audioRef.current;
    if (!audio || !recording) return;
    if (audio.paused) {
      void audio.play()
        .then(() => setPlayingTake(true))
        .catch(() => setRecError(s.playbackFailed));
    } else {
      audio.pause();
      setPlayingTake(false);
    }
  };

  const discard = () => {
    getRecorder().cancel();
    audioRef.current?.pause();
    setRecording(null);
    setPlayingTake(false);
    setRecStatus('idle');
    setRecError('');
    setSaveMessage('');
    setScore(null);
    changesRef.current = [];
  };

  const saveTake = async () => {
    if (!recording || !selectedId) return;
    setSaving(true);
    setSaveMessage('');
    setRecError('');
    try {
      const res = await api.post<{ take: SavedTake }>('/karaoke/takes', {
        trackId: selectedId,
        blob: await blobToBase64(recording.blob),
        mimeType: recording.mimeType || 'audio/webm',
        durationMs: recording.durationMs,
        lyricHash: hashLyrics(rawLyrics ?? ''),
        timingScore: score?.score ?? null,
      });
      if (res.ok) {
        setSaveMessage(s.saved);
        void loadTakes();
      } else {
        setSaveMessage(res.status === 401 ? s.loginToSave : s.saveFailed);
      }
    } catch {
      setSaveMessage(s.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const toggleTakes = () => {
    if (takesOpen) {
      setTakesOpen(false);
      return;
    }
    setTakesOpen(true);
    if (takesStatus === 'idle' || takesStatus === 'error') void loadTakes();
  };

  const downloadTake = async (take: SavedTake) => {
    setRecError('');
    try {
      // The blob endpoint is owner-only: send the bearer token explicitly.
      const res = await fetch(`${API}${take.downloadUrl}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const ext = take.mimeType.includes('mp4') ? 'm4a' : take.mimeType.includes('ogg') ? 'ogg' : 'webm';
      anchor.href = url;
      anchor.download = `${take.id}.${ext}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setRecError(tr('msgDownloadFailed'));
    }
  };

  const deleteTake = async (take: SavedTake) => {
    const res = await api.del(`/karaoke/takes/${encodeURIComponent(take.id)}`);
    if (res.ok) setTakes((current) => current.filter((item) => item.id !== take.id));
    else setRecError(s.removeFailed);
  };

  const backingPlaying = player.state.playing && player.current?.id === selectedId;
  const toggleBacking = () => {
    if (!selectedTrack) return;
    if (player.current?.id === selectedId) player.toggle();
    else player.playQueue([selectedTrack], 0);
  };

  const canStart = (recStatus === 'idle' || recStatus === 'ready') && !!selectedId;

  return (
    <main id="main" style={wrap}>
      <header style={headerRow}>
        <div>
          <h1 style={{ fontSize: 26, margin: 0 }}>{tr('navKaraoke')}</h1>
          <p style={{ color: 'var(--muted)', margin: '6px 0 0' }}>{s.intro}</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <LocaleToggle />
          <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        </div>
      </header>

      <section style={card}>
        <label htmlFor="karaoke-track" style={label}>{s.pickTrack}</label>
        <select
          id="karaoke-track"
          value={selectedId}
          onChange={(event) => choose(event.target.value)}
          style={select}
        >
          <option value="">{s.pickTrack}</option>
          {selectedTrack && !filtered.some((track) => track.id === selectedTrack.id) && (
            <option value={selectedTrack.id}>{selectedTrack.title} — {selectedTrack.artistName}</option>
          )}
          {filtered.map((track) => (
            <option key={track.id} value={track.id}>{track.title} — {track.artistName}</option>
          ))}
        </select>
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={tr('searchPlaceholder')}
          aria-label={tr('searchPlaceholder')}
          autoComplete="off"
          style={input}
        />
        {catalog === 'loading' && <p style={muted}>{tr('loading')}</p>}
        {catalog === 'error' && (
          <p style={errorStyle} role="alert">
            {tr('errLoad')}{' '}
            <button style={linkBtn} onClick={() => void loadTracks()}>{tr('retryAction')}</button>
          </p>
        )}
        {catalog === 'ok' && filtered.length === 0 && (
          <p style={muted}>{tr('noResults')}</p>
        )}
      </section>

      <section style={card}>
        <div style={rowBetween}>
          <h2 style={h2}>{tr('lyricsAction')}</h2>
          <button
            style={btnGhost}
            onClick={toggleBacking}
            disabled={!selectedTrack}
            aria-label={backingPlaying ? s.backingPause : s.backingPlay}
          >
            {backingPlaying ? s.backingPause : s.backingPlay}
          </button>
        </div>
        {!selectedId && <p style={muted}>{s.chooseFirst}</p>}
        {lyricStatus === 'loading' && <p style={muted}>{tr('loading')}</p>}
        {lyricStatus === 'error' && <p style={errorStyle} role="alert">{tr('errLoad')}</p>}
        {lyricStatus === 'missing' && <p style={muted}>{tr('lyricsMissing')}</p>}
        {lyricStatus === 'ok' && cues.length === 0 && (
          <>
            <p style={muted}>{s.notTimed}</p>
            <p dir="auto" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{(rawLyrics ?? '').trim()}</p>
          </>
        )}
        {lyricStatus === 'ok' && cues.length > 0 && (
          <LyricStage
            cues={cues}
            duration={selectedTrack?.duration ?? 0}
            onActiveChange={recordActiveLine}
            onPosition={trackPosition}
          />
        )}
      </section>

      <section style={card}>
        <h2 style={h2}>{s.record}</h2>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button style={{ ...btn, opacity: canStart ? 1 : 0.5 }} onClick={() => void startTake()} disabled={!canStart}>
            {recStatus === 'requesting' ? s.recordRequesting : s.recordStart}
          </button>
          <button
            style={{ ...btnDanger, opacity: recStatus === 'recording' ? 1 : 0.5 }}
            onClick={() => void stopTake()}
            disabled={recStatus !== 'recording'}
          >
            ⏹ {s.recordStop}
          </button>
          <button style={{ ...btnGhost, opacity: recording ? 1 : 0.5 }} onClick={toggleTake} disabled={!recording}>
            {playingTake ? s.pauseRecording : s.playRecording}
          </button>
          {recording ? (
            <a
              style={{ ...btn, textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
              href={recording.url}
              download={recording.fileName}
            >
              ⬇ {tr('download')}
            </a>
          ) : (
            <button style={{ ...btnGhost, opacity: 0.5 }} disabled>{tr('download')}</button>
          )}
          <button
            style={{ ...btn, opacity: recording && !saving ? 1 : 0.5 }}
            onClick={() => void saveTake()}
            disabled={!recording || saving}
          >
            {saving ? s.saving : tr('save')}
          </button>
          <button
            style={{ ...btnGhost, opacity: recording || recStatus === 'ready' ? 1 : 0.5 }}
            onClick={discard}
            disabled={!recording && recStatus !== 'ready'}
          >
            {s.discard}
          </button>
          <button style={btnGhost} onClick={toggleTakes}>
            {takesOpen ? s.hideTakes : s.showTakes}
          </button>
        </div>
        {recStatus === 'recording' && <p style={{ color: 'var(--accent)' }}>● {s.recording}</p>}
        {recError && <p style={errorStyle} role="alert">{recError}</p>}
        {saveMessage && <p style={{ color: 'var(--accent)' }} role="status">{saveMessage}</p>}
        {recording ? (
          <p style={muted}>
            {s.duration}: {formatDuration(recording.durationMs / 1000, locale)} · {recording.mimeType} · {recording.fileName}
          </p>
        ) : (
          <p style={muted}>{s.noRecording}</p>
        )}
        {score ? (
          <p style={muted}>
            {s.score}: {num(score.score)}/{num(100)} · {s.scoreDetail
              .replace('%hits', num(score.hits))
              .replace('%expected', num(score.expected))
              .replace('%error', num(score.meanAbsErrorMs))}
          </p>
        ) : (
          !recording && <p style={muted}>{s.noScore}</p>
        )}
        <p style={{ color: 'var(--muted)', fontSize: 12 }}>{s.recordedNote}</p>
      </section>

      {takesOpen && (
        <section style={card}>
          <h2 style={h2}>{s.myTakes}</h2>
          {takesStatus === 'loading' && <p style={muted}>{tr('loading')}</p>}
          {takesStatus === 'error' && <p style={errorStyle} role="alert">{takesError}</p>}
          {takesStatus === 'ok' && takes.length === 0 && <p style={muted}>{s.takesEmpty}</p>}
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
                    {take.timingScore !== null ? ` · ${s.score}: ${num(take.timingScore)}/${num(100)}` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                  <button style={btnGhost} onClick={() => void downloadTake(take)}>{tr('download')}</button>
                  <button style={btnDanger} onClick={() => void deleteTake(take)}>{tr('remove')}</button>
                </div>
              </div>
            );
          })}
        </section>
      )}
    </main>
  );
}

function usePrefersReducedMotion(): boolean {
  // Opt out until the media query is read, so the first active-line update can
  // never smooth-scroll for someone who requested reduced motion.
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    update();
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', update);
      return () => query.removeEventListener('change', update);
    }
    query.addListener(update);
    return () => query.removeListener(update);
  }, []);
  return reduced;
}

/** Timed lines; the active one (and its word cue, when present) follows the
 * backing track's real playhead. Kept in its own component so the 4×/second
 * position tick does not re-render the catalog and recorder controls. */
function LyricStage({
  cues,
  duration,
  onActiveChange,
  onPosition,
}: {
  cues: LrcLine[];
  duration: number;
  onActiveChange?: (index: number) => void;
  onPosition?: (seconds: number) => void;
}) {
  const position = usePlayerPosition();
  const player = usePlayer();
  const { locale, t: tr } = useLocale();
  const reducedMotion = usePrefersReducedMotion();
  const active = activeLrcIndex(cues, position);
  const boxRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLDivElement>(null);
  const max = Math.max(duration || 0, 1);

  // Ref-only callbacks: no page re-render from the 4×/second position tick.
  useEffect(() => {
    onPosition?.(position);
  }, [onPosition, position]);

  // Report each active-line transition so the page can score the take against
  // the backing track's clock (the callback itself ignores idle states).
  useEffect(() => {
    if (active >= 0) onActiveChange?.(active);
  }, [active, onActiveChange]);

  useEffect(() => {
    if (!boxRef.current || !activeRef.current || typeof boxRef.current.scrollTo !== 'function') return;
    const box = boxRef.current;
    const line = activeRef.current;
    box.scrollTo({
      top: line.offsetTop - box.clientHeight / 2 + line.clientHeight / 2,
      behavior: reducedMotion ? 'auto' : 'smooth',
    });
  }, [active, reducedMotion]);

  return (
    <>
      <div ref={boxRef} style={lyricBox}>
        {cues.map((line, index) => {
          const on = index === active;
          return (
            <div
              key={index}
              ref={on ? activeRef : undefined}
              dir="auto"
              style={{
                ...lyricLine,
                transition: reducedMotion ? 'none' : lyricLine.transition,
                fontSize: on ? 22 : 16,
                fontWeight: on ? 800 : 400,
                color: on ? 'var(--accent)' : 'var(--muted)',
              }}
            >
              {on && line.words?.length
                ? line.words.map((word, wordIndex) => {
                    const wordOn = wordIndex === activeLrcWord(line, position);
                    return (
                      <span
                        key={wordIndex}
                        style={{
                          marginInlineEnd: '0.25em',
                          color: wordOn ? '#1db9a3' : 'inherit',
                          borderBottom: wordOn ? '2px solid currentColor' : 'none',
                        }}
                      >{word.text}</span>
                    );
                  })
                : (line.text || '♪')}
            </div>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 10 }}>
        <input
          type="range"
          min={0}
          max={max}
          step={0.1}
          value={Math.min(position, max)}
          onChange={(event) => player.seek(Number(event.target.value))}
          aria-label={tr('seekPosition')}
          style={{ flex: 1, minWidth: 120, accentColor: 'var(--accent)' }}
        />
        <span dir="ltr" style={{ color: 'var(--muted)', fontSize: 12, whiteSpace: 'nowrap' }}>
          {formatDuration(position, locale)} / {formatDuration(duration, locale)}
        </span>
      </div>
    </>
  );
}

/* ── styles (CSS custom properties per docs/UI-UX.md) ── */
const wrap: React.CSSProperties = { maxWidth: 860, marginInline: 'auto', padding: '36px 20px 90px' };
const headerRow: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 18 };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 18px', marginBottom: 14 };
const h2: React.CSSProperties = { fontSize: 16, margin: '0 0 10px' };
const rowBetween: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 };
const label: React.CSSProperties = { display: 'block', fontWeight: 700, marginBottom: 6 };
const select: React.CSSProperties = { width: '100%', background: 'var(--bg)', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', fontFamily: 'inherit' };
const input: React.CSSProperties = { ...select, marginTop: 8 };
const muted: React.CSSProperties = { color: 'var(--muted)', margin: '10px 0 0' };
const errorStyle: React.CSSProperties = { color: '#ff8a80', margin: '10px 0 0' };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '8px 14px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '7px 12px', cursor: 'pointer', fontFamily: 'inherit' };
const btnDanger: React.CSSProperties = { ...btnGhost, borderColor: '#ff8a80', color: '#ff8a80' };
const linkBtn: React.CSSProperties = { background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontFamily: 'inherit', padding: 0 };
const lyricBox: React.CSSProperties = { maxHeight: 340, overflowY: 'auto', padding: '8px 4px', textAlign: 'center' };
const lyricLine: React.CSSProperties = { padding: '7px 4px', transition: 'all .2s ease', lineHeight: 1.6 };
