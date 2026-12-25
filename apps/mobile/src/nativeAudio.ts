/**
 * Android audio adapter: playback through the native MediaSessionService.
 *
 * Audio played by expo-av lives in the React instance, so swiping the app out of
 * recents destroys it while the media session still claims to be playing. The
 * service (KanzhePlaybackService) owns an ExoPlayer instead, and this module is
 * the only place the JS player talks to it.
 *
 * It is deliberately shaped like the small part of `Audio.Sound` that
 * usePlayback uses (status callback, play/pause/seek/volume/rate, unload), so the
 * loader can hand back either deck without the rest of the player knowing which
 * engine is underneath. Everything here is a no-op off Android: the web and iOS
 * builds keep using expo-av untouched.
 *
 * State is polled, not pushed: the service is asked for its position once a
 * second, which is the same cadence the position store already publishes at and
 * needs no event channel that dies with the React instance.
 */
import { NativeModules, Platform } from 'react-native';
import type { NativeQueue } from './native-playback-contract';

export interface NativeState {
  trackId: string | null; positionMs: number; durationMs: number; playing: boolean;
  playWhenReady: boolean; buffering: boolean; ended: boolean; error?: string | null; stopAfterTriggered: boolean;
}

interface KanzheMediaAudio {
  audioPlayQueue?: (queue: string, positionMs: number, shouldPlay: boolean) => Promise<boolean>;
  audioUpdateQueue?: (queue: string) => Promise<boolean>;
  audioState?: () => Promise<string | null>;
  audioPlay?: (
    url: string,
    title: string,
    artist: string,
    artwork: string | null,
    positionMs: number,
    shouldPlay: boolean,
    trackId: string,
  ) => Promise<boolean>;
  audioPause?: () => Promise<boolean>;
  audioResume?: () => Promise<boolean>;
  audioSeek?: (positionMs: number) => Promise<boolean>;
  audioStop?: () => Promise<boolean>;
  audioVolume?: (volume: number) => Promise<boolean>;
  audioRate?: (rate: number) => Promise<boolean>;
  audioSleepTimer?: (ms: number) => Promise<boolean>;
  audioPosition?: () => Promise<number>;
  audioDuration?: () => Promise<number>;
  audioPlaying?: () => Promise<boolean>;
  audioBuffering?: () => Promise<boolean>;
  audioEnded?: () => Promise<boolean>;
  audioError?: () => Promise<string | null>;
  audioCurrentTrackId?: () => Promise<string | null>;
  eqInfo?: () => Promise<string | null>;
  eqSetEnabled?: (enabled: boolean) => Promise<boolean>;
  eqSetBand?: (index: number, levelMb: number) => Promise<boolean>;
}

const media = (NativeModules as { KanzheMedia?: KanzheMediaAudio }).KanzheMedia;

/** True only where the service's bridge exists (Android release/debug builds). */
export const nativeAudioAvailable: boolean =
  Platform.OS === 'android' && typeof media?.audioPlay === 'function';
export const nativeQueueAvailable = nativeAudioAvailable && typeof media?.audioPlayQueue === 'function' && typeof media?.audioState === 'function';

type NativeQueueRequest = NativeQueue & { apiOrigin: string; headers: Record<string, string> };
export function updateNativeQueue(queue: NativeQueueRequest): Promise<boolean> {
  return media?.audioUpdateQueue?.(JSON.stringify(queue)).catch(() => false) ?? Promise.resolve(false);
}
export async function audioState(): Promise<NativeState | null> {
  const raw = await call(media?.audioState, null);
  try { return raw ? JSON.parse(raw) as NativeState : null; } catch { return null; }
}

function call<T>(fn: (() => Promise<T>) | undefined, fallback: T): Promise<T> {
  if (!fn) return Promise.resolve(fallback);
  return fn().catch(() => fallback);
}

