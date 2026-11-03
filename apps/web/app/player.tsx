'use client';

/**
 * One player for the whole app. Every page drives this provider instead of
 * rendering its own <audio>, so navigation never cuts playback and the queue,
 * shuffle/repeat and DeviceSync state are shared.
 *
 * The provider owns two <audio> decks: one plays the current track, the other is
 * preloaded with the next one so the handover is gapless — and, when a crossfade
 * is set, the two overlap with a volume ramp instead of switching. PlayerEngine
 * remains the source of truth for queue order and transport state.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  PlayerEngine,
  resolveStreamUrl,
  streamProxyUrl,
  type EngineTrack,
  type PlayerState,
  type RepeatMode,
  type SyncSnapshot,
} from '@jamiomusic/core';
import { AudioFx, EQ_FLAT, type EqBands } from './audio-graph';
import { useLocale } from './i18n';
import { api as client } from './api';

/** Start preloading the next deck this far from the end (crossfade window may be longer). */
const PRELOAD_SECONDS = 20;
/**
 * How often the deck clock looks at the buffers and moves the ramp. Media events
 * are not a usable clock: a hidden tab stops delivering `timeupdate` while the
 * audio keeps playing, and a crossfade that stops mid-ramp leaves one deck stuck
 * at a fraction of its volume. Chrome slows background timers to about one tick a
 * second, which the handover at `ended` still cleans up.
 */
const DECK_CLOCK_MS = 250;
/** Crossfade choices offered in the sound panel. */
export const CROSSFADE_CHOICES = [0, 2, 4, 6, 8, 12];

interface AudioPrefs {
  crossfade: number;
  eqOn: boolean;
  bands: EqBands;
}

const PREFS_KEY = 'jm_audio';
const DEFAULT_PREFS: AudioPrefs = { crossfade: 0, eqOn: false, bands: EQ_FLAT };

const clampBand = (value: unknown): number => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(12, Math.max(-12, n));
};

