'use client';

/**
 * Karaoke — choose a real catalogue track, read its synced lyrics from the API,
 * and record a vocal take with MediaRecorder. The highlighted line follows the
 * backing track's real playhead via the app's shared player; every lyric cue is
 * parsed by @kanzhe/core (parseLrc/activeLrcIndex/activeLrcWord).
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
} from '@kanzhe/core';
import { api, API, authHeaders } from '../api';
import { usePlayer, usePlayerPosition } from '../player';
import { LocaleToggle, useLocale } from '../i18n';
import { IconGlobe, IconMusic } from '../components/Icons';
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
import {
  wrap, headerRow, card, h2, rowBetween, btnGhost, muted, errorStyle, lyricBox, lyricLine,
} from './ui';
import { CatalogPicker, RecorderControls, SavedTakes, type CatalogState, type RecStatus, type SavedTake } from './parts';

type LyricStatus = 'idle' | 'loading' | 'ok' | 'missing' | 'error';

export default function KaraokePage() {
  const { locale, t: tr, num } = useLocale();
  const [catalog, setCatalog] = useState<CatalogState>('loading');
  const [tracks, setTracks] = useState<Track[]>([]);
  const [catalogTotal, setCatalogTotal] = useState<number | null>(null);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [selectedTrack, setSelectedTrack] = useState<Track | null>(null);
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
  const [bilingualOn, setBilingualOn] = useState(false);
  const [translations, setTranslations] = useState<string[]>([]);
  const [loadingTrans, setLoadingTrans] = useState(false);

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
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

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
      setTakesError(res.status === 401 ? tr('karaokeLoginToSave') : tr('errLoad'));
    }
  }, [tr]);

  const getRecorder = useCallback((): MicRecorder => {
    if (!recorderRef.current) recorderRef.current = new MicRecorder();
    return recorderRef.current;
  }, []);

  const loadTracks = useCallback(async (query: string) => {
    setCatalog('loading');
    setMoreError('');
    // Public endpoint; the shared client adds /api/v1 and handles retries.
    const res = await api.get<{ tracks: Track[]; total?: number }>('/tracks', {
      limit: 50,
      q: query || undefined,
    });
    if (res.ok && res.data) {
      setTracks(res.data.tracks ?? []);
      setCatalogTotal(typeof res.data.total === 'number' ? res.data.total : null);
      setCatalog('ok');
    } else {
      setCatalogTotal(null);
      setCatalog('error');
    }
  }, []);

  // Server-backed search: only ask again after typing pauses. The catalogue can
  // be far larger than one page, so the query goes to the API with paging.
  useEffect(() => {
    const id = setTimeout(() => setCatalogQuery(filter.trim()), 300);
    return () => clearTimeout(id);
  }, [filter]);

  useEffect(() => {
    void loadTracks(catalogQuery);
  }, [catalogQuery, loadTracks]);

  const loadMoreTracks = useCallback(async () => {
    if (loadingMore || catalog !== 'ok') return;
    setLoadingMore(true);
    setMoreError('');
    const res = await api.get<{ tracks: Track[]; total?: number }>('/tracks', {
      limit: 50,
      offset: tracks.length,
      q: catalogQuery || undefined,
    });
    setLoadingMore(false);
    if (!res.ok || !res.data) {
      setMoreError(res.error ?? tr('errLoad'));
      return;
    }
    const incoming = res.data.tracks ?? [];
    setTracks((prev) => {
      const seen = new Set(prev.map((track) => track.id));
      return [...prev, ...incoming.filter((track) => !seen.has(track.id))];
    });
    if (typeof res.data.total === 'number') setCatalogTotal(res.data.total);
  }, [catalog, catalogQuery, loadingMore, tracks.length, tr]);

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

  const cues = useMemo(() => parseLrc(rawLyrics), [rawLyrics]);
  const filtered = useMemo(() => {
    const q = filter.trim().toLocaleLowerCase();
    if (!q) return tracks;
    // Once the server answered this exact query its result is the authority
    // (phonetic matches need not contain the literal substring).
    if (q === catalogQuery.toLocaleLowerCase()) return tracks;
    return tracks.filter((track) => `${track.title} ${track.artistName}`.toLocaleLowerCase().includes(q));
  }, [filter, tracks, catalogQuery]);

  const choose = (id: string) => {
    const picked = tracks.find((track) => track.id === id) ?? null;
    selectedIdRef.current = id;
    setSelectedTrack(id ? picked : null);
    setSelectedId(id);
    setLoadingTrans(false);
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
    // Translation state belongs to the song that was selected, not to the pane:
    // carrying it over rendered the previous track's lines under the new lyrics
    // and (because the pane looked "already translated") blocked a re-fetch.
    setTranslations([]);
    setBilingualOn(false);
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
      if (!take.isRecording) return;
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
      setRecError(tr('karaokeEmptyRecording'));
    }
  };

  const toggleTake = () => {
    const audio = audioRef.current;
    if (!audio || !recording) return;
    if (audio.paused) {
      void audio.play()
        .then(() => setPlayingTake(true))
        .catch(() => setRecError(tr('karaokePlaybackFailed')));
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
        setSaveMessage(tr('karaokeSaved'));
        void loadTakes();
      } else {
        setSaveMessage(res.status === 401 ? tr('karaokeLoginToSave') : tr('karaokeSaveFailed'));
      }
    } catch {
      setSaveMessage(tr('karaokeSaveFailed'));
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
    else setRecError(tr('karaokeRemoveFailed'));
  };

  const backingPlaying = player.state.playing && player.current?.id === selectedId;
  const toggleBacking = () => {
    if (!selectedTrack) return;
    if (player.current?.id === selectedId) player.toggle();
    else player.playQueue([selectedTrack], 0);
  };

  const canStart = (recStatus === 'idle' || recStatus === 'ready') && !!selectedId;

    return (
      <main id="main" style={wrap} className="jm-karaoke-page">
      <header style={headerRow} className="jm-karaoke-focus-ring">
        <div>
          <h1 style={{ fontSize: 26, margin: 0 }}>{tr('navKaraoke')}</h1>
          <p style={{ color: 'var(--muted)', margin: '6px 0 0' }}>{tr('karaokeIntro')}</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <LocaleToggle />
          <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        </div>
      </header>

      <CatalogPicker
        selectedId={selectedId}
        filter={filter}
        filtered={filtered}
        selectedTrack={selectedTrack}
        catalog={catalog}
        loadedCount={tracks.length}
        total={catalogTotal}
        loadingMore={loadingMore}
        moreError={moreError}
        onChoose={choose}
        onFilter={setFilter}
        onRetry={() => void loadTracks(catalogQuery)}
        onLoadMore={() => void loadMoreTracks()}
      />

      {selectedId && selectedTrack && (
        <section style={{ ...card, display: 'block', marginBottom: 18 }} className="jm-karaoke-focus-ring">
          <div className="jm-karaoke-hero">
            <div className="jm-karaoke-cover-wrap">
              {selectedTrack.coverUrl ? (
                <img className="jm-karaoke-cover-img" src={selectedTrack.coverUrl} alt={selectedTrack.title} />
              ) : (
                <span className="jm-karaoke-cover-placeholder" aria-hidden="true"><IconMusic size={28} /></span>
              )}
            </div>
            <div style={{ minWidth: 0 }}>
              <h2 style={{ ...h2, margin: '0 0 6px', fontSize: 28 }}>{selectedTrack.title}</h2>
              <div className="jm-karaoke-track-artist">{selectedTrack.artistName}</div>
              {selectedTrack.albumTitle && (
                <div className="jm-karaoke-track-meta">{selectedTrack.albumTitle}</div>
              )}
              {selectedTrack.releaseYear && (
                <div className="jm-karaoke-track-meta">{num(selectedTrack.releaseYear)}</div>
              )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8 }}>
              <button
                style={btnGhost}
                onClick={toggleBacking}
                disabled={!selectedTrack}
                aria-label={backingPlaying ? tr('karaokeBackingPause') : tr('karaokeBackingPlay')}
                className="jm-karaoke-focus-ring"
              >
                {backingPlaying ? tr('karaokeBackingPause') : tr('karaokeBackingPlay')}
              </button>
              {lyricStatus === 'ok' && cues.length > 0 && (
                <button
                  type="button"
                  style={{
                    ...btnGhost,
                    borderColor: bilingualOn ? 'var(--accent)' : 'var(--border)',
                    color: bilingualOn ? 'var(--accent-text)' : 'inherit',
                  }}
                  disabled={loadingTrans}
                  onClick={() => {
                    const nextOn = !bilingualOn;
                    setBilingualOn(nextOn);
                    if (nextOn && selectedId && translations.length === 0) {
                      const reqId = selectedId;
                      setLoadingTrans(true);
                      void api
                        .get<{ translations?: string[] }>(`/tracks/${encodeURIComponent(reqId)}/lyrics/translate`)
                        .then((r) => {
                          if (selectedIdRef.current !== reqId) return;
                          if (r.ok && r.data?.translations) setTranslations(r.data.translations);
                        })
                        .catch(() => {
                          /* keep the pane usable; finally clears the loading flag */
                        })
                        .finally(() => {
                          if (selectedIdRef.current === reqId) setLoadingTrans(false);
                        });
                    }
                  }}
                  className="jm-karaoke-focus-ring"
                >
                  {loadingTrans ? tr('loading') : (<><IconGlobe size={16} /> {locale === 'fa' ? 'ترجمه فارسی' : 'Persian translation'}</>)}
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {!selectedId && (
        <section style={card} className="jm-karaoke-focus-ring">
          <p style={muted}>{tr('karaokeChooseFirst')}</p>
        </section>
      )}

      <section style={card} className="jm-karaoke-focus-ring">
        <div style={rowBetween}>
          <h2 style={h2}>{tr('lyricsAction')}</h2>
        </div>
        {lyricStatus === 'loading' && <p style={muted}>{tr('loading')}</p>}
        {lyricStatus === 'error' && <p style={errorStyle} role="alert">{tr('errLoad')}</p>}
        {lyricStatus === 'missing' && <p style={muted}>{tr('lyricsMissing')}</p>}
        {lyricStatus === 'ok' && cues.length === 0 && (
          <>
            <p style={muted}>{tr('karaokeNotTimed')}</p>
            <p dir="auto" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: 'var(--fg)' }}>{(rawLyrics ?? '').trim()}</p>
          </>
        )}
        {lyricStatus === 'ok' && cues.length > 0 && (
          <LyricStage
            trackId={selectedTrack?.id ?? ''}
            cues={cues}
            translations={bilingualOn ? translations : undefined}
            duration={selectedTrack?.duration ?? 0}
            onActiveChange={recordActiveLine}
            onPosition={trackPosition}
          />
        )}
      </section>

      <section style={{ ...card, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }} className="jm-karaoke-focus-ring">
        <div>
          <strong style={{ fontSize: 14 }}>{locale === 'fa' ? 'تغییر گام صدا (Pitch Shift)' : 'Pitch shift'}</strong>
          <div style={{ color: 'var(--muted)', fontSize: 12 }}>
            {locale === 'fa'
              ? `تنظیم گام موزیک بین ${num(6)}- تا ${num(6)}+ نیم‌پرده متناسب با صدای شما`
              : `Shift the backing track between -${num(6)} and +${num(6)} semitones to match your voice`}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            style={btnGhost}
            disabled={player.pitchSemitones <= -6}
            onClick={() => player.setPitchSemitones(player.pitchSemitones - 1)}
            className="jm-karaoke-focus-ring"
          >
            −{num(1)}
          </button>
          <span className="jm-karaoke-pitch-value" dir="ltr">
            {player.pitchSemitones > 0 ? `+${num(player.pitchSemitones)}` : num(player.pitchSemitones)} st
          </span>
          <button
            type="button"
            style={btnGhost}
            disabled={player.pitchSemitones >= 6}
            onClick={() => player.setPitchSemitones(player.pitchSemitones + 1)}
            className="jm-karaoke-focus-ring"
          >
            +{num(1)}
          </button>
          {player.pitchSemitones !== 0 && (
            <button type="button" style={btnGhost} onClick={() => player.setPitchSemitones(0)} className="jm-karaoke-focus-ring">
              {locale === 'fa' ? 'بازنشانی' : 'Reset'}
            </button>
          )}
        </div>
      </section>

      <RecorderControls
        recStatus={recStatus}
        canStart={canStart}
        recording={recording}
        playingTake={playingTake}
        saving={saving}
        takesOpen={takesOpen}
        recError={recError}
        saveMessage={saveMessage}
        score={score}
        onStart={() => void startTake()}
        onStop={() => void stopTake()}
        onToggleTake={toggleTake}
        onSave={() => void saveTake()}
        onDiscard={discard}
        onToggleTakes={toggleTakes}
      />

      {takesOpen && (
        <SavedTakes
          takes={takes}
          tracks={tracks}
          status={takesStatus}
          error={takesError}
          onDownload={(take) => void downloadTake(take)}
          onDelete={(take) => void deleteTake(take)}
        />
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
  trackId,
  cues,
  translations,
  duration,
  onActiveChange,
  onPosition,
}: {
  trackId: string;
  cues: LrcLine[];
  translations?: string[];
  duration: number;
  onActiveChange?: (index: number) => void;
  onPosition?: (seconds: number) => void;
}) {
  const rawPosition = usePlayerPosition();
  const player = usePlayer();
  const { locale, t: tr } = useLocale();
  const reducedMotion = usePrefersReducedMotion();
  // Only follow the playhead while THIS song is the one loaded in the player;
  // otherwise another track's clock would highlight and seek our lyrics.
  const isActiveTrack = player.current?.id === trackId;
  const position = isActiveTrack ? rawPosition : 0;
  const active = isActiveTrack ? activeLrcIndex(cues, position) : -1;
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
                color: on ? 'var(--accent-text)' : 'var(--muted)',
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
                          color: wordOn ? 'var(--accent)' : 'inherit',
                          borderBottom: wordOn ? '2px solid currentColor' : 'none',
                        }}
                      >{word.text}</span>
                    );
                  })
                : (line.text || '')}
              {translations?.[index] && (
                <div dir="rtl" style={{ fontSize: on ? 14 : 12, fontWeight: 400, color: 'var(--muted)', marginTop: 2 }}>
                  {translations[index]}
                </div>
              )}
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
          disabled={!isActiveTrack}
          onChange={(event) => {
            if (isActiveTrack) player.seek(Number(event.target.value));
          }}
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
