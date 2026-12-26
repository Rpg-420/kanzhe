'use client';

/**
 * One player for the whole app. Every page drives this provider instead of
 * rendering its own <audio>, so navigation never cuts playback and the queue,
 * shuffle/repeat and DeviceSync state are shared.
 *
 * The provider owns two <audio> decks: one plays the current track, the other is
 * preloaded with the next one so the handover is gapless - and, when a crossfade
 * is set, the two overlap with a volume ramp instead of switching. PlayerEngine
 * remains the source of truth for queue order and transport state.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  PlayerEngine,
  resolveStreamUrl,
  streamProxyUrl,
  sanitizeAudioPrefs,
  clampEqBand,
  EQ_FLAT,
  DEFAULT_AUDIO_PREFS,
  DEFAULT_THEME,
  THEMES,
  loudnessFactor,
  pickVariant,
  type AudioPrefs,
  type EngineTrack,
  type NetworkHint,
  type PlayerState,
  type RepeatMode,
  type StreamVariantLike,
  type SyncSnapshot,
  type ThemePref,
} from '@kanzhe/core';
import { gaplessPlan, gaplessEviction, silenceAwareCrossfade, type GaplessRetention } from '@kanzhe/core';
import { AudioFx, EQ_PRESETS, type EqBands, type EqPresetName } from './audio-graph';
import { cachedWaveform } from './waveform-cache';
import { createPlaybackOwnership, type PlaybackOwnership } from './playback-owner';
import { useLocale } from './i18n';
import { offlineQueue, pinnedSource } from './offline-audio';
import { api as client, mediaAuthHeaders } from './api';
import { resolveTrackSource, useRoutingConfig } from './media-routing';
import {
  WEB_THEME_EVENT,
  applyWebThemeMode,
  readWebThemeMode,
  setWebThemeMode,
  type WebThemeMode,
} from './components/WebThemePicker';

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

/**
 * How often the playhead may notify React. `timeupdate` fires about four times
 * a second; re-rendering the whole tree at that rate is what this file's split
 * exists to prevent, and 250ms is still smooth for a progress bar.
 */
const POSITION_TICK_MS = 250;

const PREFS_KEY = 'jm_audio';

// Parsing and range-safety live in core (`sanitizeAudioPrefs`, unit-tested);
// this wrapper only owns the localStorage side of the round-trip.
/** True inside an embedded WebView (Telegram/Bale in-app browsers, Android wv). */
function isWebView(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if ('TelegramWebviewProxy' in window || 'TelegramWebviewProxyProto' in window) return true;
    const w = window as unknown as { Telegram?: unknown; Bale?: unknown };
    if (w.Telegram || w.Bale) return true;
    return /Telegram|Bale|; wv\)|Android.*Version\/[\d.]+.*Chrome\/[\d.]+ Mobile Safari/i.test(navigator.userAgent);
  } catch {
    return false;
  }
}

function readPrefs(): AudioPrefs {
  if (typeof window === 'undefined') return DEFAULT_AUDIO_PREFS;
  try {
    return sanitizeAudioPrefs(JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}'), CROSSFADE_CHOICES);
  } catch {
    return DEFAULT_AUDIO_PREFS;
  }
}

function writePrefs(prefs: AudioPrefs): void {
  if (typeof window === 'undefined') return;
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage blocked */ }
}

// ── opt-in gapless (Web Audio) ────────────────────────────────────────────
/**
 * Separate flag from the audio prefs: it is deliberately opt-in and hidden
 * behind crossfade === 0. Existing sessions (no key) keep the two-deck path.
 */
const GAPLESS_KEY = 'jm_gapless';
/** Minimum scheduling lead the helper requires before committing a handover. */
const GAPLESS_LOOKAHEAD = 0.08;
/** How many decoded buffers the bounded preload window may hold (see core/gapless). */
const GAPLESS_CACHE_LIMIT = 2;

function readGapless(): boolean {
  if (typeof window === 'undefined') return false;
  try { return localStorage.getItem(GAPLESS_KEY) === '1'; } catch { return false; }
}

function writeGapless(on: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (on) localStorage.setItem(GAPLESS_KEY, '1');
    else localStorage.removeItem(GAPLESS_KEY);
  } catch { /* storage blocked */ }
}

type GaplessContextCtor = new () => AudioContext;

/** Web Audio may be absent (SSR, old browsers); never let that break playback. */
function gaplessContext(): AudioContext | null {
  const w = globalThis as unknown as {
    AudioContext?: GaplessContextCtor;
    webkitAudioContext?: GaplessContextCtor;
  };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  if (!Ctor) return null;
  try { return new Ctor(); } catch { return null; }
}

/** A decoded source the gapless scheduler owns. */
interface GaplessVoice {
  key: string;
  track: PlayerTrack;
  buffer: AudioBuffer;
  source: AudioBufferSourceNode;
  gain: GainNode;
  /** Context that owns `source`/`gain`; its clock is where `startAt` lives. */
  ctx: AudioContext;
  /** AudioContext time passed to `start()` - exact, on the audio clock. */
  startAt: number;
  /** Offset passed to `start()` - how far into the buffer playback begins. */
  offset: number;
  /** Media seconds already elapsed at `clockAt` (enables non-1× rates). */
  mediaAt: number;
  /** AudioContext time when `mediaAt` was sampled. */
  clockAt: number;
  /** Effective playback rate for the current segment. */
  rate: number;
}

function effectivePlaybackRate(rate: number, semitones: number): number {
  return rate * Math.pow(2, semitones / 12);
}

// ── adaptive bitrate ───────────────────────────────────────────────────────
/** The slice of `navigator.connection` the quality decision reads. */
interface ConnectionLike {
  effectiveType?: string;
  saveData?: boolean;
  addEventListener?(type: 'change', listener: () => void): void;
  removeEventListener?(type: 'change', listener: () => void): void;
}

/**
 * `navigator.connection` is Chromium-only (and absent in tests/SSR), so every
 * read goes through here and a missing object simply means "no hint".
 */
function networkConnection(): ConnectionLike | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as Navigator & { connection?: ConnectionLike }).connection ?? null;
}

function readNetworkHint(): NetworkHint {
  const c = networkConnection();
  return { effectiveType: c?.effectiveType ?? null, saveData: c?.saveData === true };
}

/**
 * Quality ladders already fetched in this session, keyed by track id. The list
 * is a property of the archive row, not of the listener, so one request per
 * track is enough - and the cache keeps a re-render from becoming a re-fetch.
 */
const variantCache = new Map<string, StreamVariantLike[]>();
const VARIANT_CACHE_LIMIT = 100;

function rememberVariants(trackId: string, list: StreamVariantLike[]): void {
  if (variantCache.size >= VARIANT_CACHE_LIMIT && !variantCache.has(trackId)) {
    const oldest = variantCache.keys().next();
    if (!oldest.done) variantCache.delete(oldest.value);
  }
  variantCache.set(trackId, list);
}

/** The identity of a deck's loaded source: a track at a specific quality tier. */
const deckKey = (trackId: string, source: string): string => `${trackId}|${source}`;

/**
 * Compare two stream URLs ignoring only the variant tier. Two URLs that differ
 * just in that suffix are the same audio track at different quality tiers -
 * recognising that lets us avoid reloading a song that has already started when
 * the adaptive pick arrives a moment late.
 *
 * Variant ids moved into the path (`/stream/:id/variant/:variantId`) because the
 * CDN drops query strings; both shapes are stripped so cached decks and old
 * query URLs still compare equal.
 */
function withoutVariant(url: string): string {
  return url
    .replace(/\/variant\/[^/?#]+/, '')
    .replace(/([?&])variant=[^&]*/, '$1')
    .replace(/[?&]$/, '');
}

/**
 * Did anything but the playhead change? Only structural changes may re-render
 * `usePlayer()` consumers. `PlayerEngine` treats the queue as copy-on-write, so
 * identity comparison catches every reorder/removal without walking the list.
 */
function sameTransport(a: PlayerState, b: PlayerState): boolean {
  return a.queue === b.queue
    && a.index === b.index
    && a.playing === b.playing
    && a.shuffle === b.shuffle
    && a.repeat === b.repeat;
}

/** What the UI needs from a track; `Track` satisfies it structurally. */
export interface PlayerTrack extends EngineTrack {
  title: string;
  artistName: string;
  artistId?: string;
  coverUrl?: string | null;
  albumTitle?: string | null;
  qualityBitrate?: number;
  slug?: string;
  /** Server-built Hot/CDN URL (only present when mediaRouting.preferHot is on). */
  playbackUrl?: string | null;
  /** Measured loudness (dB) and true peak (0…1) - absent until the API analysed it. */
  gainDb?: number | null;
  peak?: number | null;
}

/**
 * The fields a feed/profile payload can honestly promise about a track. Public
 * rows and activity lists omit `streamUrl`/`duration`; the player resolves the
 * real source from the id (see `resolvePlaybackUrl`), so callers must not invent
 * one. This is the minimal typed shape those pages hand to `playTrack`.
 */
export interface PlayableTrackInput {
  id: string;
  title?: string;
  artistName?: string;
  coverUrl?: string | null;
  duration?: number;
  streamUrl?: string | null;
}

/**
 * Complete a partial API row into a real `PlayerTrack`. When the payload has no
 * stream URL we point at the API's own proxy for that id - the same URL the
 * player would derive anyway - instead of fabricating an empty placeholder.
 */
export function toPlayerTrack(input: PlayableTrackInput): PlayerTrack {
  const streamUrl = typeof input.streamUrl === 'string' ? input.streamUrl.trim() : '';
  return {
    id: input.id,
    title: input.title ?? '',
    artistName: input.artistName ?? '',
    coverUrl: input.coverUrl ?? null,
    duration: input.duration ?? 0,
    streamUrl: streamUrl || streamProxyUrl(input.id, client.baseUrl),
  };
}

/** A live start position is only meaningful when it names a real second. */
function pendingStartFor(
  trackId: string | undefined,
  seconds: number | undefined,
): { trackId: string; seconds: number } | null {
  return trackId && typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
    ? { trackId, seconds }
    : null;
}

interface PlayerApi {
  /**
   * Everything except the playhead. `position` lives behind
   * `usePlayerPosition()` so a 4×/second timeupdate cannot re-render every
   * consumer of this context.
   */
  state: PlayerTransportState;
  queue: PlayerTrack[];
  current: PlayerTrack | null;
  /** Transient message (e.g. resumed on another device); auto-clears. */
  notice: string | null;
  error: string | null;
  /**
   * The audible deck has a source but has not produced data yet - the resolver is
   * still working. A cold chart row takes ~36 s, so the UI must say so instead of
   * showing a play button that appears to do nothing.
   */
  preparingStream: boolean;
  /** Say something in the shared status line (radio results, voice errors). */
  announce(message: string): void;
  /** `startAtSeconds` opens the first track at a live position (radio tune-in). */
  playQueue(tracks: PlayerTrack[], startIndex?: number, startAtSeconds?: number): void;
  playTrack(track: PlayerTrack, list?: PlayerTrack[], startAtSeconds?: number): void;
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
  /** Current playback speed (`1` = normal, `1.5` = 1.5×). */
  rate: number;
  setRate(rate: number): void;
  /** Play a specific quality tier for the current track (`null` = default). */
  setQualityTier(variantId: string | null): void;
  /**
   * The variant adaptive bitrate chose for the current track, or `null` when
   * the listener pinned a tier, the track has no ladder, or the API had none.
   */
  adaptiveQuality: { variantId: string; bitrate: number } | null;
  /** Appearance: `default` (dark palette) or `oled` (pure black). Persisted. */
  theme: ThemePref;
  setTheme(theme: ThemePref): void;
  /** Seconds of overlap between the end of one track and the start of the next. */
  crossfade: number;
  setCrossfade(seconds: number): void;
  /**
   * Opt-in sample-accurate handover (`jm_gapless`). Only active while
   * crossfade is 0; any decode failure leaves the two-deck path in charge.
   */
  gapless: boolean;
  setGapless(on: boolean): void;
  /** Equaliser state; enabling it routes both decks through Web Audio. */
  eqOn: boolean;
  eqBands: EqBands;
  setEqOn(on: boolean): void;
  setEqBands(bands: Partial<EqBands>): void;
  applyEqPreset(name: EqPresetName): void;
  /** Loudness normalisation ("Normalise volume"); persisted with the audio prefs. */
  normaliseOn: boolean;
  setNormalise(on: boolean): void;
  moveInQueue(fromId: string, toId: string): void;
  nudgeInQueue(id: string, dir: -1 | 1): void;
  removeFromQueue(id: string): void;
  /** Queue this track right after the current one; false when it is already queued. */
  queueNext(track: PlayerTrack): boolean;
  /** Append this track to the end of the queue; false when it is already queued. */
  enqueue(track: PlayerTrack): boolean;
  /** Natural end of a track. Returning true claims the event (the caller advances). */
  onEnded(listener: () => boolean | void): () => void;
  /** The playhead right now, without subscribing to it (drift checks, sync push). */
  getPosition(): number;
  /** Live FFT frequency bins from the WebAudio AnalyserNode (returns false if inactive). */
  getFrequencyData(target: Uint8Array<ArrayBuffer>): boolean;
  /** Smoothly duck or restore music volume (e.g. during AI DJ voiceover). */
  duckAudio(active: boolean): void;
  /** Karaoke pitch shift in semitones (-6..+6). */
  pitchSemitones: number;
  setPitchSemitones(semitones: number): void;
  /** Endless smart radio: auto-append recommended tracks when the queue ends. */
  endlessRadio: boolean;
  setEndlessRadio(on: boolean): void;
  /** 3D Spatial Audio widening via WebAudio delay ambience. */
  spatialOn: boolean;
  setSpatialOn(on: boolean): void;
  /** Playback volume (0..1) and mute; persisted per browser. */
  volume: number;
  muted: boolean;
  setVolume(value: number): void;
  toggleMute(): void;
}

/** The transport state minus the playhead - what `usePlayer().state` carries. */
export type PlayerTransportState = Omit<PlayerState, 'position'>;

const PlayerCtx = createContext<PlayerApi | null>(null);

/** Subscribe a page/component to the global player. */
export function usePlayer(): PlayerApi {
  const ctx = useContext(PlayerCtx);
  if (!ctx) throw new Error('usePlayer must be used inside <PlayerProvider>');
  return ctx;
}

/**
 * A tiny external store for the playhead.
 *
 * The engine emits on every `timeupdate`; routing that through the main context
 * re-rendered every consumer of `usePlayer()` four times a second. Here the
 * notifications are coalesced to `POSITION_TICK_MS`, and only the few leaf
 * components that actually paint a progress bar or timestamp subscribe.
 */
interface PositionStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): number;
  getServerSnapshot(): number;
}