export function audioPosition(): Promise<number> { return call(media?.audioPosition, 0); }
export function audioDuration(): Promise<number> { return call(media?.audioDuration, 0); }
export function audioPlaying(): Promise<boolean> { return call(media?.audioPlaying, false); }
export function audioBuffering(): Promise<boolean> { return call(media?.audioBuffering, false); }
export function audioEnded(): Promise<boolean> { return call(media?.audioEnded, false); }
export function audioError(): Promise<string | null> { return call(media?.audioError, null); }
export function audioCurrentTrackId(): Promise<string | null> { return call(media?.audioCurrentTrackId, null); }
export function audioPause(): Promise<boolean> { return call(media?.audioPause, false); }
export function audioResume(): Promise<boolean> { return call(media?.audioResume, false); }
export function audioStop(): Promise<boolean> { return call(media?.audioStop, false); }
export function audioSeek(positionMs: number): Promise<boolean> {
  const fn = media?.audioSeek;
  return fn ? fn(positionMs).catch(() => false) : Promise.resolve(false);
}
export function audioSleepTimer(ms: number): Promise<boolean> {
  const fn = media?.audioSleepTimer;
  return fn ? fn(ms).catch(() => false) : Promise.resolve(false);
}
export function audioVolume(volume: number): Promise<boolean> {
  const fn = media?.audioVolume;
  return fn ? fn(volume).catch(() => false) : Promise.resolve(false);
}
export function audioRate(rate: number): Promise<boolean> {
  const fn = media?.audioRate;
  return fn ? fn(rate).catch(() => false) : Promise.resolve(false);
}

/** The device's own equaliser, as the service reports it. */
export interface EqualizerInfo {
  enabled: boolean;
  /** Millibels (100 mb = 1 dB). */
  minMb: number;
  maxMb: number;
  bands: Array<{ freqHz: number; levelMb: number }>;
}

/** `enabled|bands|minMb|maxMb|freqHz:levelMb;…` → the parsed layout. */
function parseEqInfo(raw: string | null | undefined): EqualizerInfo | null {
  if (!raw) return null;
  const [enabled, , min, max, rest] = raw.split('|');
  const bands = (rest ?? '')
    .split(';')
    .filter(Boolean)
    .map((entry) => {
      const [freqHz, levelMb] = entry.split(':').map(Number);
      return { freqHz, levelMb };
    })
    .filter((b) => Number.isFinite(b.freqHz) && Number.isFinite(b.levelMb));
  if (bands.length === 0) return null;
  return { enabled: enabled === '1', minMb: Number(min), maxMb: Number(max), bands };
}

export async function eqInfo(): Promise<EqualizerInfo | null> {
  return parseEqInfo(await call(media?.eqInfo, null));
}

export function eqSetEnabled(enabled: boolean): Promise<boolean> {
  const fn = media?.eqSetEnabled;
  return fn ? fn(enabled).catch(() => false) : Promise.resolve(false);
}

export function eqSetBand(index: number, levelMb: number): Promise<boolean> {
  const fn = media?.eqSetBand;
  return fn ? fn(index, levelMb).catch(() => false) : Promise.resolve(false);
}

/** The subset of expo-av's `AVPlaybackStatus` the player reads. */
export interface NativeDeckStatus {
  nativeState?: NativeState;
  playWhenReady?: boolean;
  isLoaded: boolean;
  /** Set only on a failed status: the service's player error, once. */
  error?: string;
  isPlaying: boolean;
  isBuffering: boolean;
  positionMillis: number;
  durationMillis: number;
  didJustFinish: boolean;
}

/**
 * The deck handed to usePlayback in place of an `Audio.Sound`.
 *
 * Method names and shapes mirror expo-av on purpose (see the module comment);
 * `usePlayback` stores it as `Audio.Sound` and never learns the difference.
 */
