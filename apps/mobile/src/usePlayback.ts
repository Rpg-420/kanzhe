/**
 * Audio lifecycle, lock-screen integration and the playback position store.
 *
 * The expo-av `Sound` and the engine's transport intents live here; the root
 * App only passes the current track and receives a tiny position store that the
 * NowPlayingBar leaf subscribes to. That keeps 500ms status ticks (and the 1 Hz
 * engine position ticks) out of the App render tree.
 */
import {
  useCallback, useEffect, useRef, useState,
  type MutableRefObject,
} from 'react';
import { AppState, DeviceEventEmitter, NativeModules } from 'react-native';
import { Audio } from 'expo-av';
import { PlayerEngine, type Track } from '@kanzhe/core';
import { absoluteUrl, apiUrl, isApiConfigured, syncStreamRouting, trackStreamUrl } from './config';
import {
  avRemoteEmitter, BACKGROUND_AUDIO_MODE, mediaMetadataFor, mediaPlaybackState,
  mediaSession, NATIVE_REMOTE_EVENTS,
} from './media-session';
import { playActionKey, type NewQueuedAction } from '../offline-actions';
import { isDataSaverEnabled } from './data-saver';
import { initNetworkType, isCellularConnection } from './network';
import { audioStop, createNativeDeck, nativeAudioAvailable, nativeQueueAvailable, updateNativeQueue, type NativeDeckStatus } from './nativeAudio';
import { buildNativeQueue, reconcileNativeTrack, scopedPlaybackHeaders } from './native-playback-contract';
import { getPodcastResumeMs, savePodcastResumeMs } from './podcast-resume';
import { recordRecentTrack } from './recent-history';
import { getAppSettings, loadAppSettings } from './settings-store';
import { applyEqualizerSettings } from './equalizer';
import { tr } from './strings';
import type { LocalPin } from './types';
import type { QueueSendResult } from './useOfflineSync';

/** Bitrates the catalogue can serve; anything else falls back to the full file. */
const ALLOWED_STREAM_QUALITIES = ['128', '192', '320'];

/**
 * Streaming bitrate for the network we are on right now.
 *
 * Data Saver is the ceiling — it pins every transport to 128 kbps. Otherwise the
 * per-network setting decides: mobile data uses `cellularQuality`, Wi-Fi (and an
 * unknown transport, which we can only treat as unmetered) uses `wifiQuality`.
 * Before this existed the Wi-Fi setting was stored and shown in Settings but
 * never reached a request, so Wi-Fi always played the full 320 kbps file.
 */
export function desiredStreamQuality(): string {
  const settings = getAppSettings();
  const chosen = isDataSaverEnabled()
    ? '128'
    : (isCellularConnection() ? settings.cellularQuality : settings.wifiQuality);
  return ALLOWED_STREAM_QUALITIES.includes(chosen) ? chosen : '320';
}

/**
 * Tags a catalogue stream URL with `?quality=`. A downloaded file, a URL that
 * already carries the parameter, and the full-quality variant (the server's
 * default) are all returned untouched.
 */
/**
 * True only for the API origin. The configured stream CDN gets no credentials.
 * A third-party stream URL must never be handed the session token: the header
 * leaks the account to a stranger, and some CDNs reject or stall on an
 * unexpected Authorization header — which looks exactly like "play does nothing".
 */
function isOwnOrigin(uri: string): boolean {
  return Boolean(scopedPlaybackHeaders(uri, apiUrl(''), { allowed: 'yes' }).allowed);
}

/**
 * The first attempt gets a short deadline. External CDNs can hang silently for
 * the whole socket timeout; waiting 25 s before trying our own proxy reads as a
 * dead play button. Six seconds is enough for a healthy host and short enough
 * that the fallback still feels like a hiccup.
 */
const PRIMARY_LOAD_TIMEOUT_MS = 6_000;

export function withQuality(uri: string, isLocal = false): string {
  const quality = desiredStreamQuality();
  if (isLocal || uri.startsWith('file://') || quality === '320' || uri.includes('quality=')) return uri;
  if (!uri.includes('/api/v1/stream/') && !uri.includes('/api/v1/tracks/')) return uri;
  return `${uri}${uri.includes('?') ? '&' : '?'}quality=${quality}`;
}

export interface PositionSnapshot {
  positionMs: number;
  durationMs: number;
}

/** A pull/get + subscribe store: only the leaf that shows the time re-renders. */
export interface PositionStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): PositionSnapshot;
}

/** The same transparent-subscription shape, for any value. */
export interface Store<T> {
  subscribe(listener: () => void): () => void;
  getSnapshot(): T;
}

export interface UsePlaybackOptions {
  engine: PlayerEngine;
  currentId: string | null;
  current: Track | null;
  currentCoverUri: string | null;
  playing: boolean;
  // Refs, not arrays: the sound must not be recreated when a token or a pin
  // list changes, so these are read at the moment they are needed.
  tracksRef: MutableRefObject<Track[]>;
  pinsRef: MutableRefObject<LocalPin[]>;
  profileRef: MutableRefObject<string | null>;
  authHeaders: () => Record<string, string>;
  queueOrSend: (spec: NewQueuedAction & { announce?: boolean }) => Promise<QueueSendResult>;
  announce: (message: string) => void;
  stopAfterTrack?: boolean;
  onStopAfterTrackTriggered?: () => void;
  onRemoteNext?: () => void;
  /** Resume from a lock-screen / notification button. App seeds an empty queue. */
  onRemotePlay?: () => void;
  onRemotePrev?: () => void;
  onRemoteLike?: () => void;
}

export interface Playback {
  position: PositionStore;
  seekBy: (seconds: number) => Promise<void>;
  seekTo: (positionMs: number) => Promise<void>;
  setRate: (rate: number) => Promise<void>;
  setVolume: (volume: number) => Promise<void>;
  /** Fade only the live deck (sleep timer); leaves the stored base volume alone. */
  duckVolume: (volume: number) => Promise<void>;
  /** Re-apply the stored base volume to the live deck. */
  restoreVolume: () => Promise<void>;
  resetPosition: () => void;
  unloadSound: () => Promise<void>;
  /** Re-run the loader for the row that is already current (see the note at the return). */
  reloadSound: () => void;
  /** expo-av reports the stream is still filling; drives the "preparing" label. */
  buffering: Store<boolean>;
}

/**
 * Resolve (and cache) a YouTube-backed row before the player asks for it.
 *
 * `Range: bytes=0-1` keeps the transfer at two bytes while still forcing the server
 * to run the resolver, so the expensive part happens on a fetch that may legally
 * take 20 s instead of inside ExoPlayer's 8 s read timeout.
 */