function createPositionStore(engine: PlayerEngine): PositionStore {
  const listeners = new Set<() => void>();
  let value = engine.getState().position;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Attached only while something is subscribed - a store nobody reads costs nothing. */
  let detachEngine: (() => void) | null = null;

  const flush = () => {
    timer = null;
    const next = engine.getState().position;
    if (next === value) return; // a seek back to the same spot is not a change
    value = next;
    for (const listener of listeners) listener();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      if (!detachEngine) {
        value = engine.getState().position;
        detachEngine = engine.subscribe(() => {
          if (timer !== null) return; // already scheduled: the flush reads the latest
          timer = setTimeout(flush, POSITION_TICK_MS);
        });
      }
      return () => {
        listeners.delete(listener);
        // React 19 mounts effects twice in development; releasing on the last
        // unsubscribe (instead of a one-shot dispose) keeps that harmless.
        if (listeners.size > 0 || !detachEngine) return;
        detachEngine();
        detachEngine = null;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        value = engine.getState().position; // resync for the next mount
      };
    },
    getSnapshot: () => value,
    // The provider also renders on the server (layout prerender); the playhead
    // there is always the start of the session.
    getServerSnapshot: () => 0,
  };
}

const PositionCtx = createContext<PositionStore | null>(null);

/**
 * The current playback position in seconds, re-rendering only the component
 * that calls it (throttled to ~250ms). Use it for progress bars, timestamps and
 * lyric highlighting; everything else belongs on `usePlayer()`.
 */
export function usePlayerPosition(): number {
  const store = useContext(PositionCtx);
  if (!store) throw new Error('usePlayerPosition must be used inside <PlayerProvider>');
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
}

const readToken = (): string | null => {
  try { return localStorage.getItem('jm_token'); } catch { return null; }
};

/** An in-flight volume ramp from one deck to the other. */
interface Fade {
  /** Media seconds the ramp covers - measured on the outgoing deck's own clock. */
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

  /**
   * The operator's media-routing table. Read once per session from `/config`
   * (revalidated on focus, at most once a minute); every track whose own host
   * is listed plays through the API gateway instead.
   */
  const routing = useRoutingConfig();

  const engineRef = useRef<PlayerEngine | null>(null);
  if (!engineRef.current) engineRef.current = new PlayerEngine();
  const engine = engineRef.current;

  const deckARef = useRef<HTMLAudioElement | null>(null);
  const deckBRef = useRef<HTMLAudioElement | null>(null);
  /** The deck the listener hears; the other one holds the preloaded next track. */
  const activeDeckRef = useRef<'a' | 'b'>('a');
  const fxRef = useRef<AudioFx | null>(null);
  const fadeRef = useRef<Fade | null>(null);

  // ── gapless scheduler state (only touched when the flag is on) ──────────
  /** Lazily created Web Audio context; one per provider, never in SSR. */
  const gaplessCtxRef = useRef<AudioContext | null>(null);
  /** Decoded buffers keyed by the same deck key the <audio> path uses. */
  const gaplessCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
  /** In-flight fetches, so a 250ms clock tick cannot start a dozen decodes. */
  const gaplessPendingRef = useRef<Set<string>>(new Set());
  /** Keys that failed to decode - never retry them in a loop. */
  const gaplessFailedRef = useRef<Set<string>>(new Set());
  /** The source the listener is currently hearing, if it is a buffer source. */
  const gaplessActiveRef = useRef<GaplessVoice | null>(null);
  /** A source started at an exact future time, awaiting its handover. */
  const gaplessArmedRef = useRef<GaplessVoice | null>(null);
  /** Flag turned off mid-voice: finish it, then hand the next track to the decks. */
  const gaplessRetireRef = useRef(false);
  /** Resume point when a buffer voice is paused (buffer sources cannot pause). */
  const gaplessResumeRef = useRef<{ key: string; track: PlayerTrack; buffer: AudioBuffer; at: number } | null>(null);