function readPrefs(): AudioPrefs {
  if (typeof window === 'undefined') return DEFAULT_PREFS;
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<AudioPrefs>;
    const bands = { ...EQ_FLAT, ...(raw.bands ?? {}) };
    return {
      crossfade: CROSSFADE_CHOICES.includes(Number(raw.crossfade)) ? Number(raw.crossfade) : 0,
      eqOn: raw.eqOn === true,
      bands: { low: clampBand(bands.low), mid: clampBand(bands.mid), high: clampBand(bands.high) },
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function writePrefs(prefs: AudioPrefs): void {
  if (typeof window === 'undefined') return;
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage blocked */ }
}

/** The identity of a deck's loaded source: a track at a specific quality tier. */
const deckKey = (trackId: string, source: string): string => `${trackId}|${source}`;

/** What the UI needs from a track; `Track` satisfies it structurally. */
export interface PlayerTrack extends EngineTrack {
  title: string;
  artistName: string;
  artistId?: string;
  coverUrl?: string | null;
  albumTitle?: string | null;
  qualityBitrate?: number;
  slug?: string;
}

interface PlayerApi {
  state: PlayerState;
  queue: PlayerTrack[];
  current: PlayerTrack | null;
  /** Transient message (e.g. resumed on another device); auto-clears. */
  notice: string | null;
  error: string | null;
  playQueue(tracks: PlayerTrack[], startIndex?: number): void;
  playTrack(track: PlayerTrack, list?: PlayerTrack[]): void;
  playAt(queueIndex: number): void;
  toggle(): void;
  pause(): void;
  resume(): void;
  stop(): void;
  next(): void;
  prev(): void;
  seek(seconds: number): void;
  skipBy(seconds: number): void;
  setShuffle(on: boolean): void;
  setRepeat(mode: RepeatMode): void;
  setRate(rate: number): void;
  /** Play a specific quality tier for the current track (`null` = default). */
  setQualityTier(variantId: string | null): void;
  /** Seconds of overlap between the end of one track and the start of the next. */
  crossfade: number;
  setCrossfade(seconds: number): void;
  /** Equaliser state; enabling it routes both decks through Web Audio. */
  eqOn: boolean;
  eqBands: EqBands;
  setEqOn(on: boolean): void;
  setEqBands(bands: Partial<EqBands>): void;
  moveInQueue(fromId: string, toId: string): void;
  nudgeInQueue(id: string, dir: -1 | 1): void;
  removeFromQueue(id: string): void;
  /** Natural end of a track. Returning true claims the event (the caller advances). */
  onEnded(listener: () => boolean | void): () => void;
}

const PlayerCtx = createContext<PlayerApi | null>(null);

/** Subscribe a page/component to the global player. */
export function usePlayer(): PlayerApi {
  const ctx = useContext(PlayerCtx);
  if (!ctx) throw new Error('usePlayer must be used inside <PlayerProvider>');
  return ctx;
}

const readToken = (): string | null => {
  try { return localStorage.getItem('jm_token'); } catch { return null; }
};

/** An in-flight volume ramp from one deck to the other. */
interface Fade {
  /** Media seconds the ramp covers — measured on the outgoing deck's own clock. */
  span: number;
  /** The outgoing deck's position when the ramp opened. */
  startAt: number;
  out: HTMLAudioElement;
  inn: HTMLAudioElement;
  track: PlayerTrack;
  source: string;
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const { t } = useLocale();
  /** Long-lived listeners read the latest translator without re-subscribing. */
  const tRef = useRef(t);
  tRef.current = t;

  const engineRef = useRef<PlayerEngine | null>(null);
  if (!engineRef.current) engineRef.current = new PlayerEngine();
  const engine = engineRef.current;

  const deckARef = useRef<HTMLAudioElement | null>(null);
  const deckBRef = useRef<HTMLAudioElement | null>(null);
  /** The deck the listener hears; the other one holds the preloaded next track. */
  const activeDeckRef = useRef<'a' | 'b'>('a');
  const fxRef = useRef<AudioFx | null>(null);
  const fadeRef = useRef<Fade | null>(null);

  const [state, setState] = useState<PlayerState>(() => engine.getState());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [rate, setRateState] = useState(1);
  /** Sound preferences: read on the first render, written only by the panel. */
  const [prefs, setPrefs] = useState<AudioPrefs>(readPrefs);
  /** Quality tier chosen for the current track, tied to the track it was picked for. */
  const [tier, setTier] = useState<{ trackId: string; variantId: string } | null>(null);

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const rateRef = useRef(rate);
  rateRef.current = rate;

  /** Position to apply once the new source reports metadata (sync resume). */
  const pendingSeekRef = useRef<number | null>(null);
  /** Suppresses the resume play-event: restoring a session is not a listen. */
  const lastRecordedRef = useRef<string | null>(null);
  /** DeviceSync must not overwrite the server before the pull has finished. */
  const syncReadyRef = useRef(false);
  const endedListenersRef = useRef(new Set<() => boolean | void>());
  const skipByRef = useRef<(seconds: number) => void>(() => {});
  const tickRef = useRef<() => void>(() => {});

  const activeEl = useCallback(
    () => (activeDeckRef.current === 'b' ? deckBRef.current : deckARef.current),
    []);
  const standbyEl = useCallback(
    () => (activeDeckRef.current === 'b' ? deckARef.current : deckBRef.current),
    []);

  useEffect(() => engine.subscribe(setState), [engine]);

  // ── auth changes (login/logout happens on the home page) ────────────────
  useEffect(() => {
    const sync = () => setToken(readToken());
    sync();
    window.addEventListener('jm-auth-changed', sync);
    return () => window.removeEventListener('jm-auth-changed', sync);
  }, []);

  const queue = state.queue as PlayerTrack[];
  const current = state.index >= 0 ? queue[state.index] ?? null : null;
  const currentId = current?.id ?? null;

  /** The proxy URL a deck must request for a track, honouring the picked tier. */
  const sourceFor = useCallback(
    (trackId: string) =>
      streamProxyUrl(trackId, client.baseUrl, tier?.trackId === trackId ? tier.variantId : null),
    [tier]);
  /** The deck handlers live for the provider's lifetime, so they read it through a ref. */
  const sourceForRef = useRef(sourceFor);
  sourceForRef.current = sourceFor;

  const resolvedSource = current ? sourceFor(current.id) : null;

  // ── deck plumbing ───────────────────────────────────────────────────────
  /** Put a deck back in the garage: silent, unloaded, ready for the next preload. */
  const parkDeck = useCallback((el: HTMLAudioElement | null) => {
    if (!el) return;
    el.pause();
    el.removeAttribute('src');
    el.removeAttribute('data-jm-track');
    el.volume = 1;
    el.load();
  }, []);

  /** Abort a ramp and leave exactly one deck audible. */
  const cancelFade = useCallback(() => {
    const f = fadeRef.current;
    if (!f) return;
    fadeRef.current = null;
    f.out.volume = 1;
    f.inn.pause();
    f.inn.currentTime = 0;
    f.inn.volume = 0;
  }, []);

  /** Make `el` the audible deck and hand the listener over to `track`. */
  const promote = useCallback((el: HTMLAudioElement, track: PlayerTrack, source: string) => {
    const other = el === deckARef.current ? deckBRef.current : deckARef.current;
    fadeRef.current = null;
    activeDeckRef.current = el === deckBRef.current ? 'b' : 'a';
    parkDeck(other);
    el.volume = 1;
    el.playbackRate = rateRef.current;

    // The play event is recorded from the deck's `playing` event, not here: a
    // stream that fails to start must not count as a listen.

    if ('mediaSession' in navigator) {
      const cover = track.coverUrl
        ? (track.coverUrl.startsWith('/api/') ? resolveStreamUrl(track.coverUrl, client.baseUrl) : track.coverUrl)
        : undefined;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artistName,
        album: track.albumTitle ?? tRef.current('appName'),
        artwork: cover ? [{ src: cover, sizes: '256x256' }] : [],
      });
    }

    fxRef.current?.unlock();
    if (engine.getState().playing && el.paused) void el.play().catch(() => { /* the transport effect retries */ });
  }, [parkDeck]);

  /**
   * Move the ramp on, to completion if the outgoing deck has run out of track.
   * Called from the deck clock, so it runs whether the tab is visible or hidden.
   */
  const advanceFade = useCallback(() => {
    const f = fadeRef.current;
    if (!f) return;
    // Media seconds elapsed since the ramp opened: this keeps the two volumes in
    // step through a stutter or a rate change, and 1 means the outgoing deck has
    // played exactly the track left when the ramp started.
    const p = Math.min(1, Math.max(0, (f.out.currentTime - f.startAt) / f.span));
    f.out.volume = 1 - p;
    f.inn.volume = p;
    if (p < 1) return;
    promote(f.inn, f.track, f.source);
    engine.next(true); // the engine catches up with what the listener now hears
  }, [engine, promote]);

  /**
   * The preload + crossfade controller, driven by the active deck's clock.
   * Called on every timeupdate and whenever the session changes.
   */
  const tick = useCallback(() => {
    const out = activeEl();
    const inn = standbyEl();
    if (!out || !inn) return;

    const s = engine.getState();
    const cur = s.index >= 0 ? (s.queue[s.index] as PlayerTrack | undefined) : undefined;
    if (!cur) return;

    const duration = Number.isFinite(out.duration) && out.duration > 0 ? out.duration : cur.duration;
    if (!(duration > 0)) return;
    const remaining = duration - out.currentTime;
    const xf = prefsRef.current.crossfade;

    if (fadeRef.current) {
      advanceFade();
      return; // the ramp owns the decks until the handover
    }

    const next = engine.peekNext(true) as PlayerTrack | null;
    // A wrap onto the track already playing (repeat on a one-song queue) is a
    // restart, not a handover — crossfading it would layer the song on itself.
    const upcoming = next && next.id !== cur.id ? next : null;
    const wantedKey = upcoming ? deckKey(upcoming.id, sourceFor(upcoming.id)) : null;

    // Preload ahead of the crossfade window so the standby deck is buffered by
    // the time the ramp starts; `readyState` decides whether it is ready to play.
    if (upcoming && inn.dataset.jmTrack !== wantedKey && remaining <= Math.max(PRELOAD_SECONDS, xf)) {
      inn.dataset.jmTrack = deckKey(upcoming.id, sourceFor(upcoming.id));
      inn.src = sourceFor(upcoming.id);
      inn.load();
      inn.volume = 0;
      inn.playbackRate = rateRef.current;
      (inn as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
    }

    if (xf <= 0 || !s.playing || !upcoming) return;
    if (inn.dataset.jmTrack !== wantedKey) return;
    if (inn.readyState < 3) return; // HAVE_FUTURE_DATA — never fade into an empty buffer
    if (remaining > xf) return;

    const f: Fade = {
      span: Math.max(0.2, remaining),
      startAt: out.currentTime,
      out,
      inn,
      track: upcoming,
      source: sourceFor(upcoming.id),
    };
    fadeRef.current = f;
    inn.volume = 0;
    void inn.play().catch(cancelFade);
  }, [activeEl, advanceFade, cancelFade, engine, promote, sourceFor, standbyEl]);
  tickRef.current = tick;

  // ── source loading ──────────────────────────────────────────────────────
  useEffect(() => {
    const active = activeEl();
    const standby = standbyEl();

    if (!current || !resolvedSource || !active) {
      cancelFade();
      parkDeck(active);
      parkDeck(standby);
      lastRecordedRef.current = null;
      return;
    }

    const key = deckKey(current.id, resolvedSource);
    if (active.dataset.jmTrack === key) {
      // Already the audible source — the engine just caught up with a handover.
      tick();
      return;
    }
    if (standby && standby.dataset.jmTrack === key) {
      // The preload paid off: hand over without re-fetching.
      cancelFade();
      promote(standby, current, resolvedSource);
      return;
    }

    // A deliberate switch — stop any ramp and restart the audible deck in place.
    cancelFade();
    // Switching quality for the same track is not a new listen: carry the
    // position over instead of restarting at 0.
    const sameTrack = active.dataset.jmTrack?.startsWith(`${current.id}|`) ?? false;
    const seekTo = pendingSeekRef.current ?? (sameTrack ? active.currentTime : null);
    pendingSeekRef.current = null;
    active.dataset.jmTrack = key;
    active.src = resolvedSource;
    active.load();
    if (seekTo != null && Number.isFinite(seekTo)) {
      const apply = () => {
        if (active.dataset.jmTrack !== key) return; // source changed before metadata arrived
        try { active.currentTime = Math.max(0, seekTo); } catch { /* metadata race */ }
      };
      if (active.readyState >= 1) apply();
      else active.addEventListener('loadedmetadata', apply, { once: true });
    }
    promote(active, current, resolvedSource);
    tick();
  }, [current, resolvedSource, activeEl, standbyEl, cancelFade, parkDeck, promote, tick]);

  // ── transport ← engine ──────────────────────────────────────────────────
  useEffect(() => {
    const a = activeEl();
    if (!a || !currentId) return;
    if (state.playing) {
      if (a.paused) {
        void a.play().catch((err: DOMException) => {
          engine.pause();
          // Autoplay policy blocks resume without a gesture — stay paused quietly.
          if (err?.name !== 'NotAllowedError') setError(tRef.current('streamPlayFailed'));
        });
      }
      tick();
    } else if (!a.paused) {
      cancelFade(); // a ramp across a pause would leave one deck audible and one not
      a.pause();
    }
  }, [state.playing, currentId, activeEl, cancelFade, engine, tick]);

  /**
   * The deck clock — the only thing that decides when to preload and how far the
   * ramp has come. Media events cannot be that: their cadence belongs to the
   * element, not to us.
   */
  useEffect(() => {
    if (!currentId || !state.playing) return;
    const id = window.setInterval(() => tickRef.current(), DECK_CLOCK_MS);
    return () => window.clearInterval(id);
  }, [currentId, state.playing]);

  useEffect(() => {
    for (const a of [deckARef.current, deckBRef.current]) {
      if (!a) continue;
      a.playbackRate = rate;
      (a as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
    }
  }, [rate, currentId]);

  // ── deck events + media session (attached once per deck) ────────────────
  useEffect(() => {
    const deckA = deckARef.current;
    const deckB = deckBRef.current;
    if (!deckA || !deckB) return;
    const decks: HTMLAudioElement[] = [deckA, deckB];
    // One tap per deck for its whole lifetime, so the equaliser is built once.
    if (!fxRef.current) fxRef.current = new AudioFx(decks);

    const handlers = decks.map((a) => {
      const onTime = () => {
        if (a !== activeEl()) return; // the standby deck is silent; its clock is not the session
        if (!a.seeking) engine.setPosition(a.currentTime);
        tickRef.current(); // react to the seek instantly instead of up to a clock tick later
      };
      const onEnded = () => {
        if (a !== activeEl()) return; // a faded-out deck was already parked
        let claimed = false;
        for (const listener of endedListenersRef.current) {
          if (listener() === true) claimed = true;
        }
        if (claimed) return; // the listener advances (shared room)

        // Gapless handover: if the standby deck already holds the track that
        // follows, promote it before React re-renders — that is the whole gap.
        const upcoming = engine.peekNext(true) as PlayerTrack | null;
        if (upcoming) {
          const source = sourceForRef.current(upcoming.id);
          const key = deckKey(upcoming.id, source);
          const inn = standbyEl();
          if (inn && inn.dataset.jmTrack === key) {
            fadeRef.current = null;
            promote(inn, upcoming, source);
            engine.next(true);
            return;
          }
        }
        const before = engine.current()?.id;
        engine.next(true);
        if (engine.current()?.id === before && engine.getState().playing) {
          a.currentTime = 0; // repeat-one: the same deck restarts in place
          void a.play().catch(() => {});
        }
      };
      const onError = () => {
        if (a !== activeEl()) {
          parkDeck(a); // a failed preload must not poison the next handover
          return;
        }
        engine.pause();
        setError(tRef.current('streamUnplayable'));
      };

      // A listen is counted only once the browser is actually decoding audio —
      // a 404/HTML/blocked stream never fires this.
      const onPlaying = () => {
        if (a !== activeEl()) return;
        const id = a.dataset.jmTrack?.split('|')[0];
        if (!id || lastRecordedRef.current === id) return;
        lastRecordedRef.current = id;
        let profileId: string | undefined;
        try { profileId = localStorage.getItem('jm_profile') || undefined; } catch { /* storage blocked */ }
        void client.post(`/tracks/${id}/plays`, { profileId });
      };

      a.addEventListener('timeupdate', onTime);
      a.addEventListener('ended', onEnded);
      a.addEventListener('error', onError);
      a.addEventListener('playing', onPlaying);
      return () => {
        a.removeEventListener('timeupdate', onTime);
        a.removeEventListener('ended', onEnded);
        a.removeEventListener('error', onError);
        a.removeEventListener('playing', onPlaying);
      };
    });

    if ('mediaSession' in navigator) {
      navigator.mediaSession.setActionHandler('play', () => engine.play());
      navigator.mediaSession.setActionHandler('pause', () => engine.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => engine.prev());
      navigator.mediaSession.setActionHandler('nexttrack', () => engine.next());
      navigator.mediaSession.setActionHandler('seekbackward', () => skipByRef.current(-15));
      navigator.mediaSession.setActionHandler('seekforward', () => skipByRef.current(15));
    }
    return () => { for (const off of handlers) off(); };
  }, [activeEl, engine, parkDeck, promote, standbyEl]);

  // ── prefs (loaded once, then persisted on every change) ─────────────────
  useEffect(() => {
    const stored = readPrefs();
    setPrefs(stored);
    if (stored.eqOn) fxRef.current?.enable(stored.bands);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(id);
  }, [notice]);

  // ── transport commands ──────────────────────────────────────────────────
  const playQueue = useCallback((tracks: PlayerTrack[], startIndex = 0) => {
    setError(null);
    engine.setQueue(tracks, startIndex);
    engine.play();
  }, [engine]);

  const playTrack = useCallback((track: PlayerTrack, list?: PlayerTrack[]) => {
    setError(null);
    const source = list && list.length ? list : [track];
    const index = source.findIndex((x) => x.id === track.id);
    if (index >= 0) {
      engine.setQueue(source, index);
      engine.play();
    } else {
      engine.setQueue([track], 0);
      engine.play();
    }
  }, [engine]);

  const seek = useCallback((seconds: number) => {
    const a = activeEl();
    if (!a) return;
    const duration = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : (current?.duration ?? 0);
    const target = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
    cancelFade();
    a.currentTime = target;
    engine.setPosition(target);
    tickRef.current();
  }, [activeEl, cancelFade, current?.duration, engine]);

  const skipBy = useCallback((seconds: number) => {
    const a = activeEl();
    if (!a) return;
    seek(a.currentTime + seconds);
  }, [activeEl, seek]);
  skipByRef.current = skipBy;

  const stop = useCallback(() => {
    setError(null);
    cancelFade();
    engine.pause();
    engine.setQueue([]);
    for (const a of [deckARef.current, deckBRef.current]) parkDeck(a);
    lastRecordedRef.current = null;
  }, [cancelFade, engine, parkDeck]);

  const setCrossfade = useCallback((seconds: number) => {
    cancelFade();
    setPrefs((prev) => {
      const value = CROSSFADE_CHOICES.includes(seconds) ? seconds : 0;
      const next: AudioPrefs = { ...prev, crossfade: value };
      writePrefs(next);
      return next;
    });
  }, [cancelFade]);

  const setEqOn = useCallback((on: boolean) => {
    const fx = fxRef.current;
    if (on && fx && !fx.enable(prefsRef.current.bands)) {
      setError(tRef.current('eqUnavailable'));
      return;
    }
    if (on) fx?.enable(prefsRef.current.bands);
    else fx?.disable();
    setPrefs((prev) => {
      const next: AudioPrefs = { ...prev, eqOn: on };
      writePrefs(next);
      return next;
    });
  }, []);

  const setEqBands = useCallback((partial: Partial<EqBands>) => {
    setPrefs((prev) => {
      const bands: EqBands = {
        low: clampBand(partial.low ?? prev.bands.low),
        mid: clampBand(partial.mid ?? prev.bands.mid),
        high: clampBand(partial.high ?? prev.bands.high),
      };
      const next: AudioPrefs = { ...prev, bands };
      writePrefs(next);
      fxRef.current?.setBands(bands);
      return next;
    });
  }, []);

  const player = useMemo<PlayerApi>(() => {
    const indexOf = (id: string) => engine.getState().queue.findIndex((t) => t.id === id);
    return {
      state,
      queue,
      current,
      notice,
      error,
      playQueue,
      playTrack,
      playAt: (index) => engine.playAt(index),
      toggle: () => (engine.getState().playing ? engine.pause() : engine.play()),
      pause: () => engine.pause(),
      resume: () => engine.play(),
      stop,
      next: () => engine.next(),
      prev: () => engine.prev(),
      seek,
      skipBy,
      setShuffle: (on) => engine.setShuffle(on),
      setRepeat: (mode) => engine.setRepeat(mode),
      setRate: (value) => setRateState(value),
      setQualityTier: (variantId) => {
        const id = engine.current()?.id;
        setTier(variantId && id ? { trackId: id, variantId } : null);
      },
      crossfade: prefs.crossfade,
      setCrossfade,
      eqOn: prefs.eqOn,
      eqBands: prefs.bands,
      setEqOn,
      setEqBands,
      moveInQueue: (fromId, toId) => {
        const from = indexOf(fromId);
        const to = indexOf(toId);
        if (from >= 0 && to >= 0) engine.move(from, to);
      },
      nudgeInQueue: (id, dir) => {
        const from = indexOf(id);
        if (from >= 0) engine.move(from, from + dir);
      },
      removeFromQueue: (id) => {
        const index = indexOf(id);
        if (index >= 0) {
          engine.removeAt(index);
          tickRef.current();
        }
      },
      onEnded: (listener) => {
        endedListenersRef.current.add(listener);
        return () => { endedListenersRef.current.delete(listener); };
      },
    };
  }, [state, queue, current, notice, error, prefs, playQueue, playTrack, seek, skipBy, stop, setCrossfade, setEqOn, setEqBands, engine]);

  // ── DeviceSync: pull once per session, then push debounced + periodically ─
  useEffect(() => {
    if (!token) { syncReadyRef.current = false; return; }
    syncReadyRef.current = false;
    let cancelled = false;
    void (async () => {
      try {
        const { ok, data } = await client.get<{ snapshot: SyncSnapshot | null }>('/sync');
        const snapshot = data?.snapshot ?? null;
        if (!ok || !snapshot?.trackId) return;
        const ids = (snapshot.queueIds?.length ? snapshot.queueIds : [snapshot.trackId]).slice(0, 100);
        const hydrated = await client.tracks(ids);
        if (!hydrated.ok) return;
        const byId = new Map<string, PlayerTrack>((hydrated.data?.tracks ?? []).map((t) => [t.id, t]));
        if (!byId.has(snapshot.trackId)) return;
        // A page may have queued something before this pull finished (e.g. the
        // room page). An explicit choice wins over the last device's session.
        if (engine.getState().queue.length > 0) return;
        pendingSeekRef.current = Number.isFinite(snapshot.position) ? snapshot.position : 0;
        lastRecordedRef.current = snapshot.trackId;
        engine.restore(snapshot, byId as Map<string, EngineTrack>);
        setNotice(tRef.current('resumedFromDevice'));
      } catch { /* offline: keep the local session */ } finally {
        if (!cancelled) syncReadyRef.current = true;
      }
    })();
    return () => { cancelled = true; };
  }, [token, engine]);

  const pushSync = useCallback(() => {
    if (!token || !syncReadyRef.current) return;
    const s = engine.getState();
    void client.put('/sync', {
      trackId: engine.current()?.id ?? null,
      position: s.position,
      playing: s.playing,
      shuffle: s.shuffle,
      repeat: s.repeat,
      queueIds: s.queue.slice(0, 100).map((t) => t.id),
    });
  }, [token, engine]);

  useEffect(() => {
    if (!token) return;
    const id = setTimeout(pushSync, 800);
    return () => clearTimeout(id);
  }, [token, pushSync, state.queue, state.index, state.playing, state.shuffle, state.repeat]);

  useEffect(() => {
    if (!token) return;
    const id = setInterval(pushSync, 10000);
    return () => clearInterval(id);
  }, [token, pushSync]);

  return (
    <PlayerCtx.Provider value={player}>
      {children}
      {/* Two decks so the next track can buffer while this one plays.
          crossOrigin keeps the stream CORS-visible: a tainted source is silent
          once it is routed through Web Audio (crossfade, equaliser). */}
      <audio ref={deckARef} preload="metadata" crossOrigin="anonymous" hidden />
      <audio ref={deckBRef} preload="auto" crossOrigin="anonymous" hidden />
    </PlayerCtx.Provider>
  );
}
