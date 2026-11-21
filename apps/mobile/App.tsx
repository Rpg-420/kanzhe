/**
 * Jamio Music mobile — real playback via expo-av from the same API.
 *
 * Set EXPO_PUBLIC_API_URL (e.g. http://<LAN-IP>:4001) and run `npm run start`.
 * There is no baked-in server address: if the env var is missing the app says so.
 * The session token is kept in the OS keychain (expo-secure-store), so closing
 * the app no longer logs the listener out.
 *
 * Playback state — queue order, next/prev, shuffle, repeat, position — lives in
 * the shared `PlayerEngine` from @jamiomusic/core, the same brain the web and
 * desktop players use, so the three surfaces cannot drift. This file owns only
 * the expo-av `Sound` and the rendering.
 */
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, FlatList, I18nManager, Image, KeyboardAvoidingView, NativeEventEmitter, NativeModules, Platform, Pressable, StyleSheet, Text, TextInput, View,
  type AppStateStatus,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Audio, InterruptionModeAndroid } from 'expo-av';
import * as SecureStore from 'expo-secure-store';
// @ts-ignore installed with `npx expo install expo-file-system`
import * as FileSystem from 'expo-file-system';
import {
  DEFAULT_LOCALE, PlayerEngine, faNum, formatDuration, t,
  type Locale, type MessageKey, type MessageParams, type PlayerState, type Track,
} from '@jamiomusic/core';
import { absoluteUrl, apiUrl, isConfigured, STORAGE_KEYS } from './src/config';
import {
  actionIsDeferred, actionIsWaiting, actionKind, actionSummary, applyConflictResolution, clearConflicts, clearOfflineActions,
  dismissConflict, enqueueOfflineAction, isDeviceOffline, playActionKey, readConflicts, readQueue, releaseDeferredActions,
  replayOfflineActions,
  type ConflictResolutionChoice, type NewQueuedAction, type QueuedAction, type ReplayConflict,
} from './offline-actions';

// Web applies document direction immediately. Native forceRTL requires an
// actual reload; use an already-present native reload API rather than adding a
// dependency or pretending the synchronous setter is sufficient.
I18nManager.allowRTL(true);
if (Platform.OS === 'web' && typeof document !== 'undefined') {
  document.documentElement.dir = 'rtl';
  document.documentElement.lang = 'fa';
} else if (!I18nManager.isRTL) {
  I18nManager.forceRTL(true);
  const updates = NativeModules.ExpoUpdates as { reload?: () => void } | undefined;
  const dev = NativeModules.DevSettings as { reload?: () => void } | undefined;
  if (typeof updates?.reload === 'function') updates.reload();
  else if (typeof dev?.reload === 'function') dev.reload();
}

const LOCALE: Locale = DEFAULT_LOCALE;

/** `t()` bound to the app locale, so no screen hand-rolls a Persian literal. */
const tr = (key: MessageKey, params?: MessageParams): string => t(LOCALE, key, params);

/**
 * The two mobile-only screens (missing EXPO_PUBLIC_API_URL, network down) have
 * no key in the shared catalog yet. Named once here rather than inlined at each
 * use, so they are one patch away from moving into packages/core/messages.ts.
 */
const MOBILE_STRINGS = {
  notConfigured: 'تنظیم نشده',
  notConfiguredHint: 'EXPO_PUBLIC_API_URL را ست کن (مثلاً http://192.168.1.10:4001) و دوباره اجرا کن.',
  catalogFailed: 'بارگذاری کاتالوگ نشد',
  networkFailed: 'اتصال به سرور برقرار نشد',
  pinFailed: 'پین نشد — اتصال یا فایل موجود نیست',
  addToQueue: 'افزودن به صف',
  playNext: 'پخش بعدی',
  queued: 'به صف اضافه شد',
  playingNext: 'بعدی پخش می‌شود',
  alreadyQueued: 'از قبل در صف است',
  profiles: 'پروفایل‌ها',
  activeProfile: 'پروفایل فعال',
  rooms: 'اتاقهای شنیدن با هم',
  roomHint: 'کد اتاق را از میزبان بگیر و وارد کن',
  roomCode: 'کد اتاق',
  joinRoom: 'پیوستن',
  roomJoined: 'به اتاق پیوستی',
  roomJoinFailed: 'پیوستن به اتاق نشد — کد را چک کن',
  // Offline action queue: an action is saved locally and replayed on reconnect.
  savedOffline: 'بدون اتصال — عملیات ذخیره شد و پس از اتصال ارسال می‌شود',
  replayDone: 'عملیات ذخیره‌شده ارسال شد',
  replayPartial: 'برخی عملیات ارسال نشد — فهرست تعارضات را ببین',
  actionFailed: 'عملیات انجام نشد — دوباره تلاش کن',
  reauthRequired: 'نشست پایان یافته است — برای ادامه دوباره وارد شو',
  likeTrack: 'پسندیدن',
  unlikeTrack: 'حذف پسند',
  addToPlaylist: 'افزودن به پلیلیست',
  pickPlaylist: 'انتخاب پلیلیست برای',
  noPlaylists: 'پلیلیستی یافت نشد',
  // Explicit offline mode + visible queue / conflicts (mobile-only screens).
  onlineMode: 'آنلاین',
  offlineModeOn: 'حالت آفلاین',
  offlineTurnOn: 'روشن کردن حالت آفلاین',
  offlineTurnOff: 'خاموش کردن حالت آفلاین',
  offlineBadge: 'صف عملیات آفلاین',
  pendingTitle: 'عملیات در انتظار',
  pendingEmpty: 'عملیاتی در انتظار نیست',
  conflictsTitle: 'عملیات انجام نشده',
  conflictsEmpty: 'تعارضی وجود ندارد',
  conflictError: 'خطا',
  dismissConflict: 'حذف',
  dismissAllConflicts: 'حذف همه',
  kindLike: 'پسندیدن',
  kindUnlike: 'حذف پسند',
  kindPlaylist: 'پلیلیست',
  kindPlay: 'پخش',
  kindOther: 'عملیات',
  statusReady: 'آماده ارسال',
  statusWaiting: 'در انتظار تلاش مجدد',
  // Per-conflict resolution: the listener decides whose version wins.
  retryNow: 'تلاش مجدد',
  serverWins: 'نسخه سرور',
  localWins: 'نسخه محلی',
  statusDeferred: 'به تعویق افتاده',
  replayDeferred: 'ارسال عملیات معوق',
  conflictRetryDone: 'عملیات دوباره در صف قرار گرفت',
  conflictServerDone: 'نسخه سرور پذیرفته شد',
  conflictLocalDone: 'عملیات محلی به تعویق افتاد',
  deferredReleased: 'عملیات معوق ارسال شد',
} as const;

/** Farsi label for a pending action's kind. */
function pendingKindLabel(action: QueuedAction): string {
  switch (actionKind(action)) {
    case 'like': return MOBILE_STRINGS.kindLike;
    case 'unlike': return MOBILE_STRINGS.kindUnlike;
    case 'playlist': return MOBILE_STRINGS.kindPlaylist;
    case 'play': return MOBILE_STRINGS.kindPlay;
    default: return MOBILE_STRINGS.kindOther;
  }
}

/** Farsi label for a pending action's replay state. */
function pendingStatusLabel(action: QueuedAction): string {
  if (actionIsDeferred(action)) return MOBILE_STRINGS.statusDeferred;
  return actionIsWaiting(action)
    ? MOBILE_STRINGS.statusWaiting
    : MOBILE_STRINGS.statusReady;
}

/** Seconds skipped by the −15 / +15 buttons. */
const SKIP_SECONDS = 15;
// Documents are backed up and not purged by the OS; the cache can be cleared
// at any time, which would silently "forget" pins and orphan the audio files.
const PIN_DIR = FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? '';
const PINS_FILE = `${PIN_DIR}jm-pins.json`;

// Offline catalog: the same documents directory as pins, one JSON envelope per
// endpoint plus a cover manifest. Documents are not purged by the OS; entries
// older than the TTL are treated as a miss and refreshed on the next online run.
const CACHE_DIR = `${PIN_DIR}jm-cache/`;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PROFILE_KEY = 'jm_profile';
/** Persisted "stay offline" switch: '1' forces every mutation into the queue. */
const OFFLINE_MODE_KEY = 'jm_offline_mode';