  const [state, setState] = useState<PlayerState>(() => engine.getState());
  /**
   * Cross-tab ownership: only the lock holder may create audio. Bumped when this
   * tab is handed the lock so the deck effects re-run and load the track the
   * previous owner was playing.
   */
  const ownershipRef = useRef<PlaybackOwnership | null>(null);
  if (!ownershipRef.current) ownershipRef.current = createPlaybackOwnership();
  const [ownerEpoch, setOwnerEpoch] = useState(0);
  /**
   * False until we know whether this tab owns the audio. The deck effects wait for
   * it: a tab that is still asking for the lock must not assign a source, or the
   * very first request of a fresh tab is the duplicate stream this all exists to
   * prevent.
   */
  const [ownershipReady, setOwnershipReady] = useState(false);
  /** True while this tab held the audio on the previous beat. */
  const [error, setError] = useState<string | null>(null);
  const [preparingStream, setPreparingStream] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [rate, setRateState] = useState(1);
  const [pitchSemitones, setPitchSemitonesState] = useState(0);
  const pitchRef = useRef(0);
  pitchRef.current = pitchSemitones;
  const [endlessRadio, setEndlessRadioState] = useState<boolean>(true);
  const endlessRadioRef = useRef(endlessRadio);
  endlessRadioRef.current = endlessRadio;
  const setPitchSemitones = useCallback((semitones: number) => {
    const clamped = Math.max(-6, Math.min(6, Math.round(semitones)));
    setPitchSemitonesState(clamped);
  }, []);
  const setEndlessRadio = useCallback((on: boolean) => {
    setEndlessRadioState(on);
    try { localStorage.setItem('jm_endless_radio', on ? '1' : '0'); } catch { /* ignore */ }
  }, []);
  const [spatialOn, setSpatialOnState] = useState<boolean>(false);
  const spatialRef = useRef(spatialOn);
  spatialRef.current = spatialOn;
  const mutedRef = useRef(false);
  const volumeRef = useRef(0.8);
  const [volumeState, setVolumeState] = useState(0.8);
  const [mutedState, setMutedState] = useState(false);
  const applyVolume = useCallback(() => {
    for (const el of [deckARef.current, deckBRef.current]) {
      if (!el) continue;
      el.volume = volumeRef.current;
      el.muted = mutedRef.current;
    }
    const voice = gaplessActiveRef.current;
    if (voice) {
      try { voice.gain.gain.setValueAtTime(mutedRef.current ? 0 : volumeRef.current, voice.ctx.currentTime); } catch { /* voice ended */ }
    }
  }, []);
  const setVolume = useCallback((value: number) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
    volumeRef.current = clamped;
    setVolumeState(clamped);
    if (clamped > 0) { mutedRef.current = false; setMutedState(false); }
    try {
      localStorage.setItem('jm_volume', String(clamped));
      localStorage.setItem('jm_muted', mutedRef.current ? '1' : '0');
    } catch { /* blocked */ }
    applyVolume();
  }, [applyVolume]);
  const toggleMute = useCallback(() => {
    mutedRef.current = !mutedRef.current;
    setMutedState(mutedRef.current);
    try { localStorage.setItem('jm_muted', mutedRef.current ? '1' : '0'); } catch { /* blocked */ }
    applyVolume();
  }, [applyVolume]);
  const setSpatialOn = useCallback((on: boolean) => {
    spatialRef.current = on;
    setSpatialOnState(on);
    try { localStorage.setItem('jm_spatial', on ? '1' : '0'); } catch { /* ignore */ }
    if (on && !fxRef.current?.enabled) fxRef.current?.enable(readPrefs().bands);
    fxRef.current?.setSpatial(on);
  }, []);
  /** Sound preferences: initialized with defaults for SSR, hydrated on mount. */
  const [prefs, setPrefs] = useState<AudioPrefs>(DEFAULT_AUDIO_PREFS);
  /** Opt-in sample-accurate handover; hydrated on mount from localStorage. */
  const [gapless, setGaplessState] = useState<boolean>(false);
  /** Canonical web appearance (`jm_web_mode`); always wins over legacy prefs.theme. */
  const [webMode, setWebMode] = useState<WebThemeMode>('dark');
  /** Quality tier chosen for the current track, tied to the track it was picked for. */
  const [tier, setTier] = useState<{ trackId: string; variantId: string } | null>(null);
  /**
   * The variant adaptive bitrate settled on, tied to the track it was picked
   * for - a track change must never inherit the previous track's rung.
   */
  const [adaptive, setAdaptive] = useState<{ trackId: string; variantId: string; bitrate: number } | null>(null);
  /**
   * Track id whose adaptive pick has settled (a variant chosen, or ruled out).
   * The source-loading effect waits for this before assigning a URL: otherwise
   * the default source starts and the variant landing moments later calls
   * `load()` again, restarting the song a couple of seconds in.
   */
  const [variantReadyFor, setVariantReadyFor] = useState<string | null>(null);
  /** Bumped by `navigator.connection`'s `change` event to re-run the pick. */
  const [netTick, setNetTick] = useState(0);

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const gaplessEnabledRef = useRef(gapless);
  gaplessEnabledRef.current = gapless;
  const rateRef = useRef(rate);
  rateRef.current = rate;

  /**
   * Position to apply once the new source reports metadata. Tagged with the
   * track it belongs to: a live-station start or a sync resume must never leak
   * onto the next song if the listener skips before metadata arrives.
   */
  const pendingSeekRef = useRef<{ trackId: string; seconds: number } | null>(null);
  /** Suppresses the resume play-event: restoring a session is not a listen. */
  const lastRecordedRef = useRef<string | null>(null);
  /** Playing + promotion can race; an in-flight play event is already claimed. */
  const listenPendingRef = useRef<Set<string>>(new Set());
  /** DeviceSync must not overwrite the server before the pull has finished. */
  const syncReadyRef = useRef(false);
  const endedListenersRef = useRef(new Set<() => boolean | void>());
  const skipByRef = useRef<(seconds: number) => void>(() => { });
  const seekRef = useRef<(seconds: number) => void>(() => { });
  const tickRef = useRef<() => void>(() => { });

  const activeEl = useCallback(
    () => (activeDeckRef.current === 'b' ? deckBRef.current : deckARef.current),
    []);
  const standbyEl = useCallback(
    () => (activeDeckRef.current === 'b' ? deckARef.current : deckBRef.current),
    []);

  /** Deliberate track changes clear the previous stream's sticky failure. */
  const next = useCallback(() => {
    setError(null);
    gaplessResumeRef.current = null;
    engine.next();
  }, [engine]);
  const prev = useCallback(() => {
    setError(null);
    gaplessResumeRef.current = null;
    engine.prev();
  }, [engine]);

  // Only transport changes re-render the tree; the playhead has its own store
  // (see `usePlayerPosition`) so a 4×/second timeupdate costs nothing here.
  useEffect(() => engine.subscribe((next) => {
    setState((prev) => (sameTransport(prev, next) ? prev : next));
  }), [engine]);

  /** The playhead subscription, created once for this engine. */
  const positionStoreRef = useRef<PositionStore | null>(null);
  if (!positionStoreRef.current) positionStoreRef.current = createPositionStore(engine);
  const positionStore = positionStoreRef.current;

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
  /**
   * Reset the variant gate synchronously on a track change (a render-phase
   * update, allowed for the same component). A stale "ready" from the previous
   * track must never let a new track load its URL before its own pick settles.
   */
  useEffect(() => {
    setVariantReadyFor(null);
    // A paused gapless resume point belongs to the track it was paused on.
    if (gaplessResumeRef.current && gaplessResumeRef.current.track.id !== currentId) {
      gaplessResumeRef.current = null;
    }
  }, [currentId]);

  /** The audible track, for effects/callbacks that must not re-bind on every render. */
  const currentRef = useRef<PlayerTrack | null>(current);
  currentRef.current = current;

  /**
   * Bring the Web Audio graph in line with the listener's preferences.
   *
   * Two features share one chain: the equaliser, loudness normalisation, and
   * spatial mode. The graph is only built when one of them actually needs it -
   * otherwise a browser keeps the plain playback path.
   */
  const syncGraph = useCallback((next: AudioPrefs) => {
    const fx = fxRef.current;
    if (!fx) return;
    const track = currentRef.current;
    // In-app WebViews (Telegram/Bale) can keep a freshly created AudioContext
    // suspended until a gesture. A MediaElementSource tap reroutes the element
    // ONLY through that context, which is silence with a moving playhead — so
    // in a WebView automatic loudness normalisation stays on the plain element
    // path. Explicit equaliser / spatial mode still opt in.
    const factor = next.normalise && !isWebView() ? loudnessFactor(track?.gainDb, track?.peak) : 1;
    if (next.eqOn || factor !== 1 || spatialRef.current) {
      // Normalisation/spatial may keep the graph engaged with the EQ off, but it
      // must never keep the previous tone curve alive with it.
      if (!fx.enable(next.eqOn ? next.bands : EQ_FLAT)) {
        // Plain playback is the fallback; only the EQ has something to say.
        if (next.eqOn) setError(tRef.current('eqUnavailable'));
        return;
      }
      fx.setGain(factor, false);
      fx.setSpatial(spatialRef.current);
    } else {
      fx.disable();
    }
  }, []);

  /** The URL a deck must request for a track, honouring the picked tier. */
  const sourceFor = useCallback(
    (track: PlayerTrack) => {
      const offline = pinnedSource(track.id);
      if (offline) return offline;
      // A pinned tier always wins; otherwise the adaptive pick (if it landed on
      // a real variant row) is the rung we ask for. Both live behind the
      // gateway (variants are separate rows the API resolves), so they always
      // go through `/stream`.
      const pinned = tier?.trackId === track.id ? tier.variantId : null;
      const automatic = adaptive?.trackId === track.id ? adaptive.variantId : null;
      const variantId = pinned ?? automatic;
      const useFallback = gatewayFallback.current.has(track.id);
      // The shared resolver also powers offline pins, so the service worker
      // caches exactly the URL the deck requests (including CDN/direct routing).
      return resolveTrackSource(track, routing, client.baseUrl, { variantId, fallback: useFallback });
    },
    [tier, adaptive, routing]);
  /**
   * Tracks that failed to play straight from their CDN and were retried through
   * `/stream/:id`. The audio graph needs CORS, so a CDN that sends no
   * `Access-Control-Allow-Origin` makes a direct load fail outright - the
   * gateway is the only way that track will ever play.
   */
  const gatewayFallback = useRef<Set<string>>(new Set());
  /** The deck handlers live for the provider's lifetime, so they read it through a ref. */
  const sourceForRef = useRef(sourceFor);
  sourceForRef.current = sourceFor;
  /** Same reason: the error handler needs the current mode without re-binding. */
  const routingModeRef = useRef(routing.mode);
  routingModeRef.current = routing.mode;
  const streamCdnRef = useRef(routing.streamCdnUrl);
  streamCdnRef.current = routing.streamCdnUrl;

  const resolvedSource = current ? sourceFor(current) : null;

  // ── deck plumbing ───────────────────────────────────────────────────────
  /** Put a deck back in the garage: silent, unloaded, ready for the next preload. */
  const parkDeck = useCallback((el: HTMLAudioElement | null) => {
    if (!el) return;
    el.pause();
    el.removeAttribute('src');
    el.removeAttribute('data-jm-track');
    el.volume = volumeRef.current;
    el.load();
  }, []);

  /** Abort a ramp and leave exactly one deck audible. */
  const cancelFade = useCallback(() => {
    const f = fadeRef.current;
    if (!f) return;
    fadeRef.current = null;
    f.out.volume = volumeRef.current;
    f.inn.pause();
    f.inn.currentTime = 0;
    f.inn.volume = 0;
  }, []);

  /** Record one audible listen, whether it started on a deck or a buffer source. */
  const recordListen = useCallback((id: string) => {
    const pending = listenPendingRef.current;
    if (!id || lastRecordedRef.current === id || pending.has(id)) return;
    pending.add(id);
    let profileId: string | undefined;
    try { profileId = localStorage.getItem('jm_profile') || undefined; } catch { /* storage blocked */ }
    const st = engine.getState();
    const nextItem = st.queue[st.index + 1];
    if (nextItem?.id) {
      void client.post(`/stream/${encodeURIComponent(nextItem.id)}/prefetch`, {}).catch(() => undefined);
    }
    try {
      if (localStorage.getItem('jm_token')) {
        void client.put('/handoff', {
          trackId: id,
          positionSec: Math.round(st.position || 0),
          deviceName: 'Web Browser',
        }).catch(() => undefined);
      }
    } catch { /* ignore storage errors */ }
    const record = async (attempt: number): Promise<void> => {
      const res = await client.post(`/tracks/${id}/plays`, { profileId });
      if (res.ok) { lastRecordedRef.current = id; return; }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1200));
        return record(1);
      }
      // Give up after one retry; never spam the API for a broken stream.
      lastRecordedRef.current = id;
    };
    void record(0).finally(() => pending.delete(id));
  }, [engine]);

  /** Make `el` the audible deck and hand the listener over to `track`. */
  const promote = useCallback((el: HTMLAudioElement, track: PlayerTrack, _source: string) => {
    const other = el === deckARef.current ? deckBRef.current : deckARef.current;
    fadeRef.current = null;
    activeDeckRef.current = el === deckBRef.current ? 'b' : 'a';
    parkDeck(other);
    el.volume = volumeRef.current;
    el.muted = mutedRef.current;
    el.playbackRate = rateRef.current * Math.pow(2, pitchRef.current / 12);
    (el as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = pitchRef.current === 0;

    // A fresh deck still waits for its `playing` event before a listen counts.
    // A crossfade/standby promotion is already decoding, however, and that event
    // fired while it was not active - claim it here. The shared pending guard
    // keeps a subsequent `playing` event from posting it twice.
    if (!el.paused) recordListen(track.id);

    if ('mediaSession' in navigator) {
      const rawCover = track.coverUrl
        ? (track.coverUrl.startsWith('/api/') ? resolveStreamUrl(track.coverUrl, client.baseUrl) : track.coverUrl)
        : '/icon-192.png';
      let absCover = rawCover;
      try {
        absCover = new URL(rawCover, window.location.origin).href;
      } catch { /* keep rawCover */ }
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artistName,
        album: track.albumTitle ?? tRef.current('appName'),
        artwork: absCover ? [
          { src: absCover, sizes: '256x256', type: 'image/jpeg' },
          { src: absCover, sizes: '512x512', type: 'image/jpeg' },
        ] : [],
      });
      navigator.mediaSession.playbackState = engine.getState().playing ? 'playing' : 'paused';
    }

    fxRef.current?.unlock();
    if (engine.getState().playing && el.paused) void el.play().catch(() => { /* the transport effect retries */ });
  }, [parkDeck, engine, recordListen]);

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
    f.out.volume = (1 - p) * volumeRef.current;
    f.inn.volume = p * volumeRef.current;
    if (p < 1) return;
    promote(f.inn, f.track, f.source);
    engine.next(true); // the engine catches up with what the listener now hears
  }, [engine, promote]);

  // ── opt-in gapless handover (Web Audio) ──────────────────────────────────
  /** Keep the lockscreen in step when a buffer source becomes audible. */
  const gaplessMediaSession = useCallback((track: PlayerTrack) => {
    if (!('mediaSession' in navigator)) return;
    const rawCover = track.coverUrl
      ? (track.coverUrl.startsWith('/api/') ? resolveStreamUrl(track.coverUrl, client.baseUrl) : track.coverUrl)
      : '/icon-192.png';
    let absCover = rawCover;
    try {
      absCover = new URL(rawCover, window.location.origin).href;
    } catch { /* keep rawCover */ }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artistName,
      album: track.albumTitle ?? tRef.current('appName'),
      artwork: absCover ? [
        { src: absCover, sizes: '256x256', type: 'image/jpeg' },
        { src: absCover, sizes: '512x512', type: 'image/jpeg' },
      ] : [],
    });
    navigator.mediaSession.playbackState = 'playing';
  }, []);

  /** Stop a voice; a source that already ended makes this a harmless no-op. */
  const gaplessStop = useCallback((voice: GaplessVoice | null) => {
    if (!voice) return;
    try { voice.source.stop(); } catch { /* already ended */ }
    try { voice.source.disconnect(); } catch { /* already disconnected */ }
    try { voice.gain.disconnect(); } catch { /* already disconnected */ }
  }, []);

  /**
   * Where a decoded source must be connected, and the context that owns it.
   *
   * When the graph is engaged the buffer goes through its bands and loudness
   * trim, and the source has to be built in *that* context (Web Audio cannot
   * connect nodes across contexts). Otherwise it goes straight to the output,
   * exactly as before. The chosen context is remembered so every clock read
   * for a voice stays on the same timeline as its `start()` call.
   */
  const gaplessRoute = useCallback((): { ctx: AudioContext | null; target: AudioNode | null } => {
    const fx = fxRef.current;
    const input = fx?.inputNode ?? null;
    const ctx = input && fx?.context ? fx.context : (gaplessCtxRef.current ?? gaplessContext());
    if (ctx) gaplessCtxRef.current = ctx;
    return { ctx, target: input ?? ctx?.destination ?? null };
  }, []);

  /**
   * Fetch + decode with the *same* resolved URL the deck would use and the
   * same auth header helper the rest of the app uses for raw fetches. Anything
   * that fails (network, CORS, unsupported codec) returns null and the caller
   * stays on the HTMLAudio deck path.
   */
  const gaplessDecode = useCallback(async (key: string, url: string): Promise<AudioBuffer | null> => {
    const cache = gaplessCacheRef.current;
    const hit = cache.get(key);
    if (hit) return hit;
    if (gaplessPendingRef.current.has(key)) return null;
    gaplessPendingRef.current.add(key);
    try {
      const res = await fetch(url, { headers: mediaAuthHeaders(url), redirect: 'error' });
      if (!res.ok) return null;
      const bytes = await res.arrayBuffer();
      const { ctx } = gaplessRoute();
      if (!ctx) return null;
      const buffer = await ctx.decodeAudioData(bytes);
      // Bound the preload window: a decoded track is a whole song in memory,
      // so keep only the buffers the scheduler still needs and evict the
      // oldest of the rest (pure decision lives in core/gapless).
      const retained: GaplessRetention = {
        active: gaplessActiveRef.current?.key ?? null,
        armed: gaplessArmedRef.current?.key ?? null,
        resume: gaplessResumeRef.current?.key ?? null,
        candidate: key,
      };
      for (const stale of gaplessEviction([...cache.keys()], retained, GAPLESS_CACHE_LIMIT)) {
        cache.delete(stale);
      }
      cache.set(key, buffer);
      return buffer;
    } catch {
      return null;
    } finally {
      gaplessPendingRef.current.delete(key);
    }
  }, [gaplessRoute]);

  /** Create a buffer source and *start* it at an exact point on the audio clock. */
  const gaplessStart = useCallback((
    key: string, track: PlayerTrack, buffer: AudioBuffer, when: number, offset: number,
  ): GaplessVoice | null => {
    const { ctx, target } = gaplessRoute();
    if (!ctx || !target) return null;
    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = mutedRef.current ? 0 : volumeRef.current;
      source.connect(gain);
      // Graph engaged: through the bands + loudness trim; otherwise straight
      // to the output, which is the old transparent path.
      gain.connect(target);
      const rate = effectivePlaybackRate(rateRef.current, pitchRef.current);
      source.playbackRate.value = rate;
      source.start(when, offset); // the sample-accurate handover
      return { key, track, buffer, source, gain, ctx, startAt: when, offset, mediaAt: offset, clockAt: when, rate };
    } catch {
      return null;
    }
  }, [gaplessRoute]);

  /** Position of a buffer voice in media seconds, respecting its playback rate. */
  const gaplessPosition = useCallback((voice: GaplessVoice): number => {
    const elapsed = Math.max(0, voice.ctx.currentTime - voice.clockAt);
    return Math.min(voice.buffer.duration, Math.max(0, voice.mediaAt + elapsed * voice.rate));
  }, []);

  /** The opt-in path may only run while on, no crossfade, and not retiring. */
  const gaplessLive = useCallback((): boolean =>
    gaplessEnabledRef.current && prefsRef.current.crossfade === 0 && !gaplessRetireRef.current,
    []);

  /**
   * Keep the old deck quiet at the handover. The scheduled source's `start()`
   * is the sample-accurate part; this timer only stops the previous deck from
   * sounding over it (an <audio> element cannot be stopped from the audio clock).
   */
  const gaplessParkAt = useCallback((when: number, voice: GaplessVoice) => {
    window.setTimeout(() => {
      if (gaplessArmedRef.current !== voice && gaplessActiveRef.current !== voice) return;
      parkDeck(deckARef.current);
      parkDeck(deckBRef.current);
    }, Math.max(0, (when - voice.ctx.currentTime) * 1000));
  }, [parkDeck]);

  /**
   * Preload + schedule the upcoming track. Returns false when the deck path
   * must stay in charge (no next track, a decode failure, no Web Audio).
   */
  const gaplessSchedule = useCallback((cur: PlayerTrack, remainingMedia: number): boolean => {
    if (!gaplessLive()) return false;
    const rate = effectivePlaybackRate(rateRef.current, pitchRef.current);
    // Remaining media seconds converted to wall-clock seconds at the current rate.
    const remainingWall = remainingMedia / rate;
    if (remainingWall > PRELOAD_SECONDS) return false;
    const { ctx } = gaplessRoute();
    if (!ctx) return false;
    const next = engine.peekNext(true) as PlayerTrack | null;
    const upcoming = next && next.id !== cur.id ? next : null;
    if (!upcoming) return false; // repeat-one / end of queue: the deck path handles it
    const url = sourceForRef.current(upcoming);
    const key = deckKey(upcoming.id, url);
    if (gaplessFailedRef.current.has(key)) return false;
    const buffer = gaplessCacheRef.current.get(key);
    if (!buffer) {
      // Until decode resolves the deck keeps its own standby preload, so a
      // failure here changes nothing for the listener.
      void gaplessDecode(key, url).then((decoded) => {
        if (!decoded) gaplessFailedRef.current.add(key);
      });
      return false;
    }
    const plan = gaplessPlan(remainingWall, buffer.duration / rate, GAPLESS_LOOKAHEAD);
    if (!plan) return false;
    // `plan.offset` is wall-clock lateness; AudioBufferSourceNode.start expects
    // a media offset, so convert back at the current rate.
    const offset = Math.min(buffer.duration, plan.offset * rate);
    const when = ctx.currentTime + plan.scheduleAt;
    const voice = gaplessStart(key, upcoming, buffer, when, offset);
    if (!voice) { gaplessFailedRef.current.add(key); return false; }
    gaplessArmedRef.current = voice;
    gaplessParkAt(when, voice);
    return true;
  }, [engine, gaplessDecode, gaplessLive, gaplessParkAt, gaplessRoute, gaplessStart, sourceForRef]);

  /**
   * The gapless clock, called from `tick()`. True means the Web Audio path owns
   * the handover and the deck crossfade logic must stand down for this tick.
   */
  const gaplessTick = useCallback((cur: PlayerTrack, remaining: number): boolean => {
    // No voice to finish and the opt-in path inactive: stay on the decks and
    // do not even construct an AudioContext for listeners who never use it.
    if (!gaplessLive() && !gaplessArmedRef.current && !gaplessActiveRef.current) return false;
    const { ctx } = gaplessRoute();
    if (!ctx) return false;

    const armed = gaplessArmedRef.current;
    if (armed) {
      if (armed.ctx.currentTime < armed.startAt) return true; // waiting for the exact instant
      gaplessArmedRef.current = null;
      gaplessStop(gaplessActiveRef.current);
      gaplessActiveRef.current = armed;
      parkDeck(deckARef.current);
      parkDeck(deckBRef.current);
      let claimed = false;
      for (const listener of endedListenersRef.current) {
        if (listener() === true) claimed = true;
      }
      if (!claimed) engine.next(true);
      engine.setPosition(0);
      recordListen(armed.track.id);
      gaplessMediaSession(armed.track);
      if (armed.ctx.state === 'suspended') void armed.ctx.resume().catch(() => undefined);
      return true;
    }

    const active = gaplessActiveRef.current;
    if (active) {
      if (active.track.id !== cur.id) {
        // A manual next/prev moved the queue: hand back to the decks.
        gaplessStop(active);
        gaplessActiveRef.current = null;
        return false;
      }
      const pos = gaplessPosition(active);
      const left = Math.max(0, active.buffer.duration - pos);
      engine.setPosition(pos);
      if (left <= 0.02) {
        // The voice ran out with no scheduled successor (queue end, decode
        // failure, or the flag was turned off): advance and let a deck take over.
        gaplessStop(active);
        gaplessActiveRef.current = null;
        if (engine.getState().playing) {
          let claimed = false;
          for (const listener of endedListenersRef.current) {
            if (listener() === true) claimed = true;
          }
          if (!claimed) engine.next(true);
        }
        return false;
      }
      // While retiring, an in-flight voice still owns the audio; we just stop
      // scheduling successors and hand the following track to the decks.
      if (!gaplessLive()) return true;
      return gaplessSchedule(cur, left);
    }
    if (!gaplessLive()) return false;
    return gaplessSchedule(cur, remaining);
  }, [engine, gaplessLive, gaplessMediaSession, gaplessPosition, gaplessRoute, gaplessSchedule, gaplessStop, parkDeck, recordListen]);

  /**
   * The preload + crossfade controller, driven by the active deck's clock.
   * Called on every timeupdate and whenever the session changes.
   */
  const tick = useCallback(() => {
    // A remote tab must not preload or ramp the next track: that is a second
    // stream of the same audio, which is exactly the duplication this guards.
    if (!ownershipReady || !ownershipRef.current?.isOwner()) return;
    const out = activeEl();
    const inn = standbyEl();
    if (!out || !inn) return;

    const s = engine.getState();
    const cur = s.index >= 0 ? (s.queue[s.index] as PlayerTrack | undefined) : undefined;
    if (!cur) return;

    const duration = Number.isFinite(out.duration) && out.duration > 0 ? out.duration : cur.duration;
    if (!(duration > 0)) {
      if (gaplessActiveRef.current || gaplessArmedRef.current) {
        gaplessTick(cur, 0);
      }
      return;
    }
    const remaining = duration - out.currentTime;
    const configuredXf = prefsRef.current.crossfade;
    // A track that already fades into silence needs less overlap; the cached
    // waveform is the same data the seek bar draws, so no extra request.
    const xf = silenceAwareCrossfade(cachedWaveform(cur.id), configuredXf, duration);

    // Opt-in gapless takes the handover off the deck clock. When it cannot run
    // (flag off, crossfade on, no Web Audio, decode failed) this is a no-op and
    // the existing deck logic below continues exactly as before.
    if (gaplessTick(cur, remaining)) return;

    if (fadeRef.current) {
      advanceFade();
      return; // the ramp owns the decks until the handover
    }

    const next = engine.peekNext(true) as PlayerTrack | null;
    // A wrap onto the track already playing (repeat on a one-song queue) is a
    // restart, not a handover - crossfading it would layer the song on itself.
    const upcoming = next && next.id !== cur.id ? next : null;
    const wantedKey = upcoming ? deckKey(upcoming.id, sourceFor(upcoming)) : null;

    // Preload ahead of the crossfade window so the standby deck is buffered by
    // the time the ramp starts; `readyState` decides whether it is ready to play.
    if (upcoming && inn.dataset.jmTrack !== wantedKey && remaining <= Math.max(PRELOAD_SECONDS, xf)) {
      inn.dataset.jmTrack = deckKey(upcoming.id, sourceFor(upcoming));
      inn.src = sourceFor(upcoming);
      inn.load();
      inn.volume = 0;
      inn.muted = mutedRef.current;
      inn.playbackRate = rateRef.current * Math.pow(2, pitchRef.current / 12);
      (inn as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = pitchRef.current === 0;
    }

    if (xf <= 0 || !s.playing || !upcoming) return;
    if (inn.dataset.jmTrack !== wantedKey) return;
    if (inn.readyState < 3) return; // HAVE_FUTURE_DATA - never fade into an empty buffer
    if (remaining > xf) return;

    const f: Fade = {
      span: Math.max(0.2, remaining),
      startAt: out.currentTime,
      out,
      inn,
      track: upcoming,
      source: sourceFor(upcoming),
    };
    fadeRef.current = f;
    inn.volume = 0;
    void inn.play().catch(cancelFade);
  }, [activeEl, advanceFade, cancelFade, engine, gaplessTick, sourceFor, standbyEl, ownershipReady]);
  tickRef.current = tick;

  // ── source loading ──────────────────────────────────────────────────────
  useEffect(() => {
    // Only the owning tab loads audio. This is the guard that stops ten tabs from
    // each pulling their own copy of the same track.
    if (!ownershipReady || !ownershipRef.current?.isOwner()) return;
    const active = activeEl();
    const standby = standbyEl();

    if (!current || !resolvedSource || !active) {
      cancelFade();
      parkDeck(active);
      parkDeck(standby);
      lastRecordedRef.current = null;
      return;
    }

    // A manual track change invalidates any scheduled successor and any active
    // voice that belongs to the previous track, so an old armed source cannot
    // sound over the newly selected one.
    if (gaplessArmedRef.current && gaplessArmedRef.current.track.id !== current.id) {
      gaplessStop(gaplessArmedRef.current);
      gaplessArmedRef.current = null;
    }
    if (gaplessActiveRef.current && gaplessActiveRef.current.track.id !== current.id) {
      gaplessStop(gaplessActiveRef.current);
      gaplessActiveRef.current = null;
    }

    // Wait for the adaptive pick for THIS track to settle before assigning a
    // source. Without the gate the default URL starts, then the chosen variant
    // arrives and `load()` restarts the song from the beginning.
    if (variantReadyFor !== current.id) return;

    const key = deckKey(current.id, resolvedSource);
    // A scheduled buffer source is the audible source for this track: leave
    // the decks parked and let the clock effect drive position/scheduling.
    if (gaplessActiveRef.current?.track.id === current.id) {
      cancelFade();
      parkDeck(active);
      parkDeck(standby);
      tick();
      return;
    }
    if (active.dataset.jmTrack === key) {
      // Already the audible source - the engine just caught up with a handover.
      tick();
      return;
    }
    if (standby && standby.dataset.jmTrack === key) {
      // The preload paid off: hand over without re-fetching. A pending live
      // start still has to move the preloaded deck's playhead.
      cancelFade();
      const preloadedSeek =
        pendingSeekRef.current?.trackId === current.id ? pendingSeekRef.current.seconds : null;
      if (preloadedSeek != null && Number.isFinite(preloadedSeek)) {
        const applyPreloaded = () => {
          if (pendingSeekRef.current?.trackId === current.id) pendingSeekRef.current = null;
          try { standby.currentTime = Math.max(0, preloadedSeek); } catch { /* metadata race */ }
        };
        if (standby.readyState >= 1) applyPreloaded();
        else standby.addEventListener('loadedmetadata', applyPreloaded, { once: true });
      }
      promote(standby, current, resolvedSource);
      return;
    }

    // The adaptive pick can land just after a crossfade handed us a deck that
    // is already playing this track's default URL. Only the quality suffix
    // changed: reloading here would restart a song the listener can hear.
    // A pinned tier is a deliberate switch and still reloads below.
    const loaded = active.dataset.jmTrack;
    if (
      tier?.trackId !== current.id &&
      pendingSeekRef.current?.trackId !== current.id &&
      loaded?.startsWith(`${current.id}|`) &&
      withoutVariant(loaded.slice(current.id.length + 1)) === withoutVariant(resolvedSource)
    ) {
      active.dataset.jmTrack = key;
      tick();
      return;
    }

    // A deliberate switch - stop any ramp and restart the audible deck in place.
    cancelFade();
    // Switching quality for the same track is not a new listen: carry the
    // position over instead of restarting at 0.
    const sameTrack = active.dataset.jmTrack?.startsWith(`${current.id}|`) ?? false;
    // Only a pending seek tagged with this exact track may move the playhead;
    // anything left over from another row is stale and ignored.
    const pendingSeek =
      pendingSeekRef.current?.trackId === current.id ? pendingSeekRef.current.seconds : null;
    const seekTo = pendingSeek ?? (sameTrack ? active.currentTime : null);
    active.dataset.jmTrack = key;
    active.src = resolvedSource;
    active.load();
    if (seekTo != null && Number.isFinite(seekTo)) {
      const apply = () => {
        // Source changed before metadata arrived: leave the pending start in
        // place so the replacement load (e.g. the gateway retry below) applies it.
        if (active.dataset.jmTrack !== key) return;
        if (pendingSeek != null && pendingSeekRef.current?.trackId === current.id) {
          pendingSeekRef.current = null;
        }
        try { active.currentTime = Math.max(0, seekTo); } catch { /* metadata race */ }
      };
      if (active.readyState >= 1) apply();
      else active.addEventListener('loadedmetadata', apply, { once: true });
    }
    promote(active, current, resolvedSource);
    tick();
  }, [current, resolvedSource, variantReadyFor, tier, activeEl, standbyEl, cancelFade, parkDeck, promote, tick, ownerEpoch, ownershipReady, gaplessStop]);

  // ── preparing (cold resolve) ────────────────────────────────────────────
  // A chart row's streamUrl is a resolver path: pressing play starts a search that
  // can take half a minute before the first byte. These events mark that window so
  // the dock can say "preparing" instead of showing a play button that looks dead.
  useEffect(() => {
    const els = [activeEl(), standbyEl()].filter((el): el is HTMLAudioElement => Boolean(el));
    if (els.length === 0) return;
    const listeners = els.map((el) => {
      const started = () => { if (el === activeEl()) setPreparingStream(true); };
      const ready = () => { if (el === activeEl()) setPreparingStream(false); };
      el.addEventListener('loadstart', started);
      el.addEventListener('waiting', started);
      el.addEventListener('stalled', started);
      el.addEventListener('canplay', ready);
      el.addEventListener('playing', ready);
      el.addEventListener('error', ready);
      el.addEventListener('emptied', ready);
      return () => {
        el.removeEventListener('loadstart', started);
        el.removeEventListener('waiting', started);
        el.removeEventListener('stalled', started);
        el.removeEventListener('canplay', ready);
        el.removeEventListener('playing', ready);
        el.removeEventListener('error', ready);
        el.removeEventListener('emptied', ready);
      };
    });
    return () => {
      for (const off of listeners) off();
    };
    // `currentId` is the dependency that matters: the decks may not exist yet on
    // the first run, and this is what re-attaches once a track is actually loaded.
  }, [activeEl, standbyEl, currentId]);

  // A dead resolver must not leave a spinner forever: the cap is longer than the
  // slowest measured resolve (~40 s) and only clears the visual state.
  useEffect(() => {
    if (!preparingStream) return;
    const timer = setTimeout(() => setPreparingStream(false), 60_000);
    return () => clearTimeout(timer);
  }, [preparingStream]);

  // ── transport ← engine ──────────────────────────────────────────────────
  useEffect(() => {
    const a = activeEl();
    if (!a || !currentId) return;
    // The remote tabs mirror the owner's transport but never start a deck.
    if (!ownershipReady || !ownershipRef.current?.isOwner()) {
      if (!a.paused) a.pause();
      return;
    }

    // Pausing must also cancel an already-scheduled successor; otherwise it
    // would start audibly while the transport is stopped.
    if (!state.playing && gaplessArmedRef.current) {
      gaplessStop(gaplessArmedRef.current);
      gaplessArmedRef.current = null;
    }

    // A buffer voice owns this track: buffer sources cannot pause, so stopping
    // it saves the position and resuming rebuilds it at that exact offset.
    const voice = gaplessActiveRef.current;
    if (voice && voice.track.id === currentId) {
      if (state.playing) {
        if (voice.ctx.state === 'suspended') void voice.ctx.resume().catch(() => undefined);
        tick();
      } else {
        gaplessResumeRef.current = {
          key: voice.key, track: voice.track, buffer: voice.buffer, at: gaplessPosition(voice),
        };
        gaplessStop(voice);
        gaplessActiveRef.current = null;
      }
      return;
    }
    const resume = gaplessResumeRef.current;
    if (state.playing && resume && resume.track.id === currentId) {
      gaplessResumeRef.current = null;
      const { ctx } = gaplessRoute();
      if (ctx?.state === 'suspended') void ctx.resume().catch(() => undefined);
      const rebuilt = gaplessStart(
        resume.key, resume.track, resume.buffer,
        ctx?.currentTime ?? 0, Math.min(resume.at, resume.buffer.duration),
      );
      if (rebuilt) {
        gaplessActiveRef.current = rebuilt;
        engine.setPosition(resume.at);
        recordListen(rebuilt.track.id);
      }
      tick();
      return;
    }

    if (state.playing) {
      // The source is assigned only once the variant pick settles; until then
      // the deck holds no source for this track. `promote()` starts it then, so
      // calling play() here would only reject against an empty element.
      if (!(a.dataset.jmTrack?.startsWith(`${currentId}|`) ?? false)) return;
      if (a.paused) {
        void a.play().catch((err: DOMException) => {
          engine.pause();
          // Autoplay policy blocks resume without a gesture - stay paused quietly.
          if (err?.name !== 'NotAllowedError') setError(tRef.current('streamPlayFailed'));
        });
      }
      tick();
    } else if (!a.paused) {
      cancelFade(); // a ramp across a pause would leave one deck audible and one not
      a.pause();
    }
  }, [state.playing, currentId, activeEl, cancelFade, engine, gaplessPosition, gaplessRoute, gaplessStart, gaplessStop, recordListen, tick, ownerEpoch, ownershipReady]);

  /**
   * The deck clock - the only thing that decides when to preload and how far the
   * ramp has come. Media events cannot be that: their cadence belongs to the
   * element, not to us.
   */
  useEffect(() => {
    if (!currentId || !state.playing) return;
    const id = window.setInterval(() => tickRef.current(), DECK_CLOCK_MS);
    return () => window.clearInterval(id);
  }, [currentId, state.playing]);

  useEffect(() => {
    const effectiveRate = effectivePlaybackRate(rate, pitchSemitones);
    const keepPitch = pitchSemitones === 0;
    for (const a of [deckARef.current, deckBRef.current]) {
      if (!a) continue;
      a.playbackRate = effectiveRate;
      (a as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = keepPitch;
    }
    // An armed successor's start instant was computed at the old rate. Cancel
    // it; the next tick reschedules from the current media position and rate.
    if (gaplessArmedRef.current) {
      gaplessStop(gaplessArmedRef.current);
      gaplessArmedRef.current = null;
    }
    const voice = gaplessActiveRef.current;
    if (voice) {
      // Re-anchor the media clock at the rate-change boundary before applying
      // the new rate, so progress and scheduling never jump by the old rate.
      const position = gaplessPosition(voice);
      voice.mediaAt = position;
      voice.clockAt = voice.ctx.currentTime;
      voice.rate = effectiveRate;
      try {
        voice.source.playbackRate.setValueAtTime(effectiveRate, voice.ctx.currentTime);
      } catch { /* the source already ended */ }
    }
  }, [rate, pitchSemitones, currentId, gaplessPosition, gaplessStop]);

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
        if (!a.seeking) {
          engine.setPosition(a.currentTime);
          if ('mediaSession' in navigator && typeof navigator.mediaSession.setPositionState === 'function') {
            const dur = a.duration;
            if (Number.isFinite(dur) && dur > 0 && Number.isFinite(a.currentTime)) {
              try {
                navigator.mediaSession.setPositionState({
                  duration: dur,
                  playbackRate: a.playbackRate || 1,
                  position: Math.min(dur, Math.max(0, a.currentTime)),
                });
              } catch { /* ignore mediaSession sync transient error */ }
            }
          }
        }
        tickRef.current(); // react to the seek instantly instead of up to a clock tick later
      };
      const onEnded = () => {
        if (a !== activeEl()) return; // a faded-out deck was already parked
        // A scheduled Web Audio source owns this handover; promoting a deck
        // here would play the next track twice.
        if (gaplessArmedRef.current) return;
        let claimed = false;
        for (const listener of endedListenersRef.current) {
          if (listener() === true) claimed = true;
        }
        if (claimed) return; // the listener advances (shared room)

        // Gapless handover: if the standby deck already holds the track that
        // follows, promote it before React re-renders - that is the whole gap.
        const upcoming = engine.peekNext(true) as PlayerTrack | null;
        if (upcoming) {
          const source = sourceForRef.current(upcoming);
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
          void a.play().catch(() => { });
          return;
        }
        // Endless Smart Radio: if we were on the last track (repeat off) and no upcoming track exists,
        // fetch a recommended track and continue playback seamlessly.
        if (!upcoming && engine.getState().repeat === 'off' && endlessRadioRef.current && before) {
          const queueSnapshot = engine.getState().queue;
          const seenIds = new Set(queueSnapshot.map((t) => t.id));
          void (async () => {
            try {
              const recRes = await client.get<{ tracks?: PlayerTrack[] }>(`/tracks/${encodeURIComponent(before)}/similar`, { limit: 8 });
              let candidates = recRes.ok ? (recRes.data?.tracks ?? []) : [];
              if (candidates.length === 0) {
                const fallbackRes = await client.get<{ tracks?: PlayerTrack[] }>('/tracks', { limit: 15 });
                candidates = fallbackRes.ok ? (fallbackRes.data?.tracks ?? []) : [];
              }
              const latest = engine.getState();
              if (latest.queue !== queueSnapshot || engine.current()?.id !== before) return;
              const nextTrack = candidates.find((t: PlayerTrack) => !seenIds.has(t.id));
              if (nextTrack) {
                engine.enqueue(nextTrack);
                engine.next(true);
              }
            } catch { /* ignore transient radio fetch failures */ }
          })();
        }
      };
      const onError = () => {
        if (a !== activeEl()) {
          parkDeck(a); // a failed preload must not poison the next handover
          return;
        }
        // Direct mode can fail for a reason the listener cannot fix: a CDN that
        // sends no CORS headers refuses the media element outright (the graph
        // needs CORS). Retry that track through our gateway once - and remember
        // it, so the rest of the queue does not hit the same wall.
        const failedId = a.dataset.jmTrack?.split('|')[0];
        const cur = engine.current();
        if (
          failedId && cur && cur.id === failedId &&
          (routingModeRef.current === 'direct' || Boolean(streamCdnRef.current)) &&
          !gatewayFallback.current.has(failedId)
        ) {
          gatewayFallback.current.add(failedId);
          a.dataset.jmTrack = deckKey(failedId, streamProxyUrl(failedId, client.baseUrl));
          a.src = streamProxyUrl(failedId, client.baseUrl);
          a.load();
          // A failed first load may have dropped a live start position (radio
          // tune-in). Re-apply it on the gateway retry so the listener still
          // joins the broadcast at the right second.
          const pending = pendingSeekRef.current;
          const liveStart = pending && pending.trackId === failedId ? pending.seconds : null;
          if (liveStart != null && Number.isFinite(liveStart)) {
            const retryKey = a.dataset.jmTrack;
            const applyStart = () => {
              if (a.dataset.jmTrack !== retryKey) return;
              if (pendingSeekRef.current?.trackId === failedId) pendingSeekRef.current = null;
              try { a.currentTime = Math.max(0, liveStart); } catch { /* metadata race */ }
            };
            if (a.readyState >= 1) applyStart();
            else a.addEventListener('loadedmetadata', applyStart, { once: true });
          }
          void a.play().catch(() => { });
          return;
        }
        engine.pause();
        setError(tRef.current('streamUnplayable'));
      };

      // A listen is counted only once the browser is actually decoding audio -
      // a 404/HTML/blocked stream never fires this. `recordListen` also handles
      // an already-playing crossfade deck at promotion, with the same claim guard.
      const onPlaying = () => {
        if (a !== activeEl()) return;
        const id = a.dataset.jmTrack?.split('|')[0];
        if (id) recordListen(id);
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
      navigator.mediaSession.playbackState = engine.getState().playing ? 'playing' : 'paused';
      navigator.mediaSession.setActionHandler('play', () => {
        if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
        engine.play();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
        engine.pause();
      });
      navigator.mediaSession.setActionHandler('previoustrack', prev);
      navigator.mediaSession.setActionHandler('nexttrack', next);
      navigator.mediaSession.setActionHandler('seekbackward', () => skipByRef.current(-15));
      navigator.mediaSession.setActionHandler('seekforward', () => skipByRef.current(15));
      try {
        navigator.mediaSession.setActionHandler('seekto', (details) => {
          if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
            seekRef.current(details.seekTime);
          }
        });
      } catch { /* unsupported action */ }
    }
    // Mobile WebViews (Telegram/Bale in-app browsers) may start the AudioContext
    // suspended until a user gesture. Once a deck is tapped through
    // `createMediaElementSource`, its output only goes through that context, so
    // the element keeps advancing in silence. Resume from the first gesture
    // anywhere and whenever a deck reports it is playing.
    const unlockAudio = () => {
      fxRef.current?.unlock();
      const g = gaplessCtxRef.current;
      if (g && g.state === 'suspended') void g.resume().catch(() => undefined);
    };
    const gestureEvents: Array<keyof WindowEventMap> = ['pointerdown', 'touchstart', 'keydown', 'click'];
    for (const ev of gestureEvents) window.addEventListener(ev, unlockAudio, { capture: true, passive: true });
    for (const a of decks) a.addEventListener('playing', unlockAudio);
    handlers.push(() => {
      for (const ev of gestureEvents) window.removeEventListener(ev, unlockAudio, { capture: true } as EventListenerOptions);
      for (const a of decks) a.removeEventListener('playing', unlockAudio);
    });
    return () => { for (const off of handlers) off(); };
  }, [activeEl, engine, next, parkDeck, prev, promote, recordListen, standbyEl]);

  // ── prefs (loaded once, then persisted on every change) ─────────────────
  useEffect(() => {
    const stored = readPrefs();
    const g = readGapless();
    let endless = true;
    let spatial = false;
    try {
      endless = localStorage.getItem('jm_endless_radio') !== '0';
      spatial = localStorage.getItem('jm_spatial') === '1';
    } catch { /* storage blocked */ }
    gaplessEnabledRef.current = g;
    endlessRadioRef.current = endless;
    spatialRef.current = spatial;
    setPrefs(stored);
    setGaplessState(g);
    setEndlessRadioState(endless);
    setSpatialOnState(spatial);
    try {
      // `Number(null)` is 0: without this guard every fresh browser / WebView
      // (no saved jm_volume) started muted at volume 0 — a moving playhead with
      // no sound.
      const savedVolume = localStorage.getItem('jm_volume');
      const v = savedVolume === null ? NaN : Number(savedVolume);
      if (Number.isFinite(v) && v >= 0 && v <= 1) {
        volumeRef.current = v;
        setVolumeState(v);
      }
      if (localStorage.getItem('jm_muted') === '1') {
        mutedRef.current = true;
        setMutedState(true);
      }
    } catch { /* storage blocked */ }
    applyVolume();
    syncGraph(stored);
  }, [syncGraph, applyVolume]);

  /**
   * Re-level on every track change and whenever either preference moves.
   * `syncGraph` reads the live track through a ref, so the listed fields are
   * what actually decide whether the graph is engaged.
   */
  useEffect(() => {
    syncGraph(prefs);
  }, [syncGraph, prefs, spatialOn, currentId, current?.gainDb, current?.peak]);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(id);
  }, [notice]);

  // ── adaptive bitrate ────────────────────────────────────────────────────
  /** Re-pick when the browser reports a different network (Chromium only). */
  useEffect(() => {
    const c = networkConnection();
    if (!c?.addEventListener) return;
    const onChange = () => setNetTick((n) => n + 1);
    c.addEventListener('change', onChange);
    return () => c.removeEventListener?.('change', onChange);
  }, []);

  /**
   * Choose a quality rung for the track that just started, unless the listener
   * pinned one. The fetch is per track (module cache), the pick is pure
   * (`pickVariant` in core), and a failed or empty answer leaves `adaptive`
   * null so the default URL plays exactly as it did before this existed.
   */
  useEffect(() => {
    // A pinned tier is a promise: never second-guess it. Settling immediately
    // is fine here - the pinned source is already known and needs no fetch.
    const pinned = tier !== null && tier.trackId === currentId;
    if (!currentId || pinned) {
      setAdaptive(null);
      setVariantReadyFor(currentId);
      return;
    }
    const trackId = currentId;
    let cancelled = false;
    let settled = false;
    // A hung request must not hold playback hostage: after a short grace period
    // settle on the default URL. A late answer from that request is ignored.
    const timer = setTimeout(() => {
      if (!settled) { settled = true; setVariantReadyFor(trackId); }
    }, 2500);
    const finish = () => {
      if (settled) { clearTimeout(timer); return false; }
      settled = true;
      clearTimeout(timer);
      return true;
    };

    const apply = (list: StreamVariantLike[]): void => {
      if (cancelled || !finish()) return;
      // The synthetic `default` row is the track's own streamUrl, not a rung:
      // it would tie with the top tier and, asked for as `?variant=default`,
      // 404. The ladder is the stored variant rows; no rung means the default
      // URL plays, which is exactly what the default row would have given.
      const picked = pickVariant(list.filter((v) => v.id !== 'default'), readNetworkHint());
      const chosen = picked ? { trackId, variantId: picked.id, bitrate: picked.bitrate } : null;
      setAdaptive((prev) => (
        prev && chosen && prev.trackId === chosen.trackId && prev.variantId === chosen.variantId ? prev : chosen
      ));
      // Both updates batch into one render, so the source effect sees the
      // settled gate and the final URL together - one assignment, one load.
      setVariantReadyFor(trackId);
    };

    const cached = variantCache.get(trackId);
    if (cached) { apply(cached); return () => { cancelled = true; clearTimeout(timer); }; }

    // Unblock playback immediately on the default URL instead of stalling for up
    // to 2.5s while the variant ladder is fetched; the ladder still populates
    // the cache in the background for quality switching and subsequent plays.
    setVariantReadyFor(trackId);

    void client.get<{ variants: StreamVariantLike[] }>(`/tracks/${trackId}/variants`)
      .then(({ ok, data }) => {
        if (cancelled) return;
        const list = ok && Array.isArray(data?.variants) ? data.variants : [];
        if (ok) rememberVariants(trackId, list);
        apply(list);
      })
      .catch(() => {
        if (cancelled || !finish()) return;
        setVariantReadyFor(trackId);
      });

    return () => { cancelled = true; clearTimeout(timer); };
  }, [currentId, tier, netTick]);

  // The native shell has a "cycle quality" menu item; it dispatches this event
  // into the webview. The player owns the actual variant list and state.
  useEffect(() => {
    const onCycle = () => {
      const id = engine.current()?.id;
      if (!id) return;
      const list = (variantCache.get(id) ?? []).filter((variant) => variant.id !== 'default');
      if (list.length < 2) { setNotice(tRef.current('noResults')); return; }
      const current = tier?.trackId === id ? tier.variantId : null;
      const index = list.findIndex((variant) => variant.id === current);
      const next = list[(index + 1) % list.length];
      setTier({ trackId: id, variantId: next.id });
      setNotice(`${tRef.current('quality')}: ${next.bitrate} kbps`);
    };
    window.addEventListener('jm-cycle-quality', onCycle);
    return () => window.removeEventListener('jm-cycle-quality', onCycle);
  }, [engine, tier]);

  // The native shell also sends a transport event. Pages without the home
  // transport have no `[data-jm-action]` button to click, so handle the event
  // here, against the same engine the UI drives.
  useEffect(() => {
    const onNativeTransport = (event: Event) => {
      const api = apiRef.current;
      if (!api) return;
      const detail = (event as CustomEvent<unknown>).detail;
      if (detail === 'play-pause') api.toggle();
      else if (detail === 'next') api.next();
      else if (detail === 'prev') api.prev();
    };
    window.addEventListener('jm-native-transport', onNativeTransport);
    return () => window.removeEventListener('jm-native-transport', onNativeTransport);
  }, []);

  // Sync Discord Rich Presence in the Tauri desktop shell when track or play state changes.
  useEffect(() => {
    const win = window as unknown as {
      __TAURI__?: { core?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } };
      __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
    };
    const invoke = win.__TAURI__?.core?.invoke ?? win.__TAURI_INTERNALS__?.invoke;
    if (!invoke || !current) return;
    void invoke('set_discord_presence', {
      title: current.title,
      artist: current.artistName,
      playing: state.playing,
    }).catch(() => { });
  }, [current, state.playing]);

  /**
   * Reflect the audible track in the browser tab title, so a listener with many
   * tabs (or a minimized window) can see what is playing without switching back.
   * Paused → the app name alone; nothing loaded → the app name. The base title
   * is read from the shared i18n catalog so it matches the active locale.
   */
  useEffect(() => {
    const base = tRef.current('appName');
    if (current && state.playing) document.title = `${current.title} · ${current.artistName} · ${base}`;
    else document.title = base;
  }, [current, state.playing]);

  /**
   * Real-unmount teardown. `PlayerProvider` sits in the root layout, so route
   * navigation does not run this - only a full app teardown does. Closing the
   * lazily built Web Audio contexts and clearing MediaSession handlers prevents
   * the browser from keeping an audio clock (and stale callbacks) alive.
   */
  useEffect(() => () => {
    gaplessStop(gaplessActiveRef.current);
    gaplessStop(gaplessArmedRef.current);
    gaplessActiveRef.current = null;
    gaplessArmedRef.current = null;
    gaplessCacheRef.current.clear();
    gaplessPendingRef.current.clear();
    gaplessFailedRef.current.clear();
    gaplessResumeRef.current = null;
    fxRef.current?.dispose();
    fxRef.current = null;
    const ctx = gaplessCtxRef.current;
    gaplessCtxRef.current = null;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined);
    if ('mediaSession' in navigator) {
      for (const action of [
        'play', 'pause', 'previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'seekto',
      ] as const) {
        try { navigator.mediaSession.setActionHandler(action, null); } catch { /* unsupported action */ }
      }
    }
  }, [gaplessStop]);

  // ── appearance ──────────────────────────────────────────────────────────
  /**
   * Tokens only: `<html data-theme="oled">` swaps a handful of CSS variables
   * and touches no layout. The inline script in the root layout restores it
   * from storage before the first paint; this keeps it in step afterwards.
   */
  useEffect(() => {
    const sync = () => {
      const mode = readWebThemeMode();
      applyWebThemeMode(mode);
      setWebMode(mode);
    };
    sync();
    window.addEventListener(WEB_THEME_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(WEB_THEME_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, [prefs.theme]);

  const setTheme = useCallback((next: ThemePref) => {
    const value: ThemePref = THEMES.includes(next) ? next : DEFAULT_THEME;
    const current = readWebThemeMode();
    const mode: WebThemeMode = value === 'oled' ? 'oled' : current === 'light' ? 'light' : 'dark';
    setWebThemeMode(mode);
    setPrefs((prev) => {
      if (value === prev.theme) return prev;
      const updated: AudioPrefs = { ...prev, theme: value };
      writePrefs(updated);
      return updated;
    });
  }, []);

  // ── transport commands ──────────────────────────────────────────────────
  const playQueue = useCallback((tracks: PlayerTrack[], startIndex = 0, startAtSeconds?: number) => {
    setError(null);
    // A live station opens at the second the listener actually hears; the
    // source loader applies it once the chosen variant has metadata. Setting it
    // to null for ordinary queues also clears any stale pending start.
    const index = Number.isFinite(startIndex) ? Math.trunc(startIndex) : 0;
    const clipped = Math.max(0, Math.min(index, tracks.length - 1));
    pendingSeekRef.current = pendingStartFor(tracks[clipped]?.id, startAtSeconds);
    engine.setQueue(tracks, startIndex);
    engine.play();
  }, [engine]);

  const playTrack = useCallback((track: PlayerTrack, list?: PlayerTrack[], startAtSeconds?: number) => {
    setError(null);
    pendingSeekRef.current = pendingStartFor(track.id, startAtSeconds);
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
    // A seek invalidates any scheduled handover time.
    if (gaplessArmedRef.current) {
      gaplessStop(gaplessArmedRef.current);
      gaplessArmedRef.current = null;
    }
    const voice = gaplessActiveRef.current;
    if (voice && voice.track.id === current?.id) {
      cancelFade();
      const target = Math.max(0, Math.min(seconds, voice.buffer.duration));
      gaplessStop(voice);
      gaplessActiveRef.current = null;
      gaplessResumeRef.current = null;
      const { ctx } = gaplessRoute();
      if (ctx?.state === 'suspended') void ctx.resume().catch(() => undefined);
      const rebuilt = gaplessStart(voice.key, voice.track, voice.buffer, ctx?.currentTime ?? 0, target);
      if (rebuilt) {
        gaplessActiveRef.current = rebuilt;
        recordListen(rebuilt.track.id);
      }
      engine.setPosition(target);
      tickRef.current();
      return;
    }
    // Paused on a buffer voice: the source is stopped and the resume point is
    // held in gaplessResumeRef, so a seek must move that point (not the parked deck).
    const paused = gaplessResumeRef.current;
    if (paused && paused.track.id === current?.id) {
      const target = Math.max(0, Math.min(seconds, paused.buffer.duration));
      gaplessResumeRef.current = { ...paused, at: target };
      engine.setPosition(target);
      tickRef.current();
      return;
    }
    const duration = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : (current?.duration ?? 0);
    const target = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
    cancelFade();
    a.currentTime = target;
    engine.setPosition(target);
    tickRef.current();
  }, [activeEl, cancelFade, current?.duration, current?.id, engine, gaplessRoute, gaplessStart, gaplessStop, recordListen]);

  const skipBy = useCallback((seconds: number) => {
    const a = activeEl();
    if (!a) return;
    const voice = gaplessActiveRef.current;
    seek((voice && voice.track.id === current?.id ? gaplessPosition(voice) : a.currentTime) + seconds);
  }, [activeEl, current?.id, gaplessPosition, seek]);
  skipByRef.current = skipBy;
  seekRef.current = seek;

  const stop = useCallback(() => {
    setError(null);
    setPreparingStream(false);
    cancelFade();
    engine.pause();
    engine.setQueue([]);
    gaplessStop(gaplessArmedRef.current);
    gaplessStop(gaplessActiveRef.current);
    gaplessArmedRef.current = null;
    gaplessActiveRef.current = null;
    gaplessResumeRef.current = null;
    for (const a of [deckARef.current, deckBRef.current]) parkDeck(a);
    lastRecordedRef.current = null;
  }, [cancelFade, engine, gaplessStop, parkDeck]);

  const setCrossfade = useCallback((seconds: number) => {
    cancelFade();
    const value = CROSSFADE_CHOICES.includes(seconds) ? seconds : 0;
    // Gapless and crossfade are mutually exclusive: drop a pending scheduled
    // handover when the listener asks for an overlap instead.
    if (value > 0 && gaplessArmedRef.current) {
      gaplessStop(gaplessArmedRef.current);
      gaplessArmedRef.current = null;
    }
    setPrefs((prev) => {
      const next: AudioPrefs = { ...prev, crossfade: value };
      writePrefs(next);
      return next;
    });
  }, [cancelFade, gaplessStop]);

  /** Opt-in sample-accurate handover. The flag lives outside `jm_audio`. */
  const setGapless = useCallback((on: boolean) => {
    setGaplessState(on);
    writeGapless(on);
    gaplessRetireRef.current = !on;
    if (!on && gaplessArmedRef.current) {
      gaplessStop(gaplessArmedRef.current);
      gaplessArmedRef.current = null;
    }
    window.dispatchEvent(new Event('jm-gapless-changed'));
  }, [gaplessStop]);

  const setEqOn = useCallback((on: boolean) => {
    // The graph follows the preference in the effect above (`syncGraph`), so a
    // failed enable is reported there, once, instead of in every caller.
    setPrefs((prev) => {
      const next: AudioPrefs = { ...prev, eqOn: on };
      writePrefs(next);
      return next;
    });
  }, []);

  /** Loudness normalisation on/off. Persisted; the graph follows in an effect. */
  const setNormalise = useCallback((on: boolean) => {
    setPrefs((prev) => {
      const next: AudioPrefs = { ...prev, normalise: on };
      writePrefs(next);
      return next;
    });
  }, []);

  const setEqBands = useCallback((partial: Partial<EqBands>) => {
    setPrefs((prev) => {
      const bands: EqBands = {
        low: clampEqBand(partial.low ?? prev.bands.low),
        mid: clampEqBand(partial.mid ?? prev.bands.mid),
        high: clampEqBand(partial.high ?? prev.bands.high),
      };
      const next: AudioPrefs = { ...prev, bands };
      writePrefs(next);
      fxRef.current?.setBands(bands);
      return next;
    });
  }, []);

  // ── cross-tab ownership ──────────────────────────────────────────────────
  // The transport lives in the first tab that asked for the lock; every other tab
  // mirrors it and forwards its buttons here (see ./playback-owner.ts).
  const apiRef = useRef<PlayerApi | null>(null);

  useEffect(() => {
    const own = ownershipRef.current!;
    own.start(() => {
      // A new owner has no source loaded (it was a remote until now); the deck
      // effects key on `ownerEpoch`, so bumping it re-runs them and the track the
      // previous tab was playing resumes at the broadcast position.
      setOwnerEpoch((n) => n + 1);
      setOwnershipReady(true);
      const st = engine.getState();
      const track = st.index >= 0 ? (st.queue[st.index] as PlayerTrack | undefined) : null;
      if (track && st.position > 0) {
        pendingSeekRef.current = { trackId: track.id, seconds: st.position };
      }
    });
    // Losing the race for the lock makes this tab a remote. The timeout only
    // delays the first render of a follower; an owner has already flipped the flag.
    const settle = window.setTimeout(() => {
      if (!ownershipRef.current?.isOwner()) setOwnershipReady(true);
    }, 200);
    own.onCommand((command) => {
      const api = apiRef.current;
      if (!api) return;
      switch (command.kind) {
        case 'play': api.resume(); break;
        case 'pause': api.pause(); break;
        case 'toggle': api.toggle(); break;
        case 'seek': api.seek(command.position); break;
        case 'skip': api.skipBy(command.delta); break;
        case 'next': api.next(); break;
        case 'prev': api.prev(); break;
        case 'stop': api.stop(); break;
        case 'playTrack':
          api.playTrack(
            command.track as PlayerTrack,
            command.list as PlayerTrack[] | undefined,
            command.startAtSeconds,
          );
          break;
        case 'playAt': api.playAt(command.index); break;
        case 'shuffle': engine.setShuffle(command.on); break;
        case 'repeat': engine.setRepeat(command.mode as RepeatMode); break;
        case 'queueNext': {
          const track = command.track as PlayerTrack;
          if (engine.insertNext(track)) setNotice(tRef.current('queuedNext', { title: track.title }));
          break;
        }
        case 'enqueue': {
          const track = command.track as PlayerTrack;
          if (engine.enqueue(track)) setNotice(tRef.current('queuedLast', { title: track.title }));
          break;
        }
        case 'moveQueue': {
          const queueNow = engine.getState().queue;
          const from = queueNow.findIndex((t) => t.id === command.fromId);
          const to = queueNow.findIndex((t) => t.id === command.toId);
          if (from >= 0 && to >= 0) engine.move(from, to);
          break;
        }
        case 'nudgeQueue': {
          const from = engine.getState().queue.findIndex((t) => t.id === command.id);
          if (from >= 0) engine.move(from, from + command.dir);
          break;
        }
        case 'removeQueue': {
          const index = engine.getState().queue.findIndex((t) => t.id === command.id);
          if (index >= 0) engine.removeAt(index);
          break;
        }
      }
    });
    own.onLost(() => {
      // Another tab took the audio over. Release every source, not just the pause:
      // a paused element keeps its buffered connection, and the whole point of the
      // election is that exactly one tab is streaming. The Web Audio gapless voices
      // must be silenced too - they are not attached to the decks.
      gaplessStop(gaplessActiveRef.current);
      gaplessStop(gaplessArmedRef.current);
      gaplessActiveRef.current = null;
      gaplessArmedRef.current = null;
      gaplessResumeRef.current = null;
      // Park through the common helper so `data-jm-track` is cleared too; a
      // stale key would make the next ownership load skip assigning `src`.
      for (const deck of [deckARef.current, deckBRef.current]) {
        try { parkDeck(deck); } catch { /* element may already be detached */ }
      }
      setOwnerEpoch((n) => n + 1);
      setOwnershipReady(true);
    });
    const heartbeat = window.setInterval(() => {
      if (ownershipRef.current?.isOwner()) {
        ownershipRef.current.sendPosition(engine.getState().position);
      }
    }, 1_000);
    return () => {
      window.clearTimeout(settle);
      window.clearInterval(heartbeat);
      own.dispose();
    };
  }, [engine, gaplessStop, parkDeck]);

  /** Pull the owner's state into this tab's engine (no audio: the guards above). */
  useEffect(() => {
    const own = ownershipRef.current!;
    own.onSnapshot((snapshot, fresh) => {
      if (own.isOwner()) return;
      if (fresh) {
        const list = (snapshot.queue ?? []) as PlayerTrack[];
        const ids = list.map((t) => t.id).join('|');
        const here = engine.getState();
        if (list.length > 0 && ids !== here.queue.map((t) => t.id).join('|')) {
          engine.setQueue(list, Math.max(0, snapshot.index));
        } else if (snapshot.index >= 0 && snapshot.index !== here.index) {
          engine.select(snapshot.index);
        }
        if (snapshot.shuffle !== here.shuffle) engine.setShuffle(snapshot.shuffle);
        if (snapshot.repeat && snapshot.repeat !== here.repeat) engine.setRepeat(snapshot.repeat as RepeatMode);
        if (snapshot.playing) engine.play();
        else engine.pause();
      }
      engine.setPosition(Math.max(0, snapshot.position));
    });
  }, [engine]);

  /** Publish what this tab is playing so the remotes can mirror it. */
  useEffect(() => {
    const own = ownershipRef.current!;
    if (!own.isOwner()) return;
    own.sendSnapshot({
      trackId: current?.id ?? null,
      queue: queue as unknown[],
      index: state.index,
      playing: state.playing,
      position: engine.getState().position,
      shuffle: state.shuffle,
      repeat: state.repeat,
    });
  }, [state, queue, current, ownerEpoch, engine]);

  const player = useMemo<PlayerApi>(() => {
    const indexOf = (id: string) => engine.getState().queue.findIndex((t) => t.id === id);
    /** Not this tab's audio: somebody else in the browser is the audible one. */
    const remote = () => !(ownershipRef.current?.isOwner() ?? false);
    /** A remote keeps the owner driving unless it has gone away. */
    const driven = () => remote() && (ownershipRef.current?.hasLiveOwner() ?? false);
    return {
      state,
      queue,
      current,
      notice,
      error,
      preparingStream,
      announce: (message) => setNotice(message),
      playQueue: (list, start, startAtSeconds) => {
        // A remote hands the request to the tab that owns the audio; it only takes
        // the audio for itself when that tab has gone away. Stealing on every
        // press would move the sound between tabs under the listener's cursor.
        if (driven()) {
          const track = list[Math.max(0, start ?? 0)] ?? list[0];
          if (track) ownershipRef.current?.send({ kind: 'playTrack', track, list, startAtSeconds });
        } else if (remote()) {
          ownershipRef.current?.claim();
        }
        playQueue(list, start, startAtSeconds);
      },
      playTrack: (track, list, startAtSeconds) => {
        if (driven()) ownershipRef.current?.send({ kind: 'playTrack', track, list, startAtSeconds });
        else if (remote()) ownershipRef.current?.claim();
        playTrack(track, list, startAtSeconds);
      },
      playAt: (index) => {
        if (driven()) ownershipRef.current?.send({ kind: 'playAt', index });
        else if (remote()) ownershipRef.current?.claim();
        engine.playAt(index);
      },
      toggle: () => {
        const playing = engine.getState().playing;
        if (driven()) ownershipRef.current?.send({ kind: 'toggle' });
        else if (remote() && !playing) ownershipRef.current?.claim();
        if (playing) engine.pause();
        else engine.play();
      },
      pause: () => {
        if (remote()) ownershipRef.current?.send({ kind: 'pause' });
        engine.pause();
      },
      resume: () => {
        if (driven()) ownershipRef.current?.send({ kind: 'play' });
        else if (remote()) ownershipRef.current?.claim();
        engine.play();
      },
      stop: () => {
        if (remote()) ownershipRef.current?.send({ kind: 'stop' });
        stop();
      },
      next: () => {
        if (!ownershipRef.current?.isOwner()) ownershipRef.current?.send({ kind: 'next' });
        next();
      },
      prev: () => {
        if (!ownershipRef.current?.isOwner()) ownershipRef.current?.send({ kind: 'prev' });
        prev();
      },
      seek: (position) => {
        if (!ownershipRef.current?.isOwner()) ownershipRef.current?.send({ kind: 'seek', position });
        seek(position);
      },
      skipBy: (delta) => {
        if (!ownershipRef.current?.isOwner()) ownershipRef.current?.send({ kind: 'skip', delta });
        skipBy(delta);
      },
      setShuffle: (on) => {
        if (!ownershipRef.current?.isOwner()) ownershipRef.current?.send({ kind: 'shuffle', on });
        engine.setShuffle(on);
      },
      setRepeat: (mode) => {
        if (!ownershipRef.current?.isOwner()) ownershipRef.current?.send({ kind: 'repeat', mode });
        engine.setRepeat(mode);
      },
      rate,
      setRate: (value) => setRateState(value),
      setQualityTier: (variantId) => {
        const id = engine.current()?.id;
        setTier(variantId && id ? { trackId: id, variantId } : null);
      },
      /**
       * Adaptive bitrate only speaks while nothing is pinned, and only about
       * the track it actually picked for.
       */
      adaptiveQuality: !(tier?.trackId === currentId) && adaptive && adaptive.trackId === currentId
        ? { variantId: adaptive.variantId, bitrate: adaptive.bitrate }
        : null,
      theme: webMode === 'oled' ? 'oled' : 'default',
      setTheme,
      crossfade: prefs.crossfade,
      setCrossfade,
      gapless,
      setGapless,
      eqOn: prefs.eqOn,
      eqBands: prefs.bands,
      setEqOn,
      setEqBands,
      applyEqPreset: (name: EqPresetName) => {
        const preset = EQ_PRESETS[name];
        if (preset) setEqBands(preset);
      },
      normaliseOn: prefs.normalise,
      setNormalise,
      moveInQueue: (fromId, toId) => {
        const from = indexOf(fromId);
        const to = indexOf(toId);
        if (from >= 0 && to >= 0) {
          if (!ownershipRef.current?.isOwner()) ownershipRef.current?.send({ kind: 'moveQueue', fromId, toId });
          engine.move(from, to);
        }
      },
      nudgeInQueue: (id, dir) => {
        const from = indexOf(id);
        if (from >= 0) {
          if (!ownershipRef.current?.isOwner()) ownershipRef.current?.send({ kind: 'nudgeQueue', id, dir });
          engine.move(from, from + dir);
        }
      },
      removeFromQueue: (id) => {
        const index = indexOf(id);
        if (index >= 0) {
          if (!ownershipRef.current?.isOwner()) ownershipRef.current?.send({ kind: 'removeQueue', id });
          engine.removeAt(index);
          tickRef.current();
        }
      },
      queueNext: (track) => {
        if (!ownershipRef.current?.isOwner()) ownershipRef.current?.send({ kind: 'queueNext', track });
        const added = engine.insertNext(track);
        if (added) setNotice(tRef.current('queuedNext', { title: track.title }));
        return added;
      },
      enqueue: (track) => {
        if (!ownershipRef.current?.isOwner()) ownershipRef.current?.send({ kind: 'enqueue', track });
        const added = engine.enqueue(track);
        if (added) setNotice(tRef.current('queuedLast', { title: track.title }));
        return added;
      },
      onEnded: (listener) => {
        endedListenersRef.current.add(listener);
        return () => { endedListenersRef.current.delete(listener); };
      },
      getPosition: () => engine.getState().position,
      getFrequencyData: (target) => fxRef.current?.getFrequencyData(target) ?? false,
      duckAudio: (active) => {
        const fx = fxRef.current;
        if (fx?.enabled) {
          fx.setDuck(active);
          return;
        }
        const targetVol = (active ? 0.28 : 1) * volumeRef.current;
        for (const el of [deckARef.current, deckBRef.current]) {
          if (el) el.volume = targetVol;
        }
      },
      volume: volumeState,
      muted: mutedState,
      setVolume,
      toggleMute,
      pitchSemitones,
      setPitchSemitones,
      endlessRadio,
      setEndlessRadio,
      spatialOn,
      setSpatialOn,
    };
  }, [state, queue, current, currentId, adaptive, tier, notice, error, preparingStream, prefs, webMode, gapless, rate, pitchSemitones, endlessRadio, spatialOn, volumeState, mutedState, setVolume, toggleMute, playQueue, playTrack, next, prev, seek, skipBy, stop, setCrossfade, setGapless, setEqOn, setEqBands, setNormalise, setTheme, setPitchSemitones, setEndlessRadio, setSpatialOn, engine]);

  // The command bridge from the remote tabs reaches the same functions the UI calls.
  apiRef.current = player;

  // Debug surface for the cross-tab owner (harmless in production, used by tests).
  useEffect(() => {
    (window as unknown as { __jmPlayer?: () => unknown }).__jmPlayer = () => ({
      owner: ownershipRef.current?.isOwner() ?? false,
      ready: ownershipReady,
      playing: state.playing,
      track: current?.id ?? null,
      deckSrc: deckARef.current?.src ?? '',
      deckB: deckBRef.current?.src ?? '',
    });
  }, [ownershipReady, state.playing, current?.id]);

  /** Other surfaces (native shell, settings) can flip the flag via an event. */
  useEffect(() => {
    const sync = () => {
      const next = readGapless();
      gaplessRetireRef.current = !next;
      if (!next && gaplessArmedRef.current) {
        gaplessStop(gaplessArmedRef.current);
        gaplessArmedRef.current = null;
      }
      setGaplessState(next);
    };
    window.addEventListener('jm-gapless-changed', sync);
    return () => window.removeEventListener('jm-gapless-changed', sync);
  }, [gaplessStop]);

  // Global Spotify-grade keyboard shortcuts (Space, ArrowLeft/Right, Shift+N/P, M).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!engine.current()) return;
      if (target?.closest('button, a, [role=menuitem], [role=option], [role=slider], [role=combobox]') || document.querySelector('[aria-modal="true"], dialog[open]')) return;

      if (e.code === 'Space') {
        // Space must not hijack a focused button/link/menu item or a dialog
        // (auth modal, fullscreen player, command palette, confirm dialog...).
        const interactive = target?.closest?.(
          'button, a, input, select, textarea, [role="menuitem"], [role="menuitemcheckbox"], [role="option"], [contenteditable="true"], [contenteditable=""]',
        );
        const dialogOpen = typeof document !== 'undefined' && document.querySelector(
          '[aria-modal="true"], dialog[open], [role="dialog"][aria-modal="true"], [role="combobox"][aria-expanded="true"]',
        );
        if (interactive || dialogOpen) return;
        e.preventDefault();
        // Use the ownership-aware transport: in a follower tab this ends up as
        // a command to the audible owner instead of mutating this dead engine.
        apiRef.current?.toggle();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        apiRef.current?.skipBy(10);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        apiRef.current?.skipBy(-10);
      } else if (e.shiftKey && e.code === 'KeyN') {
        e.preventDefault();
        apiRef.current?.next();
      } else if (e.shiftKey && e.code === 'KeyP') {
        e.preventDefault();
        apiRef.current?.prev();
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        apiRef.current?.toggleMute();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [engine]);

  // ── DeviceSync: pull once per session, then push debounced + periodically ─
  useEffect(() => {
    let cancelled = false;
    /**
     * Offline cold start: no network session and no DeviceSync, so rebuild a
     * paused queue from the local pins. Each row's source resolves through
     * `pinnedSource()`, i.e. the copy the service worker already cached.
     */
    const restoreLocalOffline = () => {
      if (engine.getState().queue.length > 0) return;
      const rows = offlineQueue().slice(0, 100);
      if (rows.length === 0) return;
      const byId = new Map<string, EngineTrack>(rows.map((t) => [t.id, t]));
      engine.restore({
        trackId: rows[0]!.id,
        position: 0,
        playing: false,
        shuffle: false,
        repeat: 'off',
        queueIds: rows.map((t) => t.id),
        updatedAt: 0,
      }, byId);
      setError(null);
    };
    if (!token) {
      syncReadyRef.current = false;
      restoreLocalOffline();
      return;
    }
    syncReadyRef.current = false;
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
        pendingSeekRef.current = {
          trackId: snapshot.trackId,
          seconds: Number.isFinite(snapshot.position) ? snapshot.position : 0,
        };
        lastRecordedRef.current = snapshot.trackId;
        engine.restore(snapshot, byId as Map<string, EngineTrack>);
        setError(null);
        setNotice(tRef.current('resumedFromDevice'));
      } catch { /* offline: keep the local session */ } finally {
        if (!cancelled) {
          syncReadyRef.current = true;
          // Sync was unreachable (offline or API down): fall back to what is
          // physically on this device so saved downloads stay playable.
          restoreLocalOffline();
        }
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
      <PositionCtx.Provider value={positionStore}>
        {children}
      </PositionCtx.Provider>
      {/* Two decks so the next track can buffer while this one plays.
          crossOrigin keeps the stream CORS-visible: a tainted source is silent
          once it is routed through Web Audio (crossfade, equaliser). */}
      <audio ref={deckARef} preload="metadata" crossOrigin="anonymous" hidden />
      <audio ref={deckBRef} preload="auto" crossOrigin="anonymous" hidden />
    </PlayerCtx.Provider>
  );
}