async function warmResolverRow(url: string, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(url, { headers: { Range: 'bytes=0-1' }, signal: controller.signal });
    // Drain the body so the connection is released rather than left hanging.
    await res.arrayBuffer().catch(() => undefined);
  } catch {
    /* the player still gets its own attempt below */
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function createSoundWithTimeout(
  source: { uri: string; headers?: Record<string, string> },
  initialStatus: {
    shouldPlay: boolean;
    progressUpdateIntervalMillis: number;
    volume: number;
    rate: number;
    shouldCorrectPitch: boolean;
  },
  timeoutMs = 25_000,
): Promise<Audio.Sound> {
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const createPromise = Audio.Sound.createAsync(source, initialStatus).then(({ sound }) => {
      if (timedOut) {
        try { sound.setOnPlaybackStatusUpdate(null); } catch { /* ignore */ }
        void sound.unloadAsync().catch(() => {});
        throw new Error('Audio load timeout');
      }
      return sound;
    });
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error('Audio load timeout'));
      }, timeoutMs);
    });
    return await Promise.race([createPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function usePlayback({
  engine, currentId, current, currentCoverUri, playing,
  tracksRef, pinsRef, profileRef, authHeaders, queueOrSend, announce,
  stopAfterTrack = false, onStopAfterTrackTriggered, onRemoteNext, onRemotePrev, onRemoteLike, onRemotePlay,
}: UsePlaybackOptions): Playback {
  const soundRef = useRef<Audio.Sound | null>(null);
  const nextSoundRef = useRef<{ id: string; sound: Audio.Sound } | null>(null);
  const preloadingDeckIdRef = useRef<string | null>(null);
  const loadGenRef = useRef(0);
  // BEACON: a release build writes nothing to logcat, but the lock-screen title is
  // readable via `dumpsys notification`. Temporary, removed after the play path is
  // proven on the device.
  // Every expo-av call is funnelled through ONE native module queue
  // (expo.modules.AsyncFunctionQueue). Freeing a deck whose JS status listener is
  // still attached, or unloading deck A while deck B is being created, aborts the
  // process on that queue's thread instead of raising a JS error — the field
  // tombstones from the phone are all SIGABRT on "ncFunctionQueue" (that thread's
  // truncated name) with a libc++_shared frame. So: detach the listener first,
  // then unload, and serialize unloads so a create never overlaps one.
  const unloadChainRef = useRef<Promise<void>>(Promise.resolve());
  const disposeSound = useCallback((sound: Audio.Sound | null | undefined): Promise<void> => {
    if (!sound) return unloadChainRef.current;
    try { sound.setOnPlaybackStatusUpdate(null); } catch { /* already torn down */ }
    const queued = unloadChainRef.current.then(async () => {
      try { await sound.unloadAsync(); } catch { /* already unloaded */ }
    });
    unloadChainRef.current = queued;
    return queued;
  }, []);
  /** Bumped by the watchdog to force the loader to rebuild a dead sound. */
  const [reloadToken, setReloadToken] = useState(0);
  /** Consecutive failed stream loads; three in a row means the catalogue is bad. */
  const failedSkipsRef = useRef(0);
  /** Last track id a native-deck load was retried for (one retry, then skip). */
  const nativeRetryIdRef = useRef<string | null>(null);
  /** True while the loader is between `enter` and a created sound. */
  const loadingRef = useRef(false);
  const lastEngineSecond = useRef(-1);
  const rateRef = useRef(1);
  const baseVolumeRef = useRef(1);
  const crossfadeDuckedRef = useRef(false);
  const stopAfterRef = useRef(stopAfterTrack);
  const stopAfterCbRef = useRef(onStopAfterTrackTriggered);
  const remoteNextRef = useRef(onRemoteNext);
  const remotePrevRef = useRef(onRemotePrev);
  const remoteLikeRef = useRef(onRemoteLike);
  const remotePlayRef = useRef(onRemotePlay);
  useEffect(() => { stopAfterRef.current = stopAfterTrack; }, [stopAfterTrack]);
  useEffect(() => { stopAfterCbRef.current = onStopAfterTrackTriggered; }, [onStopAfterTrackTriggered]);
  useEffect(() => { remoteNextRef.current = onRemoteNext; }, [onRemoteNext]);
  useEffect(() => { remotePrevRef.current = onRemotePrev; }, [onRemotePrev]);
  useEffect(() => { remoteLikeRef.current = onRemoteLike; }, [onRemoteLike]);
  useEffect(() => { remotePlayRef.current = onRemotePlay; }, [onRemotePlay]);

  // These helpers close over the token / user and therefore change identity on
  // a refresh. Reading them through refs keeps that out of the sound's deps.
  // The already-resolved current Track (catalogue row, else the queue entry).
  // App resolves it; the loader used to look only in `tracksRef`, so a queue that
  // came from a playlist — rows the catalogue list does not hold — found nothing,
  // returned early, and left the previous sound playing under a new now-playing row.
  const currentTrackRef = useRef(current);
  useEffect(() => { currentTrackRef.current = current; }, [current]);

  const authRef = useRef(authHeaders);
  const sendRef = useRef(queueOrSend);
  const announceRef = useRef(announce);
  const playingRef = useRef(playing);
  useEffect(() => { authRef.current = authHeaders; }, [authHeaders]);
  useEffect(() => { sendRef.current = queueOrSend; }, [queueOrSend]);
  useEffect(() => { announceRef.current = announce; }, [announce]);
  useEffect(() => { playingRef.current = playing; }, [playing]);

  const nativeQueueRequest = useCallback(() => {
    const state = engine.getState();
    const settings = getAppSettings();
    const rows = new Map(tracksRef.current.map((row) => [row.id, row]));
    const fullQueue = state.queue.map((row) => ({ ...rows.get(row.id), ...row }));
    // ExoPlayer's own shuffle order is random and would diverge from the JS
    // engine's smart shuffle. Send the engine's exact play order instead and
    // turn off native shuffle so next/previous stay in parity.
    const order = state.shuffle ? engine.getPlayOrder() : null;
    let nativeState = { ...state, queue: fullQueue };
    if (order && order.length === fullQueue.length) {
      const ordered = order.map((i) => fullQueue[i]).filter((row): row is (typeof fullQueue)[number] => Boolean(row));
      const currentId = fullQueue[state.index]?.id;
      nativeState = { ...state, queue: ordered, index: Math.max(0, ordered.findIndex((row) => row.id === currentId)), shuffle: false };
    }
    return { ...buildNativeQueue(nativeState, {
      resolve: (row) => withQuality(trackStreamUrl(row)), pins: pinsRef.current,
      offlineOnly: settings.offlineOnly, stopAfterTrack: stopAfterRef.current, artwork: absoluteUrl,
    }), apiOrigin: apiUrl(''), headers: authRef.current() };
  }, [engine, pinsRef, tracksRef]);

  // Position/intent ticks do not replace the timeline. Queue edits and policy
  // changes update future items even while the selected track stays unchanged.
  useEffect(() => {
    if (!nativeQueueAvailable) return;
    let previous = engine.getState();
    return engine.subscribe((next) => {
      const changed = next.queue !== previous.queue || next.repeat !== previous.repeat || next.shuffle !== previous.shuffle;
      const sameSelection = next.queue[next.index]?.id === previous.queue[previous.index]?.id;
      previous = next;
      if (changed && sameSelection && next.queue.length) void updateNativeQueue(nativeQueueRequest());
      if (!next.queue.length) void audioStop();
    });
  }, [engine, nativeQueueRequest]);
  useEffect(() => {
    if (nativeQueueAvailable && soundRef.current) void updateNativeQueue(nativeQueueRequest());
  }, [stopAfterTrack, authHeaders, nativeQueueRequest]);

  // ── position store ───────────────────────────────────────────────────────
  const snapshotRef = useRef<PositionSnapshot>({ positionMs: 0, durationMs: 0 });
  const listenersRef = useRef(new Set<() => void>());
  const getSnapshot = useCallback(() => snapshotRef.current, []);
  const subscribe = useCallback((listener: () => void) => {
    listenersRef.current.add(listener);
    return () => { listenersRef.current.delete(listener); };
  }, []);
  const emitPosition = useCallback((next: PositionSnapshot) => {
    const prev = snapshotRef.current;
    if (prev.positionMs === next.positionMs && prev.durationMs === next.durationMs) return;
    snapshotRef.current = next;
    for (const listener of listenersRef.current) listener();
  }, []);
  const resetPosition = useCallback(() => {
    emitPosition({ positionMs: 0, durationMs: 0 });
  }, [emitPosition]);
  const position = useMemoPositionStore(subscribe, getSnapshot);

  // ── buffering store ──────────────────────────────────────────────────────
  // A chart row resolves on demand, so the first seconds of a tap are silence with
  // no explanation. This mirrors the position store: only the leaf that renders
  // "preparing" subscribes, so a 500 ms status tick does not re-render the screen.
  const bufferingRef = useRef(false);
  const bufferingListeners = useRef(new Set<() => void>());
  const getBuffering = useCallback(() => bufferingRef.current, []);
  const subscribeBuffering = useCallback((listener: () => void) => {
    bufferingListeners.current.add(listener);
    return () => { bufferingListeners.current.delete(listener); };
  }, []);
  const emitBuffering = useCallback((next: boolean) => {
    if (bufferingRef.current === next) return;
    bufferingRef.current = next;
    for (const listener of bufferingListeners.current) listener();
  }, []);
  const buffering = useMemoStore(subscribeBuffering, getBuffering);

  // staysActiveInBackground + playsInSilentModeIOS keep the stream alive while
  // locked / backgrounded; DoNotMix keeps headset + lock-screen buttons routed
  // to this player instead of letting another app duck us.
  useEffect(() => {
    Audio.setAudioModeAsync(BACKGROUND_AUDIO_MODE).catch(() => {});
    // Re-assert audio focus & full volume when the phone locks or goes background
    // so car Bluetooth / lock-screen system clicks never leave the volume ducked.
    // One pending "re-assert volume" timer at a time, cleared on teardown: it used
    // to fire 700 ms after unmount and touch `soundRef` of a disposed deck.
    let volumeRetryTimer: ReturnType<typeof setTimeout> | null = null;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') {
        void Audio.setAudioModeAsync(BACKGROUND_AUDIO_MODE).catch(() => {});
        // Locking the phone used to leave the track quiet: the app only restored
        // volume when no crossfade ramp was in flight, so a ramp frozen by the
        // screen going off kept its 0.15–0.25 multiplier forever. On this
        // transition the only correct value is the user's own volume.
        crossfadeDuckedRef.current = false;
        if (soundRef.current) {
          void soundRef.current.setVolumeAsync(baseVolumeRef.current).catch(() => {});
        }
      } else if (state === 'active' && soundRef.current) {
        if (playingRef.current && !nativeAudioAvailable) {
          void soundRef.current.getStatusAsync().then((st) => {
            if ('isLoaded' in st && st.isLoaded && !st.isPlaying) {
              console.info('[play] resume on foreground');
              void soundRef.current?.playAsync().catch(() => {});
            }
          }).catch(() => {});
        }
        // Some devices keep the ducked level after unlock; re-assert on the way
        // back in as well, with one delayed retry for slow focus hand-backs.
        void soundRef.current.setVolumeAsync(baseVolumeRef.current).catch(() => {});
        if (volumeRetryTimer) clearTimeout(volumeRetryTimer);
        volumeRetryTimer = setTimeout(() => {
          volumeRetryTimer = null;
          if (soundRef.current) void soundRef.current.setVolumeAsync(baseVolumeRef.current).catch(() => {});
        }, 700);
      }
    });
    return () => {
      sub.remove();
      if (volumeRetryTimer) clearTimeout(volumeRetryTimer);
      void disposeSound(soundRef.current);
      void disposeSound(nextSoundRef.current?.sound);
      nextSoundRef.current = null;
    };
    // disposeSound is a stable useCallback([]): this teardown must run exactly once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadAppSettings();
    void initNetworkType();
    // Pick up the operator's audio CDN before the first tap.
    void syncStreamRouting();
  }, []);

  // Load the source whenever the engine's current track changes. Playback intent
  // comes from the engine (see the playing effect below), so a paused listener
  // who advances the queue does not get audio started behind their back.
  useEffect(() => {
    if (!isApiConfigured() || !currentId) {
        console.info('[play] no current id', String(currentId));
      void disposeSound(soundRef.current);
      // Never stop the service from here. This branch also runs on boot while
      // the queue is restored, and it stopped the audio the listener still
      // heard (STOP landed with the player in state=3). Stopping is a user
      // action: logout goes through unloadSound, which still calls audioStop.
      soundRef.current = null;
      emitBuffering(false);
      return;
    }
    const track = currentTrackRef.current ?? tracksRef.current.find((x) => x.id === currentId);
    if (!track) {
      // Silent here is why an auto-advanced row could leave the deck dead with no
      // log and no error: the id reached the engine but no row described it.
      console.info('[play] no row for', currentId);
      return;
    }
    let cancelled = false;
    const myGen = ++loadGenRef.current;
    const warmController = new AbortController();
    loadingRef.current = true;
    const knownTrackDurationMs = Math.max(0, (track.duration ?? 0) * 1000);
    lastEngineSecond.current = -1;
    emitPosition({ positionMs: 0, durationMs: knownTrackDurationMs });
    emitBuffering(true);
    void (async () => {
      try {
        const previous = soundRef.current;
        soundRef.current = null;
        console.info('[play] load entry', track.id, Boolean(previous));
        // Await the teardown: the next create must not overlap this unload on the
        // shared native queue (see disposeSound). But an unload issued while the
        // screen is off can hang on a dead socket, and an unbounded await here
        // stalled the whole loader — no sound, no error, no log, for the next
        // track. Bound it: a deck that has not unloaded in 3 s is already gone.
        if (previous) {
          await Promise.race([
            disposeSound(previous),
            new Promise((r) => setTimeout(r, 3000)),
          ]);
          console.info('[play] teardown released');
        }
        // No timer debounce here. `setTimeout` is throttled once the screen is off,
        // which stalled the loader for minutes after an auto-advance — the track
        // only started when the phone was unlocked. The generation check below
        // already discards superseded loads, and it is synchronous.
        if (cancelled || loadGenRef.current !== myGen) {
          console.info('[play] load cancelled', track.id, cancelled, myGen, loadGenRef.current);
          return;
        }
        const local = pinsRef.current.find((p) => p.id === track.id)?.uri;
        const appSettings = getAppSettings();
        if (appSettings.offlineOnly && !local && !track.streamUrl.startsWith('file://')) {
          if (nativeAudioAvailable) await audioStop();
          emitBuffering(false);
          engine.pause();
          announceRef.current('حالت فقط آفلاین فعال است — فقط فایل‌های ذخیره‌شده قابل پخش هستند');
          return;
        }
        const resolvedUri = withQuality(local ?? trackStreamUrl(track), Boolean(local));
        console.info('[play] load start', track.id, resolvedUri.slice(0, 70));
        crossfadeDuckedRef.current = false;
        const initialVolume = appSettings.crossfadeSec > 0 ? Math.min(0.25, baseVolumeRef.current) : baseVolumeRef.current;
        const loadOpts = {
          shouldPlay: playingRef.current,
          progressUpdateIntervalMillis: 500,
          volume: initialVolume,
          rate: rateRef.current,
          shouldCorrectPitch: true,
        };
        const buildSource = (uri: string) => (
          local || uri.startsWith('file://') || !isOwnOrigin(uri)
            ? { uri }
            : { uri, headers: authRef.current() }
        );
        let sound: Audio.Sound;
        let adoptedNativeDeck = false;
        // Media3 owns its timeline; only expo-av needs a second JS deck.
        const preloaded = nativeAudioAvailable ? null : nextSoundRef.current;
        if (preloaded && preloaded.id === track.id) {
          nextSoundRef.current = null;
          preloadingDeckIdRef.current = null;
          sound = preloaded.sound;
          await sound.setRateAsync(rateRef.current, true).catch(() => {});
          await sound.setVolumeAsync(initialVolume).catch(() => {});
          if (playingRef.current) await sound.playAsync().catch(() => {});
        } else {
          if (preloaded) {
            nextSoundRef.current = null;
            preloadingDeckIdRef.current = null;
            void disposeSound(preloaded.sound);
          }
          // On Android the service owns the player: hand it the track and let
          // its ExoPlayer survive the Activity. A null deck (bridge missing,
          // service refused) falls through to expo-av so a listener never gets
          // a silent "playing" row.
          //
          // Resolver rows (YouTube/Spotify/Deezer) have no file until the relay
          // runs yt-dlp; a cold resolve over the EU hop takes 7-15 s, longer than
          // ExoPlayer's 8 s read timeout, so the service would fail with a source
          // error on exactly the rows the crawler just imported. Warm it first:
          // the ranged GET forces the resolver (fetch has no read timeout) and
          // the player's own request then hits the server's byte cache.
          const isResolverRow = track.streamUrl.startsWith('/api/v1/discover/');
          let resolverWarmed = false;
          if (nativeAudioAvailable && isResolverRow && !local && !appSettings.offlineOnly) {
            await warmResolverRow(apiUrl(track.streamUrl), warmController.signal);
            resolverWarmed = true;
          }
          if (cancelled || loadGenRef.current !== myGen) return;
          const nativeDeck = nativeAudioAvailable
            ? await createNativeDeck({
              queue: nativeQueueRequest(),
              isCurrent: () => !cancelled && loadGenRef.current === myGen,
              uri: resolvedUri,
              title: track.title,
              artist: track.artistName,
              artwork: track.coverUrl ? absoluteUrl(track.coverUrl) : null,
              positionMs: 0,
              shouldPlay: playingRef.current,
              trackId: track.id,
              // The row that just failed a load is retried with restart=true so
              // the native service stops the broken deck before the new hand-off.
              restart: nativeRetryIdRef.current === track.id,
            })
            : null;
          if (nativeDeck) {
            adoptedNativeDeck = Boolean(nativeDeck.adopted);
            await nativeDeck.setRateAsync(rateRef.current);
            await nativeDeck.setVolumeAsync(baseVolumeRef.current);
            sound = nativeDeck as unknown as Audio.Sound;
          } else {
            if (cancelled || loadGenRef.current !== myGen) return;
            try {
              // Resolver rows (YouTube/Spotify/Deezer) have no file until the relay
              // runs yt-dlp; a cold resolve over the EU hop legitimately takes
              // 7–15 s, well past the 6 s used for direct files.
              if (isResolverRow && !local && !appSettings.offlineOnly && !resolverWarmed) {
                // Warm the resolution with a tiny ranged GET first. The player cannot
                // do this itself: ExoPlayer's read timeout is 8 s and a cold resolve
                // answers later than that, which is the `HttpDataSourceException`
                // measured on the device. Fetch has no such ceiling, and the second
                // request the player makes then hits the server's byte cache.
                await warmResolverRow(apiUrl(track.streamUrl), warmController.signal);
                resolverWarmed = true;
              }
              if (cancelled || loadGenRef.current !== myGen) return;
              const loadTimeoutMs = isResolverRow ? 25_000 : PRIMARY_LOAD_TIMEOUT_MS;
              sound = await createSoundWithTimeout(buildSource(resolvedUri), loadOpts, loadTimeoutMs);
            } catch (primaryErr) {
              if (cancelled || loadGenRef.current !== myGen) return;
              const fallbackPath = track.streamUrl.startsWith('/api/v1/discover/')
                ? track.streamUrl
                : `/api/v1/stream/${encodeURIComponent(track.id)}`;
              const originUri = !local && !resolvedUri.startsWith('file://')
                ? withQuality(apiUrl(fallbackPath))
                : null;
              if (!originUri || originUri === resolvedUri) throw primaryErr;
              sound = await createSoundWithTimeout(buildSource(originUri), loadOpts);
            }
          }
        }
        if (cancelled || loadGenRef.current !== myGen) { await disposeSound(sound); return; }
        soundRef.current = sound;
        loadingRef.current = false;
        emitBuffering(false);
        // The service may only exist once a track has been handed to it, so this
        // is the first moment the equaliser (and its saved levels) can be applied.
        void applyEqualizerSettings();
        if (engine.getState().playing && !nativeQueueAvailable) {
          const st0 = await sound.getStatusAsync().catch(() => null);
          if (!st0 || !('isLoaded' in st0) || !st0.isLoaded || !st0.isPlaying) {
            await sound.playAsync().catch((e: unknown) => console.info('[play] start refused', String(e)));
          }
        }
        lastEngineSecond.current = -1;
        const knownDurationMs = Math.max(0, (track.duration ?? 0) * 1000);
        if (track.id.startsWith('pod-') && !adoptedNativeDeck) {
          const resumeMs = await getPodcastResumeMs(track.id);
          const nearEnd = knownDurationMs > 0 && resumeMs > knownDurationMs - 15_000;
          if (nearEnd) await savePodcastResumeMs(track.id, 0);
          if (!nearEnd && resumeMs > 5000 && (track.duration === 0 || resumeMs < knownDurationMs - 10_000)) {
            await sound.setPositionAsync(resumeMs).catch(() => undefined);
            emitPosition({ positionMs: resumeMs, durationMs: knownDurationMs });
          } else {
            emitPosition({ positionMs: 0, durationMs: knownDurationMs });
          }
        } else {
          emitPosition({ positionMs: 0, durationMs: knownDurationMs });
        }
        sound.setOnPlaybackStatusUpdate((st) => {
          if (cancelled || soundRef.current !== sound) return;
          const nativeState = (st as unknown as NativeDeckStatus).nativeState;
          if (nativeState) {
            const engineState = engine.getState();
            const selectedId = engineState.queue[engineState.index]?.id ?? null;
            const adopted = reconcileNativeTrack(nativeState.trackId, track.id, selectedId, engineState.queue.map((row) => row.id));
            if (adopted >= 0) {
              engine.adopt(adopted, nativeState.positionMs / 1000, nativeState.playWhenReady);
              return;
            }
            if (nativeState.trackId !== track.id) return;
            if (nativeState.stopAfterTriggered && stopAfterRef.current) {
              stopAfterRef.current = false;
              stopAfterCbRef.current?.();
            }
            if (nativeState.ended) {
              if (engineState.playing) engine.pause();
              emitBuffering(false);
              return;
            }
            if (engineState.playing !== nativeState.playWhenReady) {
              engine.adopt(engineState.index, nativeState.positionMs / 1000, nativeState.playWhenReady);
            }
          }
          if (!st.isLoaded) {
            if ('error' in st && st.error) {
              emitBuffering(false);
              const errorText = String(st.error);
              console.info('[play] load error', track.id, errorText);
              // The native service holds this row and retries it as soon as a
              // network comes back. Restarting the deck here calls audioStop(),
              // which clears the service queue and destroys that recovery path.
              if (nativeAudioAvailable && /^(NETWORK|ERROR_CODE_IO_NETWORK|ERROR_CODE_IO_UNSPECIFIED)/.test(errorText)) {
                emitBuffering(true);
                return;
              }
              // Native deck: retry the same row once before skipping. The relay's
              // yt-stream slot limiter answers 429 under load and a cold resolve
              // can outlast one read timeout; skipping would silently drop the
              // track the listener actually tapped.
              if (nativeAudioAvailable && nativeRetryIdRef.current !== track.id && failedSkipsRef.current < 3) {
                nativeRetryIdRef.current = track.id;
                setTimeout(() => setReloadToken((t) => t + 1), 1500);
                return;
              }
              // One dead stream must not stop the music. Skip forward instead of
              // pausing into a silent "playing" session (which is what left the
              // lock screen showing play while nothing came out).
              if (failedSkipsRef.current < 3) {
                failedSkipsRef.current += 1;
                setTimeout(() => {
                  const st2 = engine.getState();
                  if (st2.queue.length > 1) {
                    engine.next(true);
                  } else if (tracksRef.current.length > 1) {
                    const pool = tracksRef.current.slice(0, 30);
                    const at = Math.max(0, pool.findIndex((t) => t.id === track.id));
                    engine.setQueue(pool, (at + 1) % pool.length);
                    engine.play();
                  }
                }, 1200);
              } else {
                failedSkipsRef.current = 0;
                engine.pause();
                announceRef.current(tr('streamPlayFailed'));
              }
            }
            return;
          }
          failedSkipsRef.current = 0;
          // The one-retry budget is per load attempt: a track that recovered
          // must get its retry back for the next time it is played.
          nativeRetryIdRef.current = null;
          const ms = st.positionMillis ?? 0;
          emitBuffering(Boolean(st.isBuffering && !st.isPlaying));
          const secs = Math.floor(ms / 1000);
          // Publish the display position at ~1 Hz even though expo-av reports
          // every 500ms; only the NowPlayingBar leaf observes this store.
          // expo-av reports `durationMillis: 0` (not null) until the stream is fully
          // parsed — a podcast proxied from Radio Javan can stay at 0 for the whole
          // first seconds. `??` kept the 0, so the scrubber showed 0:00/0:00 and the
          // timeline never moved. Keep the duration the track already knows.
          // The engine reports sub-second placeholders (1 ms) while a proxied mp3 is
          // still being parsed. Trusting it made the scrubber compute 0/1ms → a full
          // bar and a 0:00 duration. When the track already knows its length, that
          // number wins until the engine reports something comparable.
          const knownDurationMs = Math.max(0, (track.duration ?? 0) * 1000);
          const engineDurationMs = st.durationMillis && st.durationMillis > 1000 ? st.durationMillis : 0;
          const reportedDuration = engineDurationMs > 0
            ? engineDurationMs
            : knownDurationMs || snapshotRef.current.durationMs;
          if (
            secs !== lastEngineSecond.current
            || Math.abs(ms - snapshotRef.current.positionMs) >= 250
            || reportedDuration !== snapshotRef.current.durationMs
          ) {
            emitPosition({ positionMs: ms, durationMs: reportedDuration });
          }
          // Keep the engine's position honest at 1 Hz — emitting on every 500ms
          // tick would re-render the screen twice as often for no gain.
          if (secs !== lastEngineSecond.current) {
            lastEngineSecond.current = secs;
            engine.setPosition(secs);
            if (track.id.startsWith('pod-')) void savePodcastResumeMs(track.id, ms);
            if (secs >= 2) {
              const stNow = engine.getState();
              const nextDeckTrack = stNow.queue[stNow.index + 1];
              if (
                nextDeckTrack
                && nextDeckTrack.id !== track.id
                && nextSoundRef.current?.id !== nextDeckTrack.id
                && preloadingDeckIdRef.current !== nextDeckTrack.id
              ) {
                preloadingDeckIdRef.current = nextDeckTrack.id;
                // Warm what the next row actually needs, in BOTH engines. A
                // resolver row has no file until yt-dlp runs (7–15 s cold, past
                // ExoPlayer's 8 s read timeout), so it is resolved here where
                // fetch has no such ceiling; a direct row is pulled into the
                // server's disk cache by the prefetch endpoint. The native
                // service path used to skip this entirely, so the track after
                // the one playing was always cold exactly when the listener
                // pressed Next.
                if (!getAppSettings().offlineOnly && !nextDeckTrack.streamUrl.startsWith('file://')) {
                  if (nextDeckTrack.streamUrl.startsWith('/api/v1/discover/')) {
                    void warmResolverRow(apiUrl(nextDeckTrack.streamUrl));
                  } else {
                    void fetch(apiUrl(`/api/v1/stream/${encodeURIComponent(nextDeckTrack.id)}/prefetch?quality=${desiredStreamQuality()}`), {
                      method: 'POST',
                      headers: { ...authRef.current() },
                    }).catch(() => undefined);
                  }
                }
                if (!nativeAudioAvailable && !getAppSettings().offlineOnly) {
                  const oldDeck = nextSoundRef.current;
                  nextSoundRef.current = null;
                  if (oldDeck) void disposeSound(oldDeck.sound);
                  const localDeck = pinsRef.current.find((p) => p.id === nextDeckTrack.id)?.uri;
                  const deckUri = withQuality(localDeck ?? trackStreamUrl(nextDeckTrack), Boolean(localDeck));
                  void createSoundWithTimeout(
                    localDeck || deckUri.startsWith('file://') || !isOwnOrigin(deckUri) ? { uri: deckUri } : { uri: deckUri, headers: authRef.current() },
                    {
                      shouldPlay: false,
                      progressUpdateIntervalMillis: 500,
                      volume: baseVolumeRef.current,
                      rate: rateRef.current,
                      shouldCorrectPitch: true,
                    },
                    20_000,
                  ).then((preSound) => {
                    if (preloadingDeckIdRef.current !== nextDeckTrack.id || loadGenRef.current !== myGen) {
                      void disposeSound(preSound);
                      return;
                    }
                    nextSoundRef.current = { id: nextDeckTrack.id, sound: preSound };
                  }).catch(() => {
                    if (preloadingDeckIdRef.current === nextDeckTrack.id) preloadingDeckIdRef.current = null;
                  });
                }
              }
            }
            const jm = (NativeModules as { KanzheMedia?: { updateProgress?: (pos: number, dur: number) => void } }).KanzheMedia;
            jm?.updateProgress?.(ms, reportedDuration);
            const cfMs = getAppSettings().crossfadeSec * 1000;
            const durMs = reportedDuration;
            const appActive = AppState.currentState === 'active';
            if (!nativeQueueAvailable && cfMs > 0 && appActive && durMs > cfMs + 2000 && ms >= durMs - cfMs) {
              crossfadeDuckedRef.current = true;
              const ratio = Math.max(0.15, Math.min(1, (durMs - ms) / cfMs));
              void sound.setVolumeAsync(ratio * baseVolumeRef.current).catch(() => {});
            } else if (crossfadeDuckedRef.current) {
              crossfadeDuckedRef.current = false;
              void sound.setVolumeAsync(baseVolumeRef.current).catch(() => {});
            }
          }
          if (st.didJustFinish) {
            console.info('[play] didJustFinish', track.id);
            if (track.id.startsWith('pod-')) void savePodcastResumeMs(track.id, 0);
            if (stopAfterRef.current) {
              stopAfterRef.current = false;
              stopAfterCbRef.current?.();
              engine.pause();
              return;
            }
            const wasId = engine.current()?.id ?? null;
            const stBefore = engine.getState();
            // `repeat === 'off'` never held: the engine is built with repeat 'all'
            // (App.tsx), so endless autoplay could never append anything and the
            // queue just wrapped around. What matters is that this was the last row.
            if (getAppSettings().autoPlayEndless && stBefore.repeat === 'off' && !getAppSettings().offlineOnly && stBefore.index >= stBefore.queue.length - 1) {
              const inQueue = new Set(stBefore.queue.map((q) => q.id));
              const candidates = tracksRef.current.filter((t) => !inQueue.has(t.id)).slice(0, 5);
              for (const c of candidates) engine.enqueue(c);
            }
            engine.next(true);
            // A queue that cannot advance is what actually stranded playback: a
            // track started from a single-row tap leaves a one-item queue, so
            // `next()` returns the same id and the deck was simply restarted. If
            // that restart is refused (the stream's socket was dropped while the
            // screen was off) nothing played and no state changed. Seed a real
            // queue from the catalogue instead of trusting a dead one.
            // What actually strands playback is an engine that "advanced" onto the
            // row it was already on: with repeat off at the end of a queue, or a
            // one-item queue, `next()` hands back the same id (sometimes null), the
            // loader is keyed on that id so it never runs, and the deck sits silent
            // under a "playing" session. Detect it and hand the engine a fresh row.
            const nextId = engine.current()?.id ?? null;
            const afterQueue = engine.getState().queue;
            if ((nextId === null || nextId === wasId) && stBefore.repeat === 'off' && getAppSettings().autoPlayEndless && !getAppSettings().offlineOnly && tracksRef.current.length > 0) {
              const pool = tracksRef.current.slice(0, 30);
              const at = Math.max(0, pool.findIndex((t) => t.id === wasId));
              const pick = pool[(at + 1) % pool.length];
              const fresh = pool.filter((t) => t.id !== wasId);
              if (pick && pick.id !== wasId) {
                engine.setQueue([pick, ...fresh.slice(0, 29)], 0);
              } else if (fresh.length) {
                engine.setQueue(fresh.slice(0, 30), 0);
              }
              engine.play();
              console.info('[play] seeded queue after finish', afterQueue.length, '->', engine.current()?.id ?? null);
            }
            // A one-track queue (or repeat: 'one') hands back the same id, so the
            // load effect — keyed on the id — would not run: restart the deck.
            if ((engine.current()?.id ?? null) === wasId && engine.getState().playing) {
              lastEngineSecond.current = -1;
              void sound.setVolumeAsync(baseVolumeRef.current).catch(() => {});
              void sound.setPositionAsync(0).then(() => sound.playAsync()).catch(() => undefined);
              void recordRecentTrack(track);
              void sendRef.current({
                key: playActionKey(track.id),
                method: 'POST',
                path: `/api/v1/tracks/${encodeURIComponent(track.id)}/plays`,
                headers: {
                  ...authRef.current(),
                  ...(profileRef.current ? { 'x-profile-id': profileRef.current } : {}),
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({ profileId: profileRef.current }),
              });
            }
          }
        });
        // Read the latest intent from the ref: a play tap while the file was
        // still loading must not be lost to a stale closure.
        if (playingRef.current) {
          if (!nativeQueueAvailable) await sound.playAsync();
          void recordRecentTrack(track);
          // Smooth crossfade-style volume ramp-in (0.25 -> baseVolume)
          const stepDelay = Math.max(80, Math.round((getAppSettings().crossfadeSec * 1000) / 4));
          if (getAppSettings().crossfadeSec > 0) {
            void (async () => {
              for (const v of [0.5, 0.75, 1.0]) {
                await new Promise((r) => setTimeout(r, stepDelay));
                if (soundRef.current === sound && !crossfadeDuckedRef.current) {
                  await sound.setVolumeAsync(v * baseVolumeRef.current).catch(() => {});
                }
              }
            })();
          }
          // A listen is recorded only after playback actually starts: a paused
          // deck (or a failed playAsync) must never bump the play count.
          // Profile id goes in the body and in the header helper; a ref keeps a
          // profile switch from reloading the current sound. Offline/failed
          // calls are queued for replay instead of dropping the listen.
          void sendRef.current({
            key: playActionKey(track.id),
            method: 'POST',
            path: `/api/v1/tracks/${encodeURIComponent(track.id)}/plays`,
            headers: {
              ...authRef.current(),
              ...(profileRef.current ? { 'x-profile-id': profileRef.current } : {}),
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ profileId: profileRef.current }),
          });
        }
      } catch (err) {
        if (cancelled) return;
        emitBuffering(false);
        // The loader gave up (both the direct URL and the origin fallback timed
        // out). Silently pausing here is what left the lock screen showing "play"
        // over a dead deck, so log it and step over the bad stream instead.
        // Measured on the device (v0.6.11, release): a YouTube-resolver row fails
        // here with `com.google.android.exoplayer2.upstream.HttpDataSourceException`
        // because the cold resolve over the EU hop takes longer than ExoPlayer's
        // 8 s read timeout — the JS 25 s budget never gets a chance to matter.
        // The fix is to resolve BEFORE handing the URL to the player.
        console.info('[play] load failed', track.id, String(err));
        if (failedSkipsRef.current < 3) {
          failedSkipsRef.current += 1;
          setTimeout(() => {
            const st2 = engine.getState();
            if (st2.queue.length > 1) {
              engine.next(true);
            } else if (tracksRef.current.length > 1) {
              const pool = tracksRef.current.slice(0, 30);
              const at = Math.max(0, pool.findIndex((t) => t.id === track.id));
              engine.setQueue(pool, (at + 1) % pool.length);
              engine.play();
            }
          }, 800);
        } else {
          failedSkipsRef.current = 0;
          engine.pause();
          announceRef.current(tr('streamPlayFailed'));
        }
      }
    })();
    return () => {
      cancelled = true;
      warmController.abort();
    };
    // `playing`, `authHeaders` and `queueOrSend` are intentionally read from
    // refs: a token refresh must never unload/recreate a Sound mid-track.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, reloadToken, engine, emitPosition, emitBuffering, tracksRef, pinsRef, profileRef, disposeSound, nativeQueueRequest]);

  // Mirror the engine's play/pause intent onto the expo-av sound.
  useEffect(() => {
    const sound = soundRef.current;
    if (!sound) return;
    void (async () => {
      const st = await sound.getStatusAsync();
      if (!st.isLoaded) return;
      if (nativeQueueAvailable) {
        const intent = (st as unknown as NativeDeckStatus).playWhenReady;
        if (!playing) await sound.pauseAsync();
        else if (intent === false) await sound.playAsync();
        return;
      }
      // A finished episode sits at the very end; pressing play there moved nothing
      // because expo-av refuses to "play" a completed deck. Rewind first.
      if (playing && !st.isPlaying && st.durationMillis && st.positionMillis >= st.durationMillis - 750) {
        await sound.setPositionAsync(0);
      }
      if (playing && !st.isPlaying) await sound.playAsync();
      else if (!playing && st.isPlaying) await sound.pauseAsync();
    })().catch(() => undefined);
  }, [playing]);

  // Native lock-screen / headset transport. Every handler delegates to the
  // SAME PlayerEngine method as its on-screen button, so remote controls can
  // never drift from the UI. Registered once; missing APIs are a no-op.
  useEffect(() => {
    const emitter = avRemoteEmitter();
    if (!emitter) return;
    const subscriptions = NATIVE_REMOTE_EVENTS.map(([event, action]) => (
      emitter.addListener(event, () => {
        if (event === 'remoteNextTrack' || event === 'nextTrack') {
          if (remoteNextRef.current) remoteNextRef.current();
          else { engine.next(); engine.play(); }
          return;
        }
        if (event === 'remotePreviousTrack' || event === 'previousTrack') {
          if (remotePrevRef.current) remotePrevRef.current();
          else { engine.prev(); engine.play(); }
          return;
        }
        action(engine);
      })
    ));
    return () => { for (const sub of subscriptions) sub.remove(); };
  }, [engine]);

  // Web fallback only: navigator.mediaSession does not exist on native builds.
  useEffect(() => {
    const session = mediaSession();
    if (!session) return;
    const bindings: ReadonlyArray<readonly [string, () => void]> = [
      ['play', () => engine.play()],
      ['pause', () => engine.pause()],
      ['previoustrack', () => {
        if (remotePrevRef.current) remotePrevRef.current();
        else { engine.prev(); engine.play(); }
      }],
      ['nexttrack', () => {
        if (remoteNextRef.current) remoteNextRef.current();
        else { engine.next(); engine.play(); }
      }],
    ];
    for (const [action, handler] of bindings) session.setActionHandler(action, handler);
    return () => {
      for (const [action] of bindings) session.setActionHandler(action, null);
    };
  }, [engine]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('kanzheRemoteCommand', (cmd: string) => {
      console.info('[remote]', cmd);
      if (cmd === 'next') {
        if (remoteNextRef.current) remoteNextRef.current();
        else { engine.next(); engine.play(); }
      } else if (cmd === 'prev') {
        if (remotePrevRef.current) remotePrevRef.current();
        else { engine.prev(); engine.play(); }
      }
      else if (cmd === 'screenOff' || cmd === 'screenOn' || cmd === 'focusGain') {
        // Re-assert audio mode + the user's volume when the OS or another app has
        // taken (and released) media focus, or the display toggled.
        void Audio.setAudioModeAsync(BACKGROUND_AUDIO_MODE).catch(() => {});
        crossfadeDuckedRef.current = false;
        if (soundRef.current) {
          void soundRef.current.setVolumeAsync(baseVolumeRef.current).catch(() => {});
        }
      } else if (cmd === 'focusDuck') {
        if (soundRef.current) {
          void soundRef.current.setVolumeAsync(baseVolumeRef.current * 0.4).catch(() => {});
        }
      } else if (cmd === 'focusLoss' || cmd === 'focusLossTransient') {
        // expo-av owns focus and pauses the deck itself on a real loss; pausing a
        // second time here turned our own focus re-request into an immediate stop.
        void 0;
      }
      else if (cmd === 'play') {
        // `engine.play()` alone is a no-op when the queue is empty (the state a
        // process restart leaves behind) — that was the lock-screen play button
        // that "did nothing until I opened the app".
        if (remotePlayRef.current) remotePlayRef.current();
        else engine.play();
      }
      else if (cmd === 'pause') engine.pause();
      else if (cmd === 'toggle') {
        if (playingRef.current) engine.pause();
        else if (remotePlayRef.current) remotePlayRef.current();
        else engine.play();
      } else if (cmd === 'like') {
        remoteLikeRef.current?.();
      } else if (cmd.startsWith('seek:')) {
        const posMs = Number(cmd.slice(5));
        if (Number.isFinite(posMs) && posMs >= 0 && soundRef.current) {
          void soundRef.current.setPositionAsync(posMs).catch(() => undefined);
          lastEngineSecond.current = Math.floor(posMs / 1000);
          engine.setPosition(posMs / 1000);
          emitPosition({ positionMs: posMs, durationMs: snapshotRef.current.durationMs });
        }
      }
    });
    return () => sub.remove();
  }, [engine, emitPosition]);

  // Publish what is playing (and its cover) so the Android notification / lock screen
  // and web mediaSession show the same title, artist and play state.
  useEffect(() => {
    const kanzheMedia = (NativeModules as {
      KanzheMedia?: {
        updateNowPlaying?: (title: string, artist: string, coverUrl: string | null, isPlaying: boolean) => void;
        clearNotification?: () => void;
      };
    }).KanzheMedia;
    if (kanzheMedia?.updateNowPlaying) {
      if (!current) {
        kanzheMedia.clearNotification?.();
      } else {
        kanzheMedia.updateNowPlaying(
          current.title,
          current.artistName,
          currentCoverUri ?? (current.coverUrl ? absoluteUrl(current.coverUrl) : null),
          playing,
        );
      }
    }

    const session = mediaSession();
    if (!session) return;
    if (!current) {
      session.metadata = null;
      session.playbackState = mediaPlaybackState(false, false);
      return;
    }
    const meta = mediaMetadataFor(current, currentCoverUri);
    const metadata = typeof MediaMetadata !== 'undefined'
      ? new MediaMetadata(meta)
      : (meta as unknown as MediaMetadata);
    session.metadata = metadata;
    session.playbackState = mediaPlaybackState(playing, true);
  }, [current, currentCoverUri, playing]);

  /**
   * Stall watchdog.
   *
   * When the screen is off, the OS can drop the audio socket (observed on this
   * device as `SocketException: Socket closed` inside ExoPlayer) while the engine
   * still believes it is playing. Nothing advanced the UI, so the bar looked
   * frozen and the next remote command landed on a dead deck. If the position has
   * not moved for ~20 s while we are supposed to be playing, reload the current
   * track once — a reload is cheap and restores the session.
   */
  useEffect(() => {
    let lastPos = -1;
    let lastMovedAt = Date.now();
    let recovering = false;
    const timer = setInterval(() => {
      if (!playingRef.current) {
        lastMovedAt = Date.now();
        return;
      }
      const pos = snapshotRef.current.positionMs;
      if (pos !== lastPos) {
        lastPos = pos;
        lastMovedAt = Date.now();
        return;
      }
      if (bufferingRef.current || loadingRef.current) {
        lastMovedAt = Date.now();
        return;
      }
      if (recovering || Date.now() - lastMovedAt < 20_000) return;
      recovering = true;
      console.info('[play] stall detected, reloading', currentId);
      lastMovedAt = Date.now();
      const sound = soundRef.current;
      void (async () => {
        try {
          const status = sound ? await sound.getStatusAsync().catch(() => null) : null;
          if (nativeAudioAvailable && status?.isLoaded && !status.isPlaying && !status.isBuffering) {
            engine.pause();
            return;
          }
          if (status && 'isLoaded' in status && status.isLoaded && !status.isPlaying) {
            // A loaded-but-silent deck usually means the stream socket died while
            // the screen was off; nudging play is enough.
            await sound!.playAsync().catch(() => {});
          } else {
            // Not loaded (or errored): rebuild the sound from the same track. The
            // loader is keyed on the token, so this is the only way back.
            console.info('[play] reloading dead deck', currentId);
            setReloadToken((n) => n + 1);
          }
        } finally {
          setTimeout(() => { recovering = false; }, 30_000);
        }
      })();
    }, 5000);
    return () => clearInterval(timer);
    // currentId is read through the loader; the watchdog only needs the refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine]);

  const seekBy = useCallback(async (seconds: number) => {
    const sound = soundRef.current;
    if (!sound) return;
    const st = await sound.getStatusAsync();
    if (!st.isLoaded) return;
    // Same trap as seekTo: a 0/1 ms engine duration clamps every relative jump.
    const engineDur = st.durationMillis && st.durationMillis > 1000 ? st.durationMillis : 0;
    const limit = Math.max(engineDur, snapshotRef.current.durationMs);
    const target = (st.positionMillis ?? 0) + seconds * 1000;
    const next = limit > 0 ? Math.min(Math.max(0, target), limit) : Math.max(0, target);
    await sound.setPositionAsync(next);
    lastEngineSecond.current = Math.floor(next / 1000);
    engine.setPosition(next / 1000);
    emitPosition({ positionMs: next, durationMs: snapshotRef.current.durationMs });
  }, [engine, emitPosition]);

  const seekTo = useCallback(async (positionMs: number) => {
    const sound = soundRef.current;
    if (!sound) return;
    const st = await sound.getStatusAsync();
    if (!st.isLoaded) return;
    // expo-av reports `durationMillis` as 0/1 while a proxied stream is still being
    // parsed; clamping to that pulled every seek back to 0:00, which reads as "the
    // timeline does nothing". Use the duration the track already knows.
    const engineDur = st.durationMillis && st.durationMillis > 1000 ? st.durationMillis : 0;
    const knownDur = snapshotRef.current.durationMs;
    const limit = Math.max(engineDur, knownDur);
    const next = limit > 0 ? Math.min(Math.max(0, positionMs), limit) : Math.max(0, positionMs);
    await sound.setPositionAsync(next);
    lastEngineSecond.current = Math.floor(next / 1000);
    engine.setPosition(next / 1000);
    emitPosition({ positionMs: next, durationMs: snapshotRef.current.durationMs });
  }, [engine, emitPosition]);

  const setRate = useCallback(async (rate: number) => {
    rateRef.current = rate;
    const sound = soundRef.current;
    if (!sound) return;
    await sound.setRateAsync(rate, true).catch(() => undefined);
  }, []);

  const setVolume = useCallback(async (volume: number) => {
    const clamped = Math.max(0, Math.min(1, volume));
    baseVolumeRef.current = clamped;
    const sound = soundRef.current;
    if (!sound) return;
    await sound.setVolumeAsync(clamped).catch(() => undefined);
  }, []);

  /**
   * Duck the current deck without touching the listener's chosen volume.
   *
   * The sleep timer used to call `setVolume`, which writes `baseVolumeRef` — so a
   * 15-second fade permanently replaced the user's volume with 0.04 (then "restored"
   * it to 1). These two helpers only ever touch the live Sound object.
   */
  const duckVolume = useCallback(async (volume: number) => {
    const sound = soundRef.current;
    if (!sound) return;
    await sound.setVolumeAsync(Math.max(0, Math.min(1, volume))).catch(() => undefined);
  }, []);

  const restoreVolume = useCallback(async () => {
    const sound = soundRef.current;
    if (!sound) return;
    await sound.setVolumeAsync(baseVolumeRef.current).catch(() => undefined);
  }, []);

  const unloadSound = useCallback(async () => {
    loadGenRef.current += 1;
    const had = soundRef.current;
    await disposeSound(had);
    soundRef.current = null;
    // Logout / explicit release: the service owns the audio now, so it has to be
    // told to stop (unload alone no longer pauses it).
    if (nativeAudioAvailable) await audioStop();
    emitBuffering(false);
  }, [emitBuffering, disposeSound]);

  /**
   * Force the loader to run again for the row that is already current.
   *
   * The loader is keyed on `currentId`, so replaying a restored row (the queue was
   * empty, nothing was ever loaded) does not retrigger it: `play()` flips the UI and
   * the media session to "playing" while no Sound exists — silence with a pause
   * button. Callers that seed a queue for the already-current row bump this.
   */
  const reloadSound = useCallback(() => setReloadToken((n) => n + 1), []);

  return {
    position, seekBy, seekTo, setRate, setVolume, duckVolume, restoreVolume, resetPosition, unloadSound, buffering,
    reloadSound,
  };
}

/** Stable wrapper object so subscribers can take it as a single dependency. */
function useMemoPositionStore(subscribe: PositionStore['subscribe'], getSnapshot: PositionStore['getSnapshot']): PositionStore {
  return useMemoStore(subscribe, getSnapshot);
}

function useMemoStore<T>(subscribe: Store<T>['subscribe'], getSnapshot: Store<T>['getSnapshot']): Store<T> {
  const storeRef = useRef<Store<T> | null>(null);
  if (!storeRef.current) storeRef.current = { subscribe, getSnapshot };
  return storeRef.current;
}