type CacheEnvelope<T> = { cachedAt: number; data: T };
type CoverEntry = { uri: string; url: string; cachedAt: number };
type Profile = { id: string; name: string; isDefault?: boolean; avatarUrl?: string | null; kidMode?: boolean };
type Playlist = { id: string; name: string };
type RoomSummary = { id: string; title: string; host: string; members: number };

async function writeCache<T>(key: string, data: T): Promise<void> {
  try {
    await FileSystem.makeDirectoryAsync(CACHE_DIR, { intermediates: true });
    const envelope: CacheEnvelope<T> = { cachedAt: Date.now(), data };
    await FileSystem.writeAsStringAsync(`${CACHE_DIR}${key}.json`, JSON.stringify(envelope));
  } catch { /* read-only filesystem or full disk — online play still works */ }
}

async function readCache<T>(key: string): Promise<T | null> {
  try {
    const raw = await FileSystem.readAsStringAsync(`${CACHE_DIR}${key}.json`);
    const envelope = JSON.parse(raw) as CacheEnvelope<T>;
    if (!envelope || typeof envelope.cachedAt !== 'number') return null;
    if (Date.now() - envelope.cachedAt > CACHE_TTL_MS) return null;
    return envelope.data ?? null;
  } catch { return null; }
}

function freshCover(entry: CoverEntry | undefined, url: string): string | null {
  if (!entry || entry.url !== url || Date.now() - entry.cachedAt > CACHE_TTL_MS) return null;
  return entry.uri;
}

// ── lock-screen / headset integration (pure pieces) ───────────────────────
/**
 * The expo-av audio mode that keeps a stream alive when the screen locks or the
 * app is backgrounded, and keeps headset/media-button routing with us instead
 * of ducking behind another app. Set once at startup (see the effect below).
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
function mediaSession(): MediaSessionLike | null {
  const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as unknown as
    | { mediaSession?: MediaSessionLike }
    | undefined;
  return nav?.mediaSession ?? null;
}

/**
 * The native side of lock-screen / headset transport. expo-av owns the audio
 * session (see BACKGROUND_AUDIO_MODE and Audio.Sound), and its native module is
 * exposed as a NativeEventEmitter. On builds where either piece is missing
 * (Expo web, older RN, unit tests) this returns null and the web MediaSession
 * fallback below simply takes over — a missing native API is never an error.
 */
interface RemoteControlEmitter {
  addListener(event: string, callback: (...args: unknown[]) => void): { remove(): void };
}

