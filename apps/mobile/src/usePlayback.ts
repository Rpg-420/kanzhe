/**
 * Audio lifecycle, lock-screen integration and the playback position store.
 *
 * The expo-av `Sound` and the engine's transport intents live here; the root
 * App only passes the current track and receives a tiny position store that the
 * NowPlayingBar leaf subscribes to. That keeps 500ms status ticks (and the 1 Hz
 * engine position ticks) out of the App render tree.
 */
import {
  useCallback, useEffect, useRef,
  type MutableRefObject,
} from 'react';
import { DeviceEventEmitter, NativeModules } from 'react-native';
import { Audio } from 'expo-av';
import { PlayerEngine, type Track } from '@jamiomusic/core';
import { absoluteUrl, isConfigured } from './config';
import {
  avRemoteEmitter, BACKGROUND_AUDIO_MODE, mediaMetadataFor, mediaPlaybackState,
  mediaSession, NATIVE_REMOTE_EVENTS,
} from './media-session';
import { playActionKey, type NewQueuedAction } from '../offline-actions';
import { isDataSaverEnabled } from './data-saver';
import { getPodcastResumeMs, savePodcastResumeMs } from './podcast-resume';
import { recordRecentTrack } from './recent-history';
import { getAppSettings, loadAppSettings } from './settings-store';
import { tr } from './strings';
import type { LocalPin } from './types';
import type { QueueSendResult } from './useOfflineSync';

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
}

export interface Playback {
  position: PositionStore;
  seekBy: (seconds: number) => Promise<void>;
  seekTo: (positionMs: number) => Promise<void>;
  setRate: (rate: number) => Promise<void>;
  setVolume: (volume: number) => Promise<void>;
  resetPosition: () => void;
  unloadSound: () => Promise<void>;
  /** expo-av reports the stream is still filling; drives the "preparing" label. */
  buffering: Store<boolean>;
}

