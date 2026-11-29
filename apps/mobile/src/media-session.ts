/**
 * Lock-screen / headset integration — pure pieces shared by the mobile player.
 *
 * expo-av owns the audio session; these helpers only describe the audio mode,
 * the notification metadata and the remote-control event mapping. They are
 * framework-light so they can be unit-tested without mounting the app.
 */
import { NativeEventEmitter, NativeModules } from 'react-native';
import { Audio, InterruptionModeAndroid } from 'expo-av';
import type { Track } from '@jamiomusic/core';
import type { PlayerEngine } from '@jamiomusic/core';

/**
 * Keeps a stream alive when the screen locks or the app is backgrounded, and
 * keeps headset/media-button routing with us instead of ducking behind another
 * app. Set once at startup by usePlayback.
 */
export const BACKGROUND_AUDIO_MODE: Parameters<typeof Audio.setAudioModeAsync>[0] = {
  playsInSilentModeIOS: true,
  staysActiveInBackground: true,
  interruptionModeAndroid: InterruptionModeAndroid.DoNotMix,
  shouldDuckAndroid: false,
};

export interface MediaSessionTrack {
  title: string;
  artist: string;
  artwork: { src: string; sizes: string; type: string }[];
}

/** Pure: the lock-screen/notification metadata for a track and its cover URI. */
export function mediaMetadataFor(track: Track, coverUri: string | null): MediaSessionTrack {
  return {
    title: track.title,
    artist: track.artistName,
    artwork: coverUri ? [{ src: coverUri, sizes: '512x512', type: 'image/jpeg' }] : [],
  };
}

export type MediaPlaybackState = 'none' | 'playing' | 'paused';

/** Pure: engine playing flag + presence of a track → a MediaSession state. */
export function mediaPlaybackState(playing: boolean, hasTrack: boolean): MediaPlaybackState {
  if (!hasTrack) return 'none';
  return playing ? 'playing' : 'paused';
}

/** The slice of the web MediaSession API used here (Expo/RN web; absent on native). */
interface MediaSessionLike {
  metadata: unknown | null;
  playbackState: string;
  setActionHandler(action: string, handler: (() => void) | null): void;
}

/** Feature-detected accessor — a missing media session is never an error. */
export function mediaSession(): MediaSessionLike | null {
  const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as unknown as
    | { mediaSession?: MediaSessionLike }
    | undefined;
  return nav?.mediaSession ?? null;
}

/**
 * The native side of lock-screen / headset transport. On builds where either
 * piece is missing (Expo web, older RN, unit tests) this returns null and the
 * web MediaSession fallback takes over — a missing native API is never an error.
 */
interface RemoteControlEmitter {
  addListener(event: string, callback: (...args: unknown[]) => void): { remove(): void };
}

export function avRemoteEmitter(): RemoteControlEmitter | null {
  try {
    const modules = NativeModules as unknown as Record<string, unknown | undefined>;
    const nativeModule = modules.EXAV ?? modules.AV ?? modules.ExponentAV;
    if (!nativeModule) return null;
    const Emitter = NativeEventEmitter as unknown as
      | (new (module: unknown) => RemoteControlEmitter)
      | undefined;
    if (typeof Emitter !== 'function') return null;
    return new Emitter(nativeModule);
  } catch {
    return null;
  }
}

/** Remote-command event names forwarded by the native AV module, normalised. */
export const NATIVE_REMOTE_EVENTS: ReadonlyArray<readonly [string, (engine: PlayerEngine) => void]> = [
  ['remotePlay', (engine) => engine.play()],
  ['play', (engine) => engine.play()],
  ['remotePause', (engine) => engine.pause()],
  ['pause', (engine) => engine.pause()],
  ['remoteNextTrack', (engine) => engine.next()],
  ['nextTrack', (engine) => engine.next()],
  ['remotePreviousTrack', (engine) => engine.prev()],
  ['previousTrack', (engine) => engine.prev()],
  ['remoteStop', (engine) => engine.pause()],
  ['stop', (engine) => engine.pause()],
];
