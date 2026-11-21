'use client';

/**
 * Karaoke — choose a real catalogue track, read its synced lyrics from the API,
 * and record a vocal take with MediaRecorder. The highlighted line follows the
 * backing track's real playhead via the app's shared player; every lyric cue is
 * parsed by @jamiomusic/core (parseLrc/activeLrcIndex/activeLrcWord).
 *
 * No lyrics are invented: a missing `syncedLyrics` is reported as missing, and
 * plain text without time tags is shown as unsynchronised. Recordings stay in
 * the browser as object URLs — there is no upload or server-side storage.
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
import { api } from '../api';
import { usePlayer, usePlayerPosition } from '../player';
import { MicRecorder, describeMicError, type Recording } from './recorder';

// Inline Farsi strings — this feature does not touch the shared message catalog.
const fa = {
  title: 'کارائوکه',
  intro: 'آهنگی انتخاب کن، متن همزمان را دنبال کن و صدایت را ضبط و دانلود کن.',
  back: 'بازگشت به پخش کننده',
  lyrics: 'متن آهنگ',
  pickTrack: 'انتخاب آهنگ',
  filter: 'جستجو در آهنگ ها',
  loadingTracks: 'در حال بارگذاری آهنگ ها…',
  trackError: 'فهرست آهنگ ها بارگذاری نشد.',
  retry: 'تلاش مجدد',
  noTracks: 'هیچ آهنگی در کتابخانه یافت نشد.',
  noMatch: 'آهنگی با این جستجو یافت نشد.',
  chooseFirst: 'ابتدا یک آهنگ انتخاب کن.',
  lyricsLoading: 'در حال بارگذاری متن آهنگ…',
  lyricsMissing: 'برای این آهنگ متن همزمانی یافت نشد.',
  lyricsError: 'دریافت متن آهنگ ناموفق بود.',
  notTimed: 'متن این آهنگ دارای زمانبندی نیست، بنابراین همزمان با پخش برجسته نمی شود:',
  backingPlay: 'پخش آهنگ همراه',
  backingPause: 'توقف آهنگ همراه',
  seek: 'جستجوی موقعیت پخش',
  record: 'ضبط صدا',
  recordStart: 'شروع ضبط',
  recordRequesting: 'در حال آماده سازی میکروفن…',
  recordStop: 'توقف ضبط',
  recording: 'در حال ضبط…',
  playRecording: 'پخش ضبط',
  pauseRecording: 'توقف پخش ضبط',
  download: 'دانلود',
  discard: 'پاک کردن ضبط',
  noRecording: 'هنوز ضبطی نداری.',
  emptyRecording: 'هیچ صدایی ضبط نشد. میکروفن را بررسی کن.',
  playbackFailed: 'پخش ضبط امکان پذیر نبود.',
  duration: 'مدت ضبط',
  recordedNote: 'ضبط فقط در حافظه مرورگر توست و پس از بسته شدن صفحه از بین می رود.',
} as const;

type CatalogState = 'loading' | 'ok' | 'error';
type LyricStatus = 'idle' | 'loading' | 'ok' | 'missing' | 'error';
type RecStatus = 'idle' | 'requesting' | 'recording' | 'stopping' | 'ready';

export default function KaraokePage() {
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

  const recorderRef = useRef<MicRecorder | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const player = usePlayer();
  const playerRef = useRef(player);
  playerRef.current = player;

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
  };

  const startTake = async () => {
    setRecError('');
    const take = getRecorder();
    take.cancel();
    audioRef.current?.pause();
    setRecording(null);
    setPlayingTake(false);
    setRecStatus('requesting');
    try {
      await take.start();
      setRecStatus('recording');
    } catch (err) {
      setRecStatus('idle');
      setRecError(describeMicError(err));
    }
  };

  const stopTake = async () => {
    setRecStatus('stopping');
    const result = await getRecorder().stop();
    setRecStatus('ready');
    if (result) setRecording(result);
    else setRecError(fa.emptyRecording);
  };

  const toggleTake = () => {
    const audio = audioRef.current;
    if (!audio || !recording) return;
    if (audio.paused) {
      void audio.play()
        .then(() => setPlayingTake(true))
        .catch(() => setRecError(fa.playbackFailed));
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
          <h1 style={{ fontSize: 26, margin: 0 }}>{fa.title}</h1>
          <p style={{ color: 'var(--muted)', margin: '6px 0 0' }}>{fa.intro}</p>
        </div>
        <Link href="/" style={{ color: 'var(--accent)' }}>{fa.back}</Link>
      </header>

      <section style={card}>
        <label htmlFor="karaoke-track" style={label}>{fa.pickTrack}</label>
        <select
          id="karaoke-track"
          value={selectedId}
          onChange={(event) => choose(event.target.value)}
          style={select}
        >
          <option value="">{fa.pickTrack}</option>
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
          placeholder={fa.filter}
          aria-label={fa.filter}
          autoComplete="off"
          style={input}
        />
        {catalog === 'loading' && <p style={muted}>{fa.loadingTracks}</p>}
        {catalog === 'error' && (
          <p style={errorStyle} role="alert">
            {fa.trackError}{' '}
            <button style={linkBtn} onClick={() => void loadTracks()}>{fa.retry}</button>
          </p>
        )}
        {catalog === 'ok' && filtered.length === 0 && (
          <p style={muted}>{tracks.length === 0 ? fa.noTracks : fa.noMatch}</p>
        )}
      </section>

      <section style={card}>
        <div style={rowBetween}>
          <h2 style={h2}>{fa.lyrics}</h2>
          <button
            style={btnGhost}
            onClick={toggleBacking}
            disabled={!selectedTrack}
            aria-label={backingPlaying ? fa.backingPause : fa.backingPlay}
          >
            {backingPlaying ? fa.backingPause : fa.backingPlay}
          </button>
        </div>
        {!selectedId && <p style={muted}>{fa.chooseFirst}</p>}
        {lyricStatus === 'loading' && <p style={muted}>{fa.lyricsLoading}</p>}
        {lyricStatus === 'error' && <p style={errorStyle} role="alert">{fa.lyricsError}</p>}
        {lyricStatus === 'missing' && <p style={muted}>{fa.lyricsMissing}</p>}
        {lyricStatus === 'ok' && cues.length === 0 && (
          <>
            <p style={muted}>{fa.notTimed}</p>
            <p dir="auto" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{(rawLyrics ?? '').trim()}</p>
          </>
        )}
        {lyricStatus === 'ok' && cues.length > 0 && (
          <LyricStage cues={cues} duration={selectedTrack?.duration ?? 0} />
        )}
      </section>

      <section style={card}>
        <h2 style={h2}>{fa.record}</h2>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button style={{ ...btn, opacity: canStart ? 1 : 0.5 }} onClick={() => void startTake()} disabled={!canStart}>
            {recStatus === 'requesting' ? fa.recordRequesting : fa.recordStart}
          </button>
          <button
            style={{ ...btnDanger, opacity: recStatus === 'recording' ? 1 : 0.5 }}
            onClick={() => void stopTake()}
            disabled={recStatus !== 'recording'}
          >
            ⏹ {fa.recordStop}
          </button>
          <button style={{ ...btnGhost, opacity: recording ? 1 : 0.5 }} onClick={toggleTake} disabled={!recording}>
            {playingTake ? fa.pauseRecording : fa.playRecording}
          </button>
          {recording ? (
            <a
              style={{ ...btn, textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
              href={recording.url}
              download={recording.fileName}
            >
              ⬇ {fa.download}
            </a>
          ) : (
            <button style={{ ...btnGhost, opacity: 0.5 }} disabled>{fa.download}</button>
          )}
          <button
            style={{ ...btnGhost, opacity: recording || recStatus === 'ready' ? 1 : 0.5 }}
            onClick={discard}
            disabled={!recording && recStatus !== 'ready'}
          >
            {fa.discard}
          </button>
        </div>
        {recStatus === 'recording' && <p style={{ color: 'var(--accent)' }}>● {fa.recording}</p>}
        {recError && <p style={errorStyle} role="alert">{recError}</p>}
        {recording ? (
          <p style={muted}>
            {fa.duration}: {formatDuration(recording.durationMs / 1000)} · {recording.mimeType} · {recording.fileName}
          </p>
        ) : (
          <p style={muted}>{fa.noRecording}</p>
        )}
        <p style={{ color: 'var(--muted)', fontSize: 12 }}>{fa.recordedNote}</p>
      </section>
    </main>
  );
}

/** Timed lines; the active one (and its word cue, when present) follows the
 * backing track's real playhead. Kept in its own component so the 4×/second
 * position tick does not re-render the catalog and recorder controls. */
function LyricStage({ cues, duration }: { cues: LrcLine[]; duration: number }) {
  const position = usePlayerPosition();
  const player = usePlayer();
  const active = activeLrcIndex(cues, position);
  const boxRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLDivElement>(null);
  const max = Math.max(duration || 0, 1);

  useEffect(() => {
    if (!boxRef.current || !activeRef.current || typeof boxRef.current.scrollTo !== 'function') return;
    const box = boxRef.current;
    const line = activeRef.current;
    box.scrollTo({ top: line.offsetTop - box.clientHeight / 2 + line.clientHeight / 2, behavior: 'smooth' });
  }, [active]);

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
          aria-label={fa.seek}
          style={{ flex: 1, minWidth: 120, accentColor: 'var(--accent)' }}
        />
        <span dir="ltr" style={{ color: 'var(--muted)', fontSize: 12, whiteSpace: 'nowrap' }}>
          {formatDuration(position)} / {formatDuration(duration)}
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