export interface NativeDeck {
  adopted?: boolean;
  getStatusAsync(): Promise<NativeDeckStatus>;
  playAsync(): Promise<void>;
  pauseAsync(): Promise<void>;
  setPositionAsync(positionMs: number): Promise<void>;
  setVolumeAsync(volume: number): Promise<void>;
  setRateAsync(rate: number, shouldCorrectPitch?: boolean): Promise<void>;
  setOnPlaybackStatusUpdate(cb: ((status: NativeDeckStatus) => void) | null): void;
  unloadAsync(): Promise<void>;
}

/**
 * The deck that currently owns the service.
 *
 * The service holds ONE player, so a deck is not an independent sound: an old
 * deck's poll or unload would otherwise read/pause the track that replaced it.
 * Only the active deck may talk to the service.
 */
let activeDeck: ServiceDeck | null = null;

class ServiceDeck implements NativeDeck {
  constructor(public adopted = false) {
    // 400ms keeps the waveform, the lyrics highlight and the mini player close
    // to what is actually audible; the service read is a cheap state snapshot.
    this.timer = setInterval(() => { void this.poll(); }, 400);
  }
  private cb: ((status: NativeDeckStatus) => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private endedReported = false;
  private errorReported = false;
  private positionMs = 0;
  private durationMs = 0;
  private playing = false;
  private playWhenReady = false;
  /** After a seek the service can answer with the OLD position for a beat; keep
   *  the target pinned until the player catches up or the grace window ends. */
  private pendingSeek: { targetMs: number; until: number } | null = null;

  private async poll(): Promise<void> {
    if (this.polling || activeDeck !== this) return;
    this.polling = true;
    try {
      const state = nativeQueueAvailable ? await audioState() : null;
      const [statePos, durationMs, playing, buffering, ended, error] = state
        ? [state.positionMs, state.durationMs, state.playing, state.buffering, state.ended, state.error]
        : await Promise.all([
        audioPosition(), audioDuration(), audioPlaying(), audioBuffering(), audioEnded(), audioError(),
      ]);
      if (activeDeck !== this) return;
      let positionMs = statePos;
      if (this.pendingSeek) {
        const caughtUp = Math.abs(positionMs - this.pendingSeek.targetMs) <= 1200;
        if (caughtUp || Date.now() >= this.pendingSeek.until) {
          this.pendingSeek = null;
        } else {
          positionMs = this.pendingSeek.targetMs;
        }
      }
      this.positionMs = positionMs;
      this.durationMs = durationMs;
      this.playing = playing;
      this.playWhenReady = state?.playWhenReady ?? playing;
      if (error) {
        // A failed source: report it once, in expo-av's shape, so usePlayback's
        // existing recovery (skip forward, bounded) runs instead of a session
        // that claims to be playing over silence.
        if (!this.errorReported) {
          this.errorReported = true;
          this.cb?.({
            nativeState: state ?? undefined, isLoaded: false, error, isPlaying: false, isBuffering: false,
            positionMillis: positionMs, durationMillis: durationMs, didJustFinish: false,
          });
        }
        return;
      }
      this.errorReported = false;
      // Report the end exactly once: the player's auto-advance reacts to
      // didJustFinish and a repeated report would skip two tracks.
      const didJustFinish = ended && !this.endedReported;
      this.endedReported = ended;
      this.cb?.({
        nativeState: state ?? undefined, playWhenReady: this.playWhenReady, isLoaded: true, isPlaying: playing, isBuffering: buffering,
        positionMillis: positionMs, durationMillis: durationMs, didJustFinish,
      });
    } finally {
      this.polling = false;
    }
  }

  async getStatusAsync(): Promise<NativeDeckStatus> {
    return {
      playWhenReady: this.playWhenReady, isLoaded: !this.errorReported, isPlaying: this.playing, isBuffering: false,
      positionMillis: this.positionMs, durationMillis: this.durationMs, didJustFinish: false,
    };
  }

  async playAsync(): Promise<void> {
    this.endedReported = false;
    this.errorReported = false;
    this.playing = true;
    this.playWhenReady = true;
    await audioResume();
  }

  async pauseAsync(): Promise<void> {
    this.playing = false;
    this.playWhenReady = false;
    await audioPause();
  }

  async setPositionAsync(positionMs: number): Promise<void> {
    this.positionMs = positionMs;
    this.endedReported = false;
    this.errorReported = false;
    this.pendingSeek = { targetMs: positionMs, until: Date.now() + 3000 };
    await audioSeek(positionMs);
  }

  async setVolumeAsync(volume: number): Promise<void> { await audioVolume(volume); }

  async setRateAsync(rate: number): Promise<void> { await audioRate(rate); }

  setOnPlaybackStatusUpdate(cb: ((status: NativeDeckStatus) => void) | null): void {
    this.cb = cb;
  }

  /**
   * Release this deck.
   *
   * It does NOT pause the service. Unloading happens on every track change and
   * on React teardown when the task is swiped away; pausing there is exactly
   * what killed background playback (the service survived the swipe, then the
   * JS unmount paused it and the audio stopped). A real pause goes through
   * `pauseAsync` (the engine's play/pause intent), and a real stop through
   * `audioStop` (logout, clearing the queue).
   *
   * A deck that has already been replaced (a superseded load) must not touch
   * the track that took over from it.
   */
  async unloadAsync(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.cb = null;
    if (activeDeck === this) activeDeck = null;
  }
}

export interface NativeDeckOptions {
  queue?: NativeQueueRequest;
  isCurrent?: () => boolean;
  uri: string;
  title: string;
  artist: string;
  artwork: string | null;
  positionMs: number;
  shouldPlay: boolean;
  /** The catalogue row; lets a reopened app adopt what the service is playing. */
  trackId: string;
  /** Retry after a load error: stop the failed deck instead of adopting it. */
  restart?: boolean;
}

/**
 * Hand the track to the service. Returns null when the bridge is missing or the
 * service refused to start, so the caller can fall back to expo-av instead of
 * leaving the listener with a silent "playing" row.
 */
export async function createNativeDeck(opts: NativeDeckOptions): Promise<NativeDeck | null> {
  const play = media?.audioPlay;
  if (!nativeAudioAvailable || !play) return null;
  if (opts.isCurrent && !opts.isCurrent()) return null;
  if (opts.restart) {
    // An error retry must not adopt the deck that just failed: stop it so the
    // fresh hand-off creates a new ExoPlayer instance instead of re-attaching
    // to the broken one.
    await audioStop().catch(() => false);
    if (opts.isCurrent && !opts.isCurrent()) return null;
  } else {
    // The app was reopened while the service kept playing this very row: adopt it
    // instead of re-handing it, because a second hand-off resets the media item
    // and cuts the audio. The poll then feeds the real position back to the UI.
    const serviceTrackId = await audioCurrentTrackId();
    const ended = await audioEnded();
    if (opts.isCurrent && !opts.isCurrent()) return null;
    if (serviceTrackId && serviceTrackId === opts.trackId && !ended) {
      if (opts.queue && nativeQueueAvailable) await updateNativeQueue(opts.queue);
      if (opts.isCurrent && !opts.isCurrent()) return null;
      const deck = new ServiceDeck(true);
      activeDeck = deck;
      return deck;
    }
  }
  if (opts.isCurrent && !opts.isCurrent()) return null;
  const started = opts.queue && nativeQueueAvailable
    ? await media!.audioPlayQueue!(JSON.stringify(opts.queue), opts.positionMs, opts.shouldPlay).catch(() => false)
    : await play(
    opts.uri, opts.title, opts.artist, opts.artwork, opts.positionMs, opts.shouldPlay, opts.trackId,
  ).catch(() => false);
  if (!started) return null;
  if (opts.isCurrent && !opts.isCurrent()) return null;
  const deck = new ServiceDeck();
  activeDeck = deck;
  return deck;
}