export function usePlayback({
  engine, currentId, current, currentCoverUri, playing,
  tracksRef, pinsRef, profileRef, authHeaders, queueOrSend, announce,
}: UsePlaybackOptions): Playback {
  const soundRef = useRef<Audio.Sound | null>(null);
  const lastEngineSecond = useRef(-1);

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
    return () => { soundRef.current?.unloadAsync().catch(() => {}); };
  }, []);

  useEffect(() => {
    void loadAppSettings();
  }, []);

  // Load the source whenever the engine's current track changes. Playback intent
  // comes from the engine (see the playing effect below), so a paused listener
  // who advances the queue does not get audio started behind their back.
  useEffect(() => {
    if (!isConfigured || !currentId) {
      void soundRef.current?.unloadAsync().catch(() => {});
      soundRef.current = null;
      return;
    }
    const track = currentTrackRef.current ?? tracksRef.current.find((x) => x.id === currentId);
    if (!track) return;
    let cancelled = false;
    void (async () => {
      try {
        const previous = soundRef.current;
        soundRef.current = null;
        if (previous) await previous.unloadAsync().catch(() => {});
        if (cancelled) return;
        const local = pinsRef.current.find((p) => p.id === track.id)?.uri;
        const appSettings = getAppSettings();
        if (appSettings.offlineOnly && !local && !track.streamUrl.startsWith('file://')) {
          engine.pause();
          announceRef.current('حالت فقط آفلاین فعال است — فقط فایل‌های ذخیره‌شده قابل پخش هستند');
          return;
        }
        let resolvedUri = local ?? (track.streamUrl.startsWith('file://') ? track.streamUrl : absoluteUrl(track.streamUrl));
        if (!local && isDataSaverEnabled() && resolvedUri.includes('/api/v1/tracks/') && !resolvedUri.includes('quality=')) {
          resolvedUri += (resolvedUri.includes('?') ? '&' : '?') + 'quality=128';
        }
        const { sound } = await Audio.Sound.createAsync(
          { uri: resolvedUri },
          { shouldPlay: false, progressUpdateIntervalMillis: 500, volume: appSettings.crossfadeSec > 0 ? 0.25 : 1.0 },
        );
        if (cancelled) { await sound.unloadAsync().catch(() => {}); return; }
        soundRef.current = sound;
        lastEngineSecond.current = -1;
        const resumeMs = await getPodcastResumeMs(track.id);
        // A resume point inside the last quarter-minute is the tail of a finished
        // episode, not a place to start: it parked the scrubber at the end and the
        // timeline looked frozen. Treat it as "start over".
        const knownDurationMs = Math.max(0, (track.duration ?? 0) * 1000);
        const nearEnd = knownDurationMs > 0 && resumeMs > knownDurationMs - 15_000;
        if (nearEnd) await savePodcastResumeMs(track.id, 0);
        if (!nearEnd && resumeMs > 5000 && (track.duration === 0 || resumeMs < knownDurationMs - 10_000)) {
          await sound.setPositionAsync(resumeMs).catch(() => undefined);
          emitPosition({ positionMs: resumeMs, durationMs: Math.max(0, (track.duration ?? 0) * 1000) });
        } else {
          emitPosition({ positionMs: 0, durationMs: Math.max(0, (track.duration ?? 0) * 1000) });
        }
        sound.setOnPlaybackStatusUpdate((st) => {
          if (!st.isLoaded) return;
          const ms = st.positionMillis ?? 0;
          emitBuffering(Boolean(st.isBuffering));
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
          const reportedDuration = knownDurationMs > 0
            ? knownDurationMs
            : engineDurationMs || snapshotRef.current.durationMs;
          if (secs !== lastEngineSecond.current || reportedDuration !== snapshotRef.current.durationMs) {
            emitPosition({ positionMs: ms, durationMs: reportedDuration });
          }
          // Keep the engine's position honest at 1 Hz — emitting on every 500ms
          // tick would re-render the screen twice as often for no gain.
          if (secs !== lastEngineSecond.current) {
            lastEngineSecond.current = secs;
            engine.setPosition(secs);
            if (track.id.startsWith('pod-')) void savePodcastResumeMs(track.id, ms);
            const jm = (NativeModules as { JamioMedia?: { updateProgress?: (pos: number, dur: number) => void } }).JamioMedia;
            jm?.updateProgress?.(ms, reportedDuration);
            const cfMs = getAppSettings().crossfadeSec * 1000;
            const durMs = reportedDuration;
            if (cfMs > 0 && durMs > cfMs + 2000 && ms >= durMs - cfMs) {
              const ratio = Math.max(0.15, Math.min(1, (durMs - ms) / cfMs));
              void sound.setVolumeAsync(ratio).catch(() => {});
            }
          }
          if (st.didJustFinish) {
            if (track.id.startsWith('pod-')) void savePodcastResumeMs(track.id, 0);
            const wasId = engine.current()?.id ?? null;
            const stBefore = engine.getState();
            if (getAppSettings().autoPlayEndless && stBefore.repeat === 'off' && stBefore.index >= stBefore.queue.length - 1) {
              const inQueue = new Set(stBefore.queue.map((q) => q.id));
              const candidates = tracksRef.current.filter((t) => !inQueue.has(t.id)).slice(0, 5);
              for (const c of candidates) engine.enqueue(c);
            }
            engine.next(true);
            // A one-track queue (or repeat: 'one') hands back the same id, so the
            // load effect — keyed on the id — would not run: restart the deck.
            if ((engine.current()?.id ?? null) === wasId) {
              void sound.setPositionAsync(0).then(() => sound.playAsync()).catch(() => undefined);
            }
          }
        });
        // Read the latest intent from the ref: a play tap while the file was
        // still loading must not be lost to a stale closure.
        if (playingRef.current) {
          await sound.playAsync();
          void recordRecentTrack(track);
          // Smooth crossfade-style volume ramp-in (0.25 -> 1.0)
          const stepDelay = Math.max(80, Math.round((getAppSettings().crossfadeSec * 1000) / 4));
          if (getAppSettings().crossfadeSec > 0) {
            void (async () => {
              for (const v of [0.5, 0.75, 1.0]) {
                await new Promise((r) => setTimeout(r, stepDelay));
                if (soundRef.current === sound) await sound.setVolumeAsync(v).catch(() => {});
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
      } catch {
        engine.pause();
        announceRef.current(tr('streamPlayFailed'));
      }
    })();
    return () => { cancelled = true; };
    // `playing`, `authHeaders` and `queueOrSend` are intentionally read from
    // refs: a token refresh must never unload/recreate a Sound mid-track.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, engine, emitPosition, emitBuffering, tracksRef, pinsRef, profileRef]);

  // Mirror the engine's play/pause intent onto the expo-av sound.
  useEffect(() => {
    const sound = soundRef.current;
    if (!sound) return;
    void (async () => {
      const st = await sound.getStatusAsync();
      if (!st.isLoaded) return;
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
      emitter.addListener(event, () => action(engine))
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
      ['previoustrack', () => engine.prev()],
      ['nexttrack', () => engine.next()],
    ];
    for (const [action, handler] of bindings) session.setActionHandler(action, handler);
    return () => {
      for (const [action] of bindings) session.setActionHandler(action, null);
    };
  }, [engine]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('jamioRemoteCommand', (cmd: string) => {
      if (cmd === 'next') engine.next();
      else if (cmd === 'prev') engine.prev();
      else if (cmd === 'play') engine.play();
      else if (cmd === 'pause') engine.pause();
      else if (cmd === 'toggle') {
        if (playingRef.current) engine.pause();
        else engine.play();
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
    const jamioMedia = (NativeModules as {
      JamioMedia?: {
        updateNowPlaying?: (title: string, artist: string, coverUrl: string | null, isPlaying: boolean) => void;
        clearNotification?: () => void;
      };
    }).JamioMedia;
    if (jamioMedia?.updateNowPlaying) {
      if (!current) {
        jamioMedia.clearNotification?.();
      } else {
        jamioMedia.updateNowPlaying(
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
    const sound = soundRef.current;
    if (!sound) return;
    await sound.setRateAsync(rate, true);
  }, []);

  const setVolume = useCallback(async (volume: number) => {
    const sound = soundRef.current;
    if (!sound) return;
    await sound.setVolumeAsync(Math.max(0, Math.min(1, volume))).catch(() => undefined);
  }, []);

  const unloadSound = useCallback(async () => {
    await soundRef.current?.unloadAsync().catch(() => undefined);
    soundRef.current = null;
    emitBuffering(false);
  }, [emitBuffering]);

  return { position, seekBy, seekTo, setRate, setVolume, resetPosition, unloadSound, buffering };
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