function avRemoteEmitter(): RemoteControlEmitter | null {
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
const NATIVE_REMOTE_EVENTS: ReadonlyArray<readonly [string, (engine: PlayerEngine) => void]> = [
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

// Stable references for FlatList: recreated keyExtractor functions would make
// React re-read keys on every one of the engine's 1 Hz state updates.
const trackKey = (item: Track): string => item.id;
const playlistKey = (item: Playlist): string => item.id;
const queueKey = (item: { id: string }): string => item.id;
const queuedActionKey = (item: QueuedAction): string => item.id;
const conflictKey = (item: ReplayConflict): string => item.id;

type LocalPin = { id: string; title: string; uri: string };

interface Me {
  id: string;
  displayName: string;
  email?: string;
}

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  // Survives a 401 so signing back into the same account can resume its queue;
  // an explicit logout or a different account clears personal offline state.
  const accountRef = useRef<string | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loadingTracks, setLoadingTracks] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [showAuth, setShowAuth] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [pins, setPins] = useState<LocalPin[]>([]);
  const pinsRef = useRef<LocalPin[]>([]);
  const pinGenerationRef = useRef(0);
  useEffect(() => { pinsRef.current = pins; }, [pins]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [showRooms, setShowRooms] = useState(false);
  const [roomCode, setRoomCode] = useState('');
  const [covers, setCovers] = useState<Record<string, CoverEntry>>({});
  // Offline-action UI state: locally liked track ids and the playlist picker.
  const [likedIds, setLikedIds] = useState<string[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [playlistTarget, setPlaylistTarget] = useState<Track | null>(null);
  // Explicit offline mode, the live persistable action queue and its conflicts.
  const [offlineMode, setOfflineMode] = useState(false);
  const offlineModeRef = useRef(false);
  // Replay must not fire before the persisted switch has been read back.
  const restoringOfflineRef = useRef(true);
  const [pending, setPending] = useState<QueuedAction[]>([]);
  const [conflicts, setConflicts] = useState<ReplayConflict[]>([]);
  const [showOffline, setShowOffline] = useState(false);

  // One engine per app instance. `repeat: 'all'` keeps the queue looping, which
  // is what the old modulo-based next/prev did by hand.
  const [engine] = useState(() => new PlayerEngine({ repeat: 'all' }));
  const [player, setPlayer] = useState<PlayerState>(() => engine.getState());

  const soundRef = useRef<Audio.Sound | null>(null);
  const playerRef = useRef(player);
  const tracksRef = useRef<Track[]>([]);
  const profileRef = useRef<string | null>(null);
  const lastEngineSecond = useRef(-1);

  useEffect(() => engine.subscribe(setPlayer), [engine]);
  useEffect(() => { playerRef.current = player; }, [player]);
  useEffect(() => { tracksRef.current = tracks; }, [tracks]);
  useEffect(() => { profileRef.current = profileId; }, [profileId]);

  const authHeaders = useCallback(
    (): Record<string, string> => (token ? { authorization: `Bearer ${token}` } : {}),
    [token],
  );

  // Family profiles ride along on the play/sync calls. Reuse authHeaders() so
  // the token header can never be dropped when a profile is selected. The API's
  // plays route reads `profileId` from the body; the x-profile-id header keeps
  // the choice explicit for every other call in the same helper.
  const profileHeaders = useCallback((): Record<string, string> => {
    const headers = authHeaders();
    if (profileId) headers['x-profile-id'] = profileId;
    return headers;
  }, [authHeaders, profileId]);

  const chooseProfile = useCallback((id: string) => {
    setProfileId(id);
    void SecureStore.setItemAsync(PROFILE_KEY, id).catch(() => undefined);
  }, []);

  /** Re-read the persisted queue so the badge and panel stay truthful. */
  const refreshQueue = useCallback(async () => {
    setPending(await readQueue());
  }, []);

  /** Re-read persisted drops so a conflict is never silently forgotten. */
  const refreshConflicts = useCallback(async () => {
    setConflicts(await readConflicts());
  }, []);

  /** Dismiss one conflict (explicit user action, persisted). */
  const dismissOneConflict = useCallback(async (id: string) => {
    await dismissConflict(id);
    await refreshConflicts();
  }, [refreshConflicts]);

  const dismissAll = useCallback(async () => {
    await clearConflicts();
    await refreshConflicts();
  }, [refreshConflicts]);

  /** Permanent 401: forget the dead credential but keep user-owned actions for
   * a later sign-in to the same account; never replay them as someone else. */
  const requestReauth = useCallback(() => {
    setToken(null);
    setMe(null);
    setLikedIds([]);
    setPlaylists([]);
    setProfiles([]);
    setProfileId(null);
    setShowAuth(true);
    setMsg(MOBILE_STRINGS.reauthRequired);
    void SecureStore.deleteItemAsync(STORAGE_KEYS.token).catch(() => undefined);
  }, []);

  /**
   * Send a state-changing action now, or persist it for later. Explicit offline
   * mode forces the queue even when navigator.onLine says we are connected;
   * so does a real outage (navigator.onLine or a throwing fetch). Server-side
   * 429/5xx are queued too; other 4xx are permanent and never queued.
   * `announce` shows a short Farsi status.
   */
  const queueOrSend = useCallback(async (
    spec: NewQueuedAction & { announce?: boolean },
  ): Promise<'sent' | 'queued' | 'failed' | 'reauth'> => {
    const ownerId = me?.id ?? null;
    const queueIt = async (): Promise<'queued' | 'failed'> => {
      // A request that started under account A must not finish its offline
      // enqueue after the listener has switched to account B.
      if (accountRef.current !== ownerId) {
        setMsg(MOBILE_STRINGS.actionFailed);
        return 'failed';
      }
      const result = await enqueueOfflineAction({ ...spec, userId: ownerId });
      if (result === 'error') {
        setMsg(MOBILE_STRINGS.actionFailed);
        await refreshQueue();
        return 'failed';
      }
      if (result !== 'duplicate' && spec.announce) setMsg(MOBILE_STRINGS.savedOffline);
      await refreshQueue();
      return 'queued';
    };
    // offlineModeRef is the synchronous source of truth for the toggle: a
    // freshly flipped switch must queue the very next tap, before a re-render.
    if (offlineModeRef.current || isDeviceOffline()) return queueIt();
    try {
      const res = await fetch(apiUrl(spec.path), {
        method: spec.method,
        headers: spec.headers,
        ...(spec.body !== undefined ? { body: spec.body } : {}),
      });
      if (res.ok) return 'sent';
      if (res.status === 401) {
        requestReauth();
        return 'reauth';
      }
      if (res.status === 429 || res.status >= 500) return queueIt();
      return 'failed';
    } catch {
      return queueIt();
    }
  }, [me?.id, refreshQueue, requestReauth]);

  /** Replay pending actions in order once the device is back online. */
  const replayOffline = useCallback(async () => {
    // Manual offline mode means "do not talk to the server yet", even if the
    // network looks fine. Replay resumes only after the switch is turned off.
    if (!isConfigured || restoringOfflineRef.current || offlineModeRef.current || isDeviceOffline()) return;
    try {
      const summary = await replayOfflineActions({ currentUserId: me?.id ?? null });
      await Promise.all([refreshQueue(), refreshConflicts()]);
      if (summary.authRequired) requestReauth();
      else if (summary.sent > 0) setMsg(MOBILE_STRINGS.replayDone);
      else if (summary.dropped > 0) setMsg(MOBILE_STRINGS.replayPartial);
    } catch {
      setMsg(MOBILE_STRINGS.actionFailed);
    }
  }, [me?.id, refreshQueue, refreshConflicts, requestReauth]);

  /**
   * Resolve one conflict. The pure decision lives in offline-actions.ts; this
   * wrapper only persists it and refreshes both panels so the badge is honest.
   */
  const resolveConflictChoice = useCallback(async (
    id: string,
    choice: ConflictResolutionChoice,
  ) => {
    const decision = await applyConflictResolution(id, choice);
    if (!decision) return; // stale row — the conflict was already resolved.
    await Promise.all([refreshQueue(), refreshConflicts()]);
    setMsg(choice === 'retry-now'
      ? MOBILE_STRINGS.conflictRetryDone
      : choice === 'server-wins'
        ? MOBILE_STRINGS.conflictServerDone
        : MOBILE_STRINGS.conflictLocalDone);
    // "Retry now" re-enqueues AND takes an immediate replay pass.
    if (choice === 'retry-now') void replayOffline();
  }, [refreshQueue, refreshConflicts, replayOffline]);

  const retryConflict = useCallback(
    (id: string) => { void resolveConflictChoice(id, 'retry-now'); },
    [resolveConflictChoice],
  );
  const conflictServerWins = useCallback(
    (id: string) => { void resolveConflictChoice(id, 'server-wins'); },
    [resolveConflictChoice],
  );
  const conflictLocalWins = useCallback(
    (id: string) => { void resolveConflictChoice(id, 'local-wins'); },
    [resolveConflictChoice],
  );

  /** Manual replay for actions kept by "local wins" (auto replay skips them). */
  const replayDeferred = useCallback(async () => {
    const released = await releaseDeferredActions();
    if (released === 0) return;
    await refreshQueue();
    setMsg(MOBILE_STRINGS.deferredReleased);
    void replayOffline();
  }, [refreshQueue, replayOffline]);

  /** Toggle explicit offline mode, persisting the choice in the keychain. */
  const toggleOfflineMode = useCallback(() => {
    const next = !offlineModeRef.current;
    offlineModeRef.current = next;
    setOfflineMode(next);
    void SecureStore.setItemAsync(OFFLINE_MODE_KEY, next ? '1' : '0').catch(() => undefined);
    // Turning it off reconnects immediately: replay everything that piled up.
    if (!next) void replayOffline();
  }, [replayOffline]);

  // Connectivity can come back while the app is backgrounded, so replay on
  // resume as well as on the browser-style 'online' event and on startup.
  useEffect(() => {
    if (!isConfigured) return;
    const onAppState = (state: AppStateStatus) => {
      if (state === 'active') void replayOffline();
    };
    const subscription = AppState.addEventListener('change', onAppState);
    const onlineHandler = () => { void replayOffline(); };
    const net = globalThis as typeof globalThis & {
      addEventListener?: (type: string, listener: () => void) => void;
      removeEventListener?: (type: string, listener: () => void) => void;
    };
    net.addEventListener?.('online', onlineHandler);
    void replayOffline();
    return () => {
      subscription.remove();
      net.removeEventListener?.('online', onlineHandler);
    };
  }, [replayOffline]);

  const loadRooms = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/v1/rooms'), { headers: authHeaders() });
      if (!res.ok) return;
      const data = (await res.json().catch(() => ({}))) as { rooms?: RoomSummary[] };
      setRooms(Array.isArray(data.rooms) ? data.rooms : []);
    } catch { /* offline — the list is a nicety, playback still works */ }
  }, [authHeaders]);

  const joinRoom = useCallback(async () => {
    const code = roomCode.trim().toUpperCase();
    if (!code) return;
    try {
      const res = await fetch(apiUrl('/api/v1/rooms/join'), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      if (!res.ok) { setMsg(MOBILE_STRINGS.roomJoinFailed); return; }
      setMsg(MOBILE_STRINGS.roomJoined);
      setRoomCode('');
      void loadRooms();
    } catch {
      setMsg(MOBILE_STRINGS.roomJoinFailed);
    }
  }, [authHeaders, loadRooms, roomCode]);

  const queueAction = useCallback((track: Track, mode: 'queue' | 'next') => {
    // Both methods are no-ops for a track already in the queue — the engine is
    // the single source of truth for order, so never splice its queue by hand.
    const added = mode === 'queue' ? engine.enqueue(track) : engine.insertNext(track);
    setMsg(added
      ? (mode === 'queue' ? MOBILE_STRINGS.queued : MOBILE_STRINGS.playingNext)
      : MOBILE_STRINGS.alreadyQueued);
  }, [engine]);

  const likeTrack = useCallback((track: Track) => {
    if (!token || !me?.id) {
      setShowAuth(true);
      setMsg(tr('likeNeedsLogin'));
      return;
    }
    const liked = likedIds.includes(track.id);
    void queueOrSend({
      key: `${liked ? 'unlike' : 'like'}:${track.id}`,
      method: liked ? 'DELETE' : 'POST',
      path: `/api/v1/tracks/${encodeURIComponent(track.id)}/like`,
      headers: authHeaders(),
      announce: true,
    }).then((result) => {
      if (result === 'failed') { setMsg(MOBILE_STRINGS.actionFailed); return; }
      if (result === 'reauth') return;
      setLikedIds((prev) => (
        liked
          ? prev.filter((id) => id !== track.id)
          : prev.includes(track.id) ? prev : [...prev, track.id]
      ));
    });
  }, [authHeaders, likedIds, me?.id, queueOrSend, token]);

  /** Add a track to a playlist; both ids are encoded and the body carries trackId. */
  const addToPlaylist = useCallback((track: Track, playlist: Playlist) => {
    if (!token || !me?.id) {
      setShowAuth(true);
      setMsg(tr('likeNeedsLogin'));
      return;
    }
    setPlaylistTarget(null);
    void queueOrSend({
      key: `playlist:${playlist.id}:${track.id}`,
      method: 'POST',
      path: `/api/v1/playlists/${encodeURIComponent(playlist.id)}/items`,
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackId: track.id }),
      announce: true,
    }).then((result) => {
      if (result === 'failed') setMsg(MOBILE_STRINGS.actionFailed);
    });
  }, [authHeaders, me?.id, queueOrSend, token]);

  // Restore the chosen profile, the cover index and the offline-mode switch
  // before the first online run, then hydrate the queue/conflict panels.
  useEffect(() => {
    void (async () => {
      const [saved, index, savedOffline] = await Promise.all([
        SecureStore.getItemAsync(PROFILE_KEY).catch(() => null),
        readCache<Record<string, CoverEntry>>('covers'),
        SecureStore.getItemAsync(OFFLINE_MODE_KEY).catch(() => null),
      ]);
      if (index) setCovers(index);
      setProfileId(saved ?? null);
      if (savedOffline === '1') {
        offlineModeRef.current = true;
        setOfflineMode(true);
      }
      restoringOfflineRef.current = false;
      await Promise.all([refreshQueue(), refreshConflicts()]);
      // The startup replay effect bailed while restoring; kick it now. It is a
      // no-op when offline mode is on or the device is actually offline.
      void replayOffline();
    })();
  }, [refreshQueue, refreshConflicts, replayOffline]);

  // GET /api/v1/profiles is authenticated + personal-scope; guests get nothing.
  useEffect(() => {
    let cancelled = false;
    if (!token || !isConfigured) return () => { cancelled = true; };
    void (async () => {
      try {
        const res = await fetch(apiUrl('/api/v1/profiles'), { headers: authHeaders() });
        if (cancelled) return;
        if (res.status === 401) { requestReauth(); return; }
        if (!res.ok) return;
        const data = (await res.json().catch(() => ({}))) as { profiles?: Profile[] };
        if (cancelled) return;
        const list = Array.isArray(data.profiles) ? data.profiles : [];
        setProfiles(list);
        setProfileId((current) => {
          if (current && list.some((p) => p.id === current)) return current;
          return list.find((p) => p.isDefault)?.id ?? list[0]?.id ?? null;
        });
      } catch { /* profile picker is optional; playback stays anonymous-capable */ }
    })();
    return () => { cancelled = true; };
  }, [token, authHeaders, requestReauth]);

  // Pins live in the app documents directory with a small JSON manifest. No
  // AsyncStorage dependency: FileSystem ships with Expo and survives restarts.
  useEffect(() => {
    const generation = pinGenerationRef.current;
    void (async () => {
      try {
        const raw = await FileSystem.readAsStringAsync(PINS_FILE);
        const parsed = JSON.parse(raw) as LocalPin[];
        if (Array.isArray(parsed) && pinGenerationRef.current === generation) setPins(parsed);
      } catch { /* no manifest yet */ }
    })();
  }, []);

  const savePins = useCallback(async (next: LocalPin[]) => {
    setPins(next);
    try { await FileSystem.writeAsStringAsync(PINS_FILE, JSON.stringify(next)); } catch { /* cache full */ }
  }, []);

  /** Pins may have been downloaded with a user's bearer token. Remove the
   * manifest, in-memory selection, and audio files on account isolation. */
  const clearPins = useCallback(async () => {
    pinGenerationRef.current += 1;
    const old = pinsRef.current;
    pinsRef.current = [];
    setPins([]);
    await FileSystem.writeAsStringAsync(PINS_FILE, '[]').catch(() => undefined);
    await Promise.all(old.map((pin) => (
      FileSystem.deleteAsync(pin.uri, { idempotent: true }).catch(() => undefined)
    )));
  }, []);

  const pinFor = useCallback((id: string) => pins.find((p) => p.id === id), [pins]);

  const togglePin = useCallback(async (track: Track) => {
    const existing = pinFor(track.id);
    if (existing) {
      await FileSystem.deleteAsync(existing.uri, { idempotent: true }).catch(() => {});
      await savePins(pins.filter((p) => p.id !== track.id));
      setMsg(tr('remove') + ': ' + track.title);
      return;
    }
    const uri = `${PIN_DIR}jm-pin-${track.id}.mp3`;
    try {
      const result = await FileSystem.downloadAsync(absoluteUrl(track.streamUrl), uri, { headers: authHeaders() });
      if (result.status < 200 || result.status >= 300) throw new Error(String(result.status));
      await savePins([...pins, { id: track.id, title: track.title, uri: result.uri }]);
      setMsg(tr('pinnedOffline'));
    } catch {
      // Do not leave a half-downloaded file behind on a failed pin.
      await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
      setMsg(MOBILE_STRINGS.pinFailed);
    }
  }, [authHeaders, pinFor, pins, savePins]);

  useEffect(() => {
    // staysActiveInBackground + playsInSilentModeIOS keep the stream alive while
    // locked / backgrounded; DoNotMix keeps headset + lock-screen buttons routed
    // to this player instead of letting another app duck us.
    Audio.setAudioModeAsync(BACKGROUND_AUDIO_MODE).catch(() => {});
    return () => { soundRef.current?.unloadAsync().catch(() => {}); };
  }, []);

  // Restore the session from the keychain and validate it against the API: a
  // stale token used to show a logged-in shell whose every call returned 401.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const saved = await SecureStore.getItemAsync(STORAGE_KEYS.token).catch(() => null);
        if (!saved || !isConfigured) return;
        const res = await fetch(apiUrl('/api/v1/auth/me'), { headers: { authorization: `Bearer ${saved}` } });
        if (cancelled) return;
        if (res.status === 401) {
          requestReauth();
          return;
        }
        if (!res.ok) return;
        const data = (await res.json().catch(() => ({}))) as { user?: Me };
        if (cancelled) return;
        setToken(saved);
        setMe(data.user ?? null);
        accountRef.current = data.user?.id ?? null;
      } catch {
        /* keychain unavailable — stay logged out */
      } finally {
        if (!cancelled) setRestoring(false);
      }
    })();
    return () => { cancelled = true; };
  }, [requestReauth]);

  /** Hydrate account likes only after a validated login, then overlay that same
   * user's pending intents for a truthful offline/restart heart state. */
  useEffect(() => {
    let cancelled = false;
    const userId = me?.id ?? null;
    if (!token || !userId || !isConfigured) {
      setLikedIds([]);
      return () => { cancelled = true; };
    }
    void (async () => {
      let serverIds: string[] = [];
      try {
        const res = await fetch(apiUrl('/api/v1/likes'), { headers: authHeaders() });
        if (res.status === 401) {
          if (!cancelled) requestReauth();
          return;
        }
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as { tracks?: Track[] };
          if (Array.isArray(data.tracks)) serverIds = data.tracks.map((track) => track.id);
        }
      } catch { /* offline: pending intents still provide local heart state */ }
      const queue = await readQueue();
      if (cancelled) return;
      const next = new Set(serverIds);
      for (const action of queue) {
        if (action.userId !== userId) continue;
        const like = action.key.startsWith('like:');
        const unlike = action.key.startsWith('unlike:');
        if (!like && !unlike) continue;
        const trackId = action.key.slice(like ? 'like:'.length : 'unlike:'.length);
        if (!trackId) continue;
        if (like) next.add(trackId);
        else next.delete(trackId);
      }
      setLikedIds([...next]);
    })();
    return () => { cancelled = true; };
  }, [token, me?.id, authHeaders, requestReauth]);

  /** Cache cover art next to the catalog JSON so rows keep their art offline. */
  const cacheCovers = useCallback(async (list: Track[]) => {
    const index = await readCache<Record<string, CoverEntry>>('covers') ?? {};
    let changed = false;
    const targets = list.filter((track) => track.coverUrl && !freshCover(index[track.id], track.coverUrl)).slice(0, 40);
    await Promise.all(targets.map(async (track) => {
      const file = `${CACHE_DIR}cover-${encodeURIComponent(track.id)}.jpg`;
      try {
        const result = await FileSystem.downloadAsync(absoluteUrl(track.coverUrl), file, { headers: authHeaders() });
        if (result.status < 200 || result.status >= 300) throw new Error(String(result.status));
        index[track.id] = { uri: result.uri, url: track.coverUrl, cachedAt: Date.now() };
        changed = true;
      } catch { /* a missing cover never blocks the catalog */ }
    }));
    if (changed) {
      setCovers(index);
      void writeCache('covers', index);
    }
  }, [authHeaders]);

  const loadTracks = useCallback(async () => {
    if (!isConfigured) return;
    setLoadingTracks(true);
    let hadCache = false;
    // Hydrate first: a cold start (or a dead server) still shows and searches
    // everything the listener has seen before.
    try {
      const cached = await readCache<Track[]>('tracks');
      if (Array.isArray(cached) && cached.length > 0) {
        hadCache = true;
        setTracks(cached);
        engine.setQueue(cached, 0);
      }
    } catch { /* unreadable cache is just a miss */ }
    try {
      const res = await fetch(apiUrl('/api/v1/tracks'));
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      const list: Track[] = Array.isArray(data.tracks) ? data.tracks : [];
      setTracks(list);
      // The engine owns the queue: hand it the catalogue in display order.
      engine.setQueue(list, 0);
      void writeCache('tracks', list);
      void cacheCovers(list);
    } catch {
      if (!hadCache) setMsg(MOBILE_STRINGS.catalogFailed);
    } finally {
      setLoadingTracks(false);
    }
  }, [engine, cacheCovers]);

  // Anonymous listening is allowed (the web player allows it too): a missing
  // token only disables personal features, it does not hide the catalogue.
  useEffect(() => {
    void loadTracks();
  }, [loadTracks]);

  // Warm the other two catalog endpoints into the same document cache. They are
  // fetched once per TTL; a failed/401 response leaves any older cache intact.
  useEffect(() => {
    if (!isConfigured) return;
    if (!token) setPlaylists([]);
    void (async () => {
      const feeds = [
        ['artists', '/api/v1/artists', 'artists'],
        ['playlists', '/api/v1/playlists', 'playlists'],
      ] as const;
      for (const [key, path, field] of feeds) {
        try {
          if (key === 'playlists' && (!token || !me?.id)) continue;
          const cacheKey = key === 'playlists' ? `playlists-${me?.id}` : key;
          const cached = await readCache<unknown[]>(cacheKey);
          if (key === 'playlists' && Array.isArray(cached)) setPlaylists(cached as Playlist[]);
          if (cached) continue;
          const res = await fetch(apiUrl(path), { headers: authHeaders() });
          if (key === 'playlists' && res.status === 401) {
            requestReauth();
            return;
          }
          if (!res.ok) continue;
          const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
          const rows = data[field];
          if (Array.isArray(rows)) {
            await writeCache(cacheKey, rows);
            if (key === 'playlists') setPlaylists(rows as Playlist[]);
          }
        } catch { /* offline: keep whatever is already cached */ }
      }
    })();
  }, [authHeaders, me?.id, requestReauth, token]);

  // One pass per catalogue change replaces an O(n) find / includes on every
  // row on every render (and the screen re-renders at 1 Hz while playing).
  const trackById = useMemo(
    () => new Map<string, Track>(tracks.map((track) => [track.id, track])),
    [tracks],
  );
  const trackIndexById = useMemo(
    () => new Map<string, number>(tracks.map((track, index) => [track.id, index])),
    [tracks],
  );
  const likedIdSet = useMemo(() => new Set(likedIds), [likedIds]);
  const pinnedIdSet = useMemo(() => new Set(pins.map((pin) => pin.id)), [pins]);

  const currentId = player.index >= 0 ? player.queue[player.index]?.id ?? null : null;
  const current = trackById.get(currentId ?? '') ?? null;
  const visibleTracks = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter((x) => `${x.title} ${x.artistName}`.toLowerCase().includes(q));
  }, [tracks, query]);

  // Cover URIs are derived once per (catalogue, cover-index) change, not inside
  // each row's render on every position tick.
  const coverUris = useMemo(() => {
    const uris: Record<string, string> = {};
    for (const track of visibleTracks) {
      uris[track.id] = freshCover(covers[track.id], track.coverUrl) ?? absoluteUrl(track.coverUrl);
    }
    return uris;
  }, [visibleTracks, covers]);

  const currentCoverUri = useMemo(
    () => (current ? freshCover(covers[current.id], current.coverUrl) ?? absoluteUrl(current.coverUrl) : null),
    [current, covers],
  );

  // Stable row callbacks so React.memo on TrackRow actually skips rows on the
  // 1 Hz position ticks — every button here still reaches the same PlayerEngine
  // / offline-queue methods as before.
  const playTrack = useCallback((track: Track) => {
    const index = trackIndexById.get(track.id);
    if (index !== undefined) engine.playAt(index);
  }, [engine, trackIndexById]);
  const queueTrack = useCallback((track: Track) => queueAction(track, 'queue'), [queueAction]);
  const playNextTrack = useCallback((track: Track) => queueAction(track, 'next'), [queueAction]);
  const openPlaylistPicker = useCallback((track: Track) => setPlaylistTarget(track), []);
  const togglePinFor = useCallback((track: Track) => { void togglePin(track); }, [togglePin]);

  const renderTrackRow = useCallback(({ item }: { item: Track }) => (
    <TrackRow
      track={item}
      coverUri={coverUris[item.id]}
      isCurrent={currentId === item.id}
      liked={likedIdSet.has(item.id)}
      pinned={pinnedIdSet.has(item.id)}
      onPlay={playTrack}
      onLike={likeTrack}
      onAddToPlaylist={openPlaylistPicker}
      onQueue={queueTrack}
      onPlayNext={playNextTrack}
      onTogglePin={togglePinFor}
    />
  ), [coverUris, currentId, likedIdSet, pinnedIdSet, playTrack, likeTrack, openPlaylistPicker, queueTrack, playNextTrack, togglePinFor]);

  // Load the source whenever the engine's current track changes. Playback intent
  // comes from the engine (see the playing effect below), so a paused listener
  // who advances the queue does not get audio started behind their back.
  useEffect(() => {
    if (!isConfigured || !currentId) {
      void soundRef.current?.unloadAsync().catch(() => {});
      soundRef.current = null;
      return;
    }
    const track = tracksRef.current.find((x) => x.id === currentId);
    if (!track) return;
    let cancelled = false;
    void (async () => {
      try {
        const previous = soundRef.current;
        soundRef.current = null;
        if (previous) await previous.unloadAsync().catch(() => {});
        if (cancelled) return;
        const local = pinsRef.current.find((p) => p.id === track.id)?.uri;
        const { sound } = await Audio.Sound.createAsync(
          { uri: local ?? absoluteUrl(track.streamUrl) },
          { shouldPlay: false, progressUpdateIntervalMillis: 500 },
        );
        if (cancelled) { await sound.unloadAsync().catch(() => {}); return; }
        soundRef.current = sound;
        lastEngineSecond.current = -1;
        setPositionMs(0);
        setDurationMs(Math.max(0, (track.duration ?? 0) * 1000));
        sound.setOnPlaybackStatusUpdate((st) => {
          if (!st.isLoaded) return;
          const ms = st.positionMillis ?? 0;
          setPositionMs(ms);
          if (st.durationMillis) setDurationMs(st.durationMillis);
          // Keep the engine's position honest at 1 Hz — emitting on every 500ms
          // tick would re-render the screen twice as often for no gain.
          const secs = Math.floor(ms / 1000);
          if (secs !== lastEngineSecond.current) {
            lastEngineSecond.current = secs;
            engine.setPosition(secs);
          }
          if (st.didJustFinish) {
            const wasId = engine.current()?.id ?? null;
            engine.next(true);
            // A one-track queue (or repeat: 'one') hands back the same id, so the
            // load effect — keyed on the id — would not run: restart the deck.
            if ((engine.current()?.id ?? null) === wasId) {
              void sound.setPositionAsync(0).then(() => sound.playAsync()).catch(() => undefined);
            }
          }
        });
        if (playerRef.current.playing) {
          await sound.playAsync();
          // A listen is recorded only after playback actually starts: a paused
          // deck (or a failed playAsync) must never bump the play count.
          // Profile id goes in the body (that is what the plays route reads) and
          // in the shared header helper, so the token is carried identically.
          // A ref keeps a profile switch from reloading the current sound. If
          // the device is offline (or the call fails), queueOrSend persists the
          // play for replay on reconnect instead of dropping the listen.
          void queueOrSend({
            key: playActionKey(track.id),
            method: 'POST',
            path: `/api/v1/tracks/${encodeURIComponent(track.id)}/plays`,
            headers: {
              ...authHeaders(),
              ...(profileRef.current ? { 'x-profile-id': profileRef.current } : {}),
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ profileId: profileRef.current }),
          });
        }
      } catch {
        engine.pause();
        setMsg(tr('streamPlayFailed'));
      }
    })();
    return () => { cancelled = true; };
  }, [currentId, engine, authHeaders, queueOrSend]);

  // Mirror the engine's play/pause intent onto the expo-av sound.
  useEffect(() => {
    const sound = soundRef.current;
    if (!sound) return;
    void (async () => {
      const st = await sound.getStatusAsync();
      if (!st.isLoaded) return;
      if (player.playing && !st.isPlaying) await sound.playAsync();
      else if (!player.playing && st.isPlaying) await sound.pauseAsync();
    })().catch(() => undefined);
  }, [player.playing]);

  // Native lock-screen / headset transport. expo-av's native module owns the
  // audio session and forwards media-button events; every handler delegates to
  // the SAME PlayerEngine method as its on-screen button, so remote controls can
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
  // Lock-screen / headset media buttons arrive as MediaSession actions there.
  // Each handler calls the very same PlayerEngine method as its on-screen
  // button, so remote and touch transport can never drift.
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

  // Publish what is playing (and its cover) so the notification / lock screen
  // shows the same title, artist and play state the in-app mini player shows.
  useEffect(() => {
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
    session.playbackState = mediaPlaybackState(player.playing, true);
  }, [current, currentCoverUri, player.playing]);

  // DeviceSync push: only meaningful state changes (never the 1 Hz position
  // ticks) are debounced to the server, with the active profile on the call.
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSyncKey = useRef('');
  useEffect(() => {
    if (!token || !isConfigured) return;
    const snapshot = engine.snapshot();
    const key = JSON.stringify([profileId, snapshot.trackId, snapshot.playing, snapshot.shuffle, snapshot.repeat, snapshot.queueIds]);
    if (key === lastSyncKey.current) return;
    lastSyncKey.current = key;
    if (syncTimer.current) clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(() => {
      void fetch(apiUrl('/api/v1/sync'), {
        method: 'PUT',
        headers: { ...profileHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...snapshot, profileId }),
      }).catch(() => undefined);
    }, 800);
    return () => { if (syncTimer.current) clearTimeout(syncTimer.current); };
  }, [player.queue, player.index, player.playing, player.shuffle, player.repeat, token, profileId, engine, profileHeaders]);

  async function seekBy(seconds: number) {
    const sound = soundRef.current;
    if (!sound) return;
    const st = await sound.getStatusAsync();
    if (!st.isLoaded) return;
    const next = Math.min(Math.max(0, (st.positionMillis ?? 0) + seconds * 1000), st.durationMillis ?? 0);
    await sound.setPositionAsync(next);
    lastEngineSecond.current = Math.floor(next / 1000);
    engine.setPosition(next / 1000);
    setPositionMs(next);
  }

  async function persistSession(nextToken: string, user: Me | null) {
    const nextUserId = user?.id ?? null;
    if (accountRef.current !== nextUserId) {
      await Promise.allSettled([clearOfflineActions(), clearPins()]);
      setPending([]);
      setConflicts([]);
      setLikedIds([]);
      setPlaylists([]);
    }
    accountRef.current = nextUserId;
    // Replay reads the keychain, so persist the credential before exposing the
    // authenticated state and starting account-scoped work.
    await SecureStore.setItemAsync(STORAGE_KEYS.token, nextToken);
    setToken(nextToken);
    setMe(user);
  }

  /**
   * Log out on both sides. Clearing the keychain alone left the 30-day server
   * session alive, so a token lifted off the device stayed valid long after the
   * listener believed they had signed out.
   */
  async function logout() {
    const sessionToken = token;
    if (sessionToken && isConfigured) {
      await fetch(apiUrl('/api/v1/auth/logout'), {
        method: 'POST',
        headers: { authorization: `Bearer ${sessionToken}` },
      }).catch(() => undefined);
    }
    await soundRef.current?.unloadAsync().catch(() => undefined);
    soundRef.current = null;
    engine.setQueue([], 0);
    engine.pause();
    setTracks([]);
    setPositionMs(0);
    setDurationMs(0);
    setToken(null);
    setMe(null);
    accountRef.current = null;
    setLikedIds([]);
    setPlaylists([]);
    setPlaylistTarget(null);
    setProfiles([]);
    setProfileId(null);
    setRooms([]);
    setPending([]);
    setConflicts([]);
    setMsg('');
    await Promise.allSettled([clearOfflineActions(), clearPins()]);
    await SecureStore.deleteItemAsync(STORAGE_KEYS.token).catch(() => undefined);
    await SecureStore.deleteItemAsync(PROFILE_KEY).catch(() => undefined);
  }

  async function submit(path: 'login' | 'register', email: string, password: string, displayName: string) {
    setBusy(true); setMsg('');
    try {
      const res = await fetch(apiUrl(`/api/v1/auth/${path}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(path === 'register' ? { email, password, displayName } : { email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg(data.error ?? tr('error')); return; }
      await persistSession(data.token, data.user ?? null);
      setShowAuth(false);
    } catch {
      setMsg(MOBILE_STRINGS.networkFailed);
    } finally {
      setBusy(false);
    }
  }

  if (!isConfigured) {
    return (
      <View style={s.center}>
        <StatusBar style="light" />
        <Text style={s.title}>{MOBILE_STRINGS.notConfigured}</Text>
        <Text style={s.artist}>{MOBILE_STRINGS.notConfiguredHint}</Text>
      </View>
    );
  }

  if (restoring) {
    return (
      <View style={s.center}>
        <StatusBar style="light" />
        <ActivityIndicator color="#1db9a3" />
      </View>
    );
  }

  const progress = durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0;
  // Actions kept by "local wins" are held out of automatic replay — surface a
  // manual "replay deferred" control only while at least one is waiting.
  const deferredCount = pending.filter(actionIsDeferred).length;

  return (
    <View style={s.root}>
      <StatusBar style="light" />
      <View style={s.header}>
        <Text style={s.logo}>{tr('appName')}</Text>
        <View style={s.offlineControls}>
          {/* The badge is the entry point to the whole offline-first state. */}
          <Pressable
            accessibilityLabel={MOBILE_STRINGS.offlineBadge}
            onPress={() => {
              setShowOffline((v) => !v);
              void refreshQueue();
              void refreshConflicts();
            }}
            style={[s.offlineBadge, offlineMode && s.offlineBadgeOn]}
          >
            <Text style={[s.offlineBadgeText, offlineMode && s.offlineBadgeTextOn]}>
              {offlineMode ? MOBILE_STRINGS.offlineModeOn : MOBILE_STRINGS.onlineMode}
              {' · '}{faNum(pending.length)}
            </Text>
          </Pressable>
          <Pressable
            accessibilityLabel={offlineMode ? MOBILE_STRINGS.offlineTurnOff : MOBILE_STRINGS.offlineTurnOn}
            onPress={() => void toggleOfflineMode()}
          >
            <Text style={s.linkSmall}>
              {offlineMode ? MOBILE_STRINGS.offlineTurnOff : MOBILE_STRINGS.offlineTurnOn}
            </Text>
          </Pressable>
        </View>
        {token ? (
          <Pressable onPress={() => void logout()}>
            <Text style={s.logout}>{me?.displayName ?? tr('guest')} · {tr('logout')}</Text>
          </Pressable>
        ) : (
          <Pressable onPress={() => setShowAuth(true)}><Text style={s.logout}>{tr('login')} / {tr('register')}</Text></Pressable>
        )}
      </View>
      {showOffline && (
        <View style={s.offlinePanel}>
          <Text style={s.panelTitle}>
            {MOBILE_STRINGS.pendingTitle} ({faNum(pending.length)})
          </Text>
          {pending.length === 0 ? (
            <Text style={s.artist}>{MOBILE_STRINGS.pendingEmpty}</Text>
          ) : (
            <View style={{ maxHeight: 140 }}>
              <FlatList
                data={pending}
                keyExtractor={queuedActionKey}
                renderItem={({ item }) => (
                  <View style={s.offlineRow}>
                    <Text style={s.offlineRowText}>
                      {pendingKindLabel(item)} · {actionSummary(item)} · {pendingStatusLabel(item)}
                    </Text>
                  </View>
                )}
              />
            </View>
          )}
          {deferredCount > 0 ? (
            <Pressable
              accessibilityLabel={MOBILE_STRINGS.replayDeferred}
              onPress={() => void replayDeferred()}
            >
              <Text style={s.linkSmall}>
                {MOBILE_STRINGS.replayDeferred} ({faNum(deferredCount)})
              </Text>
            </Pressable>
          ) : null}
          <Text style={[s.panelTitle, { marginTop: 10 }]}>
            {MOBILE_STRINGS.conflictsTitle} ({faNum(conflicts.length)})
          </Text>
          {conflicts.length === 0 ? (
            <Text style={s.artist}>{MOBILE_STRINGS.conflictsEmpty}</Text>
          ) : (
            <View style={{ maxHeight: 180 }}>
              <FlatList
                data={conflicts}
                keyExtractor={conflictKey}
                renderItem={({ item }) => (
                  <View style={s.conflictRow}>
                    <Text style={s.offlineConflictText}>
                      {actionSummary(item)} · {MOBILE_STRINGS.conflictError}: {item.error}
                    </Text>
                    <View style={s.conflictBtns}>
                      <Pressable
                        accessibilityLabel={MOBILE_STRINGS.retryNow}
                        onPress={() => retryConflict(item.id)}
                      >
                        <Text style={s.linkTiny}>{MOBILE_STRINGS.retryNow}</Text>
                      </Pressable>
                      <Pressable
                        accessibilityLabel={MOBILE_STRINGS.serverWins}
                        onPress={() => conflictServerWins(item.id)}
                      >
                        <Text style={s.linkTiny}>{MOBILE_STRINGS.serverWins}</Text>
                      </Pressable>
                      <Pressable
                        accessibilityLabel={MOBILE_STRINGS.localWins}
                        onPress={() => conflictLocalWins(item.id)}
                      >
                        <Text style={s.linkTiny}>{MOBILE_STRINGS.localWins}</Text>
                      </Pressable>
                      <Pressable
                        accessibilityLabel={MOBILE_STRINGS.dismissConflict}
                        onPress={() => void dismissOneConflict(item.id)}
                      >
                        <Text style={s.linkTiny}>{MOBILE_STRINGS.dismissConflict}</Text>
                      </Pressable>
                    </View>
                  </View>
                )}
              />
            </View>
          )}
          {conflicts.length > 0 ? (
            <Pressable onPress={() => void dismissAll()}>
              <Text style={s.link}>{MOBILE_STRINGS.dismissAllConflicts}</Text>
            </Pressable>
          ) : null}
        </View>
      )}
      {token && profiles.length > 0 && (
        <View style={{ marginBottom: 8 }}>
          <Text style={s.artist}>{MOBILE_STRINGS.activeProfile}</Text>
          <View style={s.profiles}>
            {profiles.map((p) => (
              <Pressable
                key={p.id}
                onPress={() => chooseProfile(p.id)}
                accessibilityLabel={p.name}
                style={[s.profileChip, p.id === profileId && s.profileChipOn]}
              >
                <Text style={[s.ghostText, p.id === profileId && s.shuffleTextOn]}>{p.name}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
      {token && (
        <View style={{ marginBottom: 8 }}>
          <Pressable onPress={() => { const next = !showRooms; setShowRooms(next); if (next) void loadRooms(); }}>
            <Text style={s.link}>{MOBILE_STRINGS.rooms} {showRooms ? '▴' : '▾'}</Text>
          </Pressable>
          {showRooms && (
            <View>
              <Text style={s.artist}>{MOBILE_STRINGS.roomHint}</Text>
              {rooms.slice(0, 10).map((room) => (
                <Text key={room.id} style={s.artist}>{room.title} · {room.host} · {room.members}</Text>
              ))}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <TextInput
                  accessibilityLabel={MOBILE_STRINGS.roomCode}
                  style={[s.input, { flex: 1, marginTop: 4 }]}
                  placeholder={MOBILE_STRINGS.roomCode}
                  placeholderTextColor="#6b7280"
                  autoCapitalize="characters"
                  value={roomCode}
                  onChangeText={setRoomCode}
                />
                <Pressable onPress={() => void joinRoom()} accessibilityLabel={MOBILE_STRINGS.joinRoom}>
                  <Text style={s.link}>{MOBILE_STRINGS.joinRoom}</Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>
      )}
      {showAuth && !token && (
        <View style={{ marginBottom: 10 }}>
          <AuthScreen compact busy={busy} msg={msg} onSubmit={submit} />
          <Pressable onPress={() => setShowAuth(false)}><Text style={s.link}>{tr('close')}</Text></Pressable>
        </View>
      )}
      <TextInput
        accessibilityLabel={tr('searchPlaceholder')}
        style={s.input}
        placeholder={tr('searchPlaceholder')}
        placeholderTextColor="#6b7280"
        value={query}
        onChangeText={setQuery}
      />
      <Pressable onPress={() => setShowQueue((v) => !v)} accessibilityLabel={tr('queueAction')} style={{ marginTop: 8 }}>
        <Text style={s.link}>{tr('queueAction')} ({player.queue.length}) {showQueue ? '▴' : '▾'}</Text>
      </Pressable>
      {showQueue && (
        <View style={{ maxHeight: 160 }}>
          <FlatList
            data={player.queue}
            keyExtractor={queueKey}
            renderItem={({ item, index }) => (
              <Pressable onPress={() => engine.playAt(index)} style={s.row}>
                <Text style={[s.title, index === player.index && { color: '#1db9a3' }]}>
                  {trackById.get(item.id)?.title ?? item.id}
                </Text>
              </Pressable>
            )}
          />
        </View>
      )}
      {msg ? <Text style={s.msg}>{msg}</Text> : null}
      {playlistTarget && (
        <View style={s.picker}>
          <Text style={s.artist}>{MOBILE_STRINGS.pickPlaylist}: {playlistTarget.title}</Text>
          {playlists.length === 0 ? <Text style={s.artist}>{MOBILE_STRINGS.noPlaylists}</Text> : null}
          <View style={{ maxHeight: 120 }}>
            <FlatList
              data={playlists}
              keyExtractor={playlistKey}
              renderItem={({ item: p }) => (
                <Pressable onPress={() => addToPlaylist(playlistTarget, p)} style={s.row}>
                  <Text style={s.title}>{p.name}</Text>
                </Pressable>
              )}
            />
          </View>
          <Pressable onPress={() => setPlaylistTarget(null)}><Text style={s.link}>{tr('close')}</Text></Pressable>
        </View>
      )}
      {loadingTracks && tracks.length === 0 ? <Text style={s.artist}>{tr('loading')}</Text> : null}
      <FlatList
        data={visibleTracks}
        keyExtractor={trackKey}
        contentContainerStyle={{ paddingBottom: 210 }}
        ListEmptyComponent={loadingTracks ? null : <Text style={s.artist}>{tr('noResults')}</Text>}
        renderItem={renderTrackRow}
      />
      {current && (
        <View style={s.now}>
          <Text style={s.nowTitle}>{current.title}</Text>
          <Text style={s.artist}>{current.artistName}</Text>
          <View style={s.progressTrack}>
            <View style={[s.progressFill, { width: `${Math.round(progress * 100)}%` }]} />
          </View>
          <Text style={s.time}>
            {formatDuration(Math.floor(positionMs / 1000), LOCALE)} / {formatDuration(Math.floor(durationMs / 1000), LOCALE)}
          </Text>
          <View style={s.controls}>
            <Pressable accessibilityLabel={tr('skipBack15')} onPress={() => void seekBy(-SKIP_SECONDS)} style={s.ghostBtn}>
              <Text style={s.ghostText}>−{faNum(SKIP_SECONDS)}</Text>
            </Pressable>
            <Pressable accessibilityLabel={tr('previous')} onPress={() => { engine.prev(); }} style={s.ghostBtn}>
              <Text style={s.ghostText}>{tr('previous')}</Text>
            </Pressable>
            <Pressable
              accessibilityLabel={player.playing ? tr('pause') : tr('play')}
              onPress={() => { if (player.playing) engine.pause(); else engine.play(); }}
              style={s.btn}
            >
              <Text style={s.btnText}>{player.playing ? tr('pause') : tr('play')}</Text>
            </Pressable>
            <Pressable accessibilityLabel={tr('next')} onPress={() => { engine.next(); }} style={s.ghostBtn}>
              <Text style={s.ghostText}>{tr('next')}</Text>
            </Pressable>
            <Pressable accessibilityLabel={tr('skipForward15')} onPress={() => void seekBy(SKIP_SECONDS)} style={s.ghostBtn}>
              <Text style={s.ghostText}>+{faNum(SKIP_SECONDS)}</Text>
            </Pressable>
          </View>
          <Pressable
            accessibilityLabel={tr('shuffle')}
            onPress={() => { engine.toggleShuffle(); }}
            style={[s.shuffleBtn, player.shuffle && s.shuffleOn]}
          >
            <Text style={[s.ghostText, player.shuffle && s.shuffleTextOn]}>
              {tr('shuffle')} · {player.shuffle ? tr('enabled') : tr('disabled')}
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

/**
 * A catalogue row. Memoised so the 1 Hz position/state updates that re-render
 * App skip every row whose track, cover, like/pin state and callbacks did not
 * change. All buttons still delegate to the same handlers as before.
 */
interface TrackRowProps {
  track: Track;
  coverUri: string;
  isCurrent: boolean;
  liked: boolean;
  pinned: boolean;
  onPlay: (track: Track) => void;
  onLike: (track: Track) => void;
  onAddToPlaylist: (track: Track) => void;
  onQueue: (track: Track) => void;
  onPlayNext: (track: Track) => void;
  onTogglePin: (track: Track) => void;
}

const TrackRow = memo(function TrackRow({
  track, coverUri, isCurrent, liked, pinned,
  onPlay, onLike, onAddToPlaylist, onQueue, onPlayNext, onTogglePin,
}: TrackRowProps) {
  const likeLabel = liked ? MOBILE_STRINGS.unlikeTrack : MOBILE_STRINGS.likeTrack;
  return (
    <View style={s.row}>
      <Image source={{ uri: coverUri }} style={s.cover} />
      <View style={s.trackMain}>
        <Pressable onPress={() => onPlay(track)}>
          <Text style={[s.title, isCurrent && { color: '#1db9a3' }]}>{track.title}</Text>
          <Text style={s.artist}>{track.artistName}</Text>
        </Pressable>
        <View style={s.miniActions}>
          <Pressable accessibilityLabel={likeLabel} onPress={() => onLike(track)}>
            <Text style={s.miniText}>{liked ? '♥' : '♡'} {likeLabel}</Text>
          </Pressable>
          <Pressable accessibilityLabel={MOBILE_STRINGS.addToPlaylist} onPress={() => onAddToPlaylist(track)}>
            <Text style={s.miniText}>{MOBILE_STRINGS.addToPlaylist}</Text>
          </Pressable>
        </View>
      </View>
      <Pressable accessibilityLabel={MOBILE_STRINGS.addToQueue} onPress={() => onQueue(track)} style={s.actionBtn}>
        <Text style={s.actionText}>{MOBILE_STRINGS.addToQueue}</Text>
      </Pressable>
      <Pressable accessibilityLabel={MOBILE_STRINGS.playNext} onPress={() => onPlayNext(track)} style={s.actionBtn}>
        <Text style={s.actionText}>{MOBILE_STRINGS.playNext}</Text>
      </Pressable>
      <Pressable accessibilityLabel={tr('offlineAction')} onPress={() => onTogglePin(track)} style={s.actionBtn}>
        <Text style={s.link}>{pinned ? '✓' : '📌'}</Text>
      </Pressable>
    </View>
  );
});

function AuthScreen({ busy, msg, onSubmit, compact = false }: {
  busy: boolean;
  msg: string;
  compact?: boolean;
  onSubmit: (path: 'login' | 'register', email: string, password: string, displayName: string) => void;
}) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={compact ? [s.center, s.compact] : s.center}>
      <StatusBar style="light" />
      <Text style={s.logo}>{tr('appName')}</Text>
      <Text style={s.artist}>{mode === 'login' ? tr('login') : tr('register')}</Text>
      {mode === 'register' && (
        <TextInput
          accessibilityLabel={tr('displayName')}
          style={s.input}
          placeholder={tr('displayName')}
          placeholderTextColor="#6b7280"
          value={displayName}
          onChangeText={setDisplayName}
        />
      )}
      <TextInput
        accessibilityLabel={tr('email')}
        style={s.input}
        placeholder={tr('email')}
        placeholderTextColor="#6b7280"
        autoCapitalize="none"
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
      />
      <TextInput
        accessibilityLabel={tr('password')}
        style={s.input}
        placeholder={tr('password')}
        placeholderTextColor="#6b7280"
        secureTextEntry
        value={password}
        onChangeText={setPassword}
      />
      {msg ? <Text style={s.msg}>{msg}</Text> : null}
      <Pressable disabled={busy} style={s.btn} onPress={() => onSubmit(mode, email, password, displayName)}>
        <Text style={s.btnText}>{busy ? '…' : mode === 'login' ? tr('login') : tr('register')}</Text>
      </Pressable>
      <Pressable onPress={() => { setMode(mode === 'login' ? 'register' : 'login'); }}>
        <Text style={s.link}>{mode === 'login' ? tr('register') : tr('login')}</Text>
      </Pressable>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0b0d10', paddingTop: 48, paddingHorizontal: 16 },
  center: { flex: 1, backgroundColor: '#0b0d10', paddingTop: 80, paddingHorizontal: 24, justifyContent: 'flex-start' },
  compact: { flex: 0, paddingTop: 0, paddingHorizontal: 0 },
  header: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  offlineControls: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  offlineBadge: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, borderWidth: 1, borderColor: '#1db9a3' },
  offlineBadgeOn: { backgroundColor: '#1db9a3' },
  offlineBadgeText: { color: '#1db9a3', fontSize: 12, fontWeight: '700' },
  offlineBadgeTextOn: { color: '#04211d' },
  linkSmall: { color: '#1db9a3', fontSize: 11, textAlign: 'center' },
  offlinePanel: { marginBottom: 12, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: '#23282f', backgroundColor: '#14171c' },
  panelTitle: { color: '#f2f4f8', fontWeight: '700', fontSize: 13, textAlign: 'right' },
  offlineRow: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: '#23282f' },
  offlineRowText: { color: '#9aa3ad', fontSize: 11, flexShrink: 1, textAlign: 'right' },
  offlineConflictText: { color: '#e05565', fontSize: 11, flexShrink: 1, textAlign: 'right' },
  conflictRow: { paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: '#23282f' },
  conflictBtns: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginTop: 6 },
  linkTiny: { color: '#1db9a3', fontSize: 11, textAlign: 'center' },
  logo: { color: '#f2f4f8', fontSize: 26, fontWeight: '700', textAlign: 'right' },
  logout: { color: '#9aa3ad', fontSize: 13 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#23282f' },
  cover: { width: 44, height: 44, borderRadius: 8, marginRight: 10, backgroundColor: '#14171c' },
  trackMain: { flex: 1 },
  actionBtn: { paddingHorizontal: 6, paddingVertical: 6, minWidth: 46, alignItems: 'center' },
  actionText: { color: '#1db9a3', fontSize: 10, textAlign: 'center' },
  miniActions: { flexDirection: 'row-reverse', gap: 12, marginTop: 4 },
  miniText: { color: '#1db9a3', fontSize: 11 },
  picker: { marginBottom: 8, padding: 8, borderRadius: 10, borderWidth: 1, borderColor: '#23282f' },
  profiles: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  profileChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, borderWidth: 1, borderColor: '#23282f' },
  profileChipOn: { backgroundColor: '#1db9a3', borderColor: '#1db9a3' },
  title: { color: '#f2f4f8', fontSize: 15, fontWeight: '600', textAlign: 'right' },
  artist: { color: '#9aa3ad', fontSize: 12, textAlign: 'right', marginTop: 4 },
  input: { backgroundColor: '#14171c', borderColor: '#23282f', borderWidth: 1, borderRadius: 10, color: '#f2f4f8', paddingHorizontal: 14, paddingVertical: 12, textAlign: 'right', marginTop: 10 },
  msg: { color: '#e05565', textAlign: 'right', marginTop: 10 },
  link: { color: '#1db9a3', textAlign: 'center', marginTop: 14 },
  now: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: '#14171c', padding: 14, borderTopWidth: 1, borderTopColor: '#23282f' },
  nowTitle: { color: '#f2f4f8', fontWeight: '700', textAlign: 'right' },
  progressTrack: { height: 4, backgroundColor: '#23282f', borderRadius: 2, marginTop: 10, overflow: 'hidden' },
  progressFill: { height: 4, backgroundColor: '#1db9a3' },
  time: { color: '#9aa3ad', fontSize: 11, marginTop: 6, textAlign: 'left' },
  controls: { flexDirection: 'row', gap: 8, marginTop: 10, alignItems: 'center' },
  btn: { flex: 1, backgroundColor: '#1db9a3', borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  btnText: { color: '#04211d', fontWeight: '700' },
  ghostBtn: { paddingHorizontal: 12, borderRadius: 10, paddingVertical: 12, borderWidth: 1, borderColor: '#23282f', alignItems: 'center' },
  ghostText: { color: '#f2f4f8' },
  shuffleBtn: { marginTop: 8, borderRadius: 10, paddingVertical: 10, alignItems: 'center', borderWidth: 1, borderColor: '#23282f' },
  shuffleOn: { backgroundColor: '#1db9a3', borderColor: '#1db9a3' },
  shuffleTextOn: { color: '#04211d' },
});
