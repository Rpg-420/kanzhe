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
 * desktop players use, so the three surfaces cannot drift. This file owns the
 * screen composition and account/catalogue state; audio lives in usePlayback,
 * offline replay in useOfflineSync, and the pure lock-screen helpers in
 * src/media-session.ts.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, Linking, Text, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { useFonts } from 'expo-font';
import * as FileSystem from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { PlayerEngine, type PlayerState, type Track } from '@jamiomusic/core';
import { absoluteUrl, apiUrl, isConfigured, STORAGE_KEYS } from './src/config';
import { clearOfflineActions, readQueue } from './offline-actions';
import { NowPlayingBar } from './src/NowPlayingBar';
import { NowPlayingModal } from './src/NowPlayingModal';
import { SetupScreen } from './src/SetupScreen';
import { BottomTabs, type MobileTab } from './src/BottomTabs';
import { HomeScreen } from './src/screens/HomeScreen';
import { ExploreScreen } from './src/screens/ExploreScreen';
import { LibraryScreen } from './src/screens/LibraryScreen';
import { PodcastsScreen } from './src/screens/PodcastsScreen';
import { SocialProfileScreen } from './src/screens/SocialProfileScreen';
import { DetailSheetModal, type DetailTarget } from './src/screens/DetailSheets';
import { MobileAdminSheet } from './src/screens/MobileAdminSheet';
import { AppLangProvider, directionStyle, useAppLang } from './src/i18n';
import type { PartyQueueEntry } from './src/RoomPanel';
import { bootstrapRTL } from './src/rtl';
import { MOBILE_STRINGS, tr } from './src/strings';
import { s } from './src/styles';
import { AppThemeProvider, theme, useAppTheme } from './src/theme';
import { AppErrorBoundary } from './src/AppErrorBoundary';

/**
 * Every screen that still sets its own sizes should still *look* like the same app,
 * so Vazirmatn is applied to `Text` at the host-component level. Components that
 * pick a weight explicitly (see src/ui) override it per style.
 */
try {
  const TextWithDefaults = Text as unknown as { defaultProps?: Record<string, unknown> };
  TextWithDefaults.defaultProps = {
    ...(TextWithDefaults.defaultProps ?? {}),
    style: [{ fontFamily: 'Vazirmatn-Regular' }, TextWithDefaults.defaultProps?.style],
  };
} catch {
  // A host component that rejects defaultProps must not take the app down with
  // it — the screens set their own family through src/ui anyway.
}
import type { CacheEnvelope, CoverEntry, LocalPin, Playlist, Profile, RoomSummary } from './src/types';
import { useOfflineSync } from './src/useOfflineSync';
import { usePlayback } from './src/usePlayback';
import { authHeader } from './src/api';

// Keep the public pure helpers exported from App for any existing importer.
export {
  BACKGROUND_AUDIO_MODE, mediaMetadataFor, mediaPlaybackState,
} from './src/media-session';
export type { MediaSessionTrack, MediaPlaybackState } from './src/media-session';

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

type Me = {
  id: string;
  displayName: string;
  email?: string;
};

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

export default function App() {
  // Side effects (RTL direction, reload) are owned by the mount effect, not by
  // module import, so HMR and tests start from a deterministic state.
  useEffect(() => { bootstrapRTL(); }, []);

  /**
   * Vazirmatn (SIL OFL) — the whole interface is set in it, including the Latin
   * characters it carries, so a line that mixes "Remix 1405" with Persian keeps one
   * rhythm. Rendering before the faces load would flash the system font and shift
   * every layout, so the app waits for them.
   */
  // Metro resolves a font by walking the require graph, so these assets have to be
  // static `require` calls — the one place in the app where that is the correct
  // import style.
  /* eslint-disable @typescript-eslint/no-require-imports */
  const [fontsLoaded, fontError] = useFonts({
    'Vazirmatn-Regular': require('./assets/fonts/Vazirmatn-Regular.ttf'),
    'Vazirmatn-Medium': require('./assets/fonts/Vazirmatn-Medium.ttf'),
    'Vazirmatn-SemiBold': require('./assets/fonts/Vazirmatn-SemiBold.ttf'),
    'Vazirmatn-Bold': require('./assets/fonts/Vazirmatn-Bold.ttf'),
    'Vazirmatn-ExtraBold': require('./assets/fonts/Vazirmatn-ExtraBold.ttf'),
  });
  /* eslint-enable @typescript-eslint/no-require-imports */
  const [fontFallback, setFontFallback] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setFontFallback(true), 1200);
    return () => clearTimeout(timer);
  }, []);

  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  // Survives a 401 so signing back into the same account can resume its queue;
  // an explicit logout or a different account clears personal offline state.
  const accountRef = useRef<string | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [msg, setMsg] = useState('');
  // Toasts are transient: a playback hiccup should explain itself and get out of
  // the way, not sit above the player until the next one overwrites it.
  useEffect(() => {
    if (!msg) return;
    const timer = setTimeout(() => setMsg(''), 4200);
    return () => clearTimeout(timer);
  }, [msg]);
  const [busy, setBusy] = useState(false);
  /** Password verified but the account has 2FA on: step two is the code. */
  const [totpPending, setTotpPending] = useState<{ email: string; password: string } | null>(null);
  const [query, setQuery] = useState('');
  const [showNowPlayingModal, setShowNowPlayingModal] = useState(false);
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
  // Offline-action UI state: locally liked track ids and playlists.
  const [likedIds, setLikedIds] = useState<string[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  /**
   * Public rails the server builds (charts, genres, moods). The library tab used
   * to show only the user's own playlists, so a fresh install looked empty even
   * though the API served dozens of curated ones.
   */
  const [curated, setCurated] = useState<Array<{ id: string; title: string; coverUrl: string | null; trackCount: number }>>([]);

  // One engine per app instance. `repeat: 'all'` keeps the queue looping, which
  // is what the old modulo-based next/prev did by hand.
  const [engine] = useState(() => new PlayerEngine({ repeat: 'all' }));
  const [player, setPlayer] = useState<PlayerState>(() => engine.getState());
  const tracksRef = useRef<Track[]>([]);
  const profileRef = useRef<string | null>(null);

  // Position ticks are public engine state (used by DeviceSync), but they do
  // not change anything this screen renders. Bail out on position-only updates
  // so the whole tree is not re-rendered once a second while playing.
  useEffect(() => engine.subscribe((next) => {
    setPlayer((prev) => (
      prev.queue === next.queue
        && prev.index === next.index
        && prev.playing === next.playing
        && prev.shuffle === next.shuffle
        && prev.repeat === next.repeat
        ? prev
        : next
    ));
  }), [engine]);
  useEffect(() => { tracksRef.current = tracks; }, [tracks]);
  useEffect(() => { profileRef.current = profileId; }, [profileId]);

  const authHeaders = useCallback(
    (): Record<string, string> => authHeader(token),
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

  /** Permanent 401: forget the dead credential but keep user-owned actions for
   * a later sign-in to the same account; never replay them as someone else. */
  const requestReauth = useCallback(() => {
    setToken(null);
    setMe(null);
    setLikedIds([]);
    setPlaylists([]);
    setProfiles([]);
    setProfileId(null);
    setActiveTab('social');
    setMsg(MOBILE_STRINGS.reauthRequired);
    void SecureStore.deleteItemAsync(STORAGE_KEYS.token).catch(() => undefined);
  }, []);

  const {
    pending, conflicts, deferredCount, offlineMode,
    queueOrSend, dismissOneConflict, dismissAll, retryConflict,
    conflictServerWins, conflictLocalWins, replayDeferred, toggleOfflineMode,
    finishRestore, clearLocalState,
  } = useOfflineSync({
    userId: me?.id ?? null,
    accountRef,
    requestReauth,
    announce: setMsg,
  });

  const loadRooms = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/v1/rooms'), { headers: authHeaders() });
      if (!res.ok) return;
      const data = (await res.json().catch(() => ({}))) as { rooms?: RoomSummary[] };
      setRooms(Array.isArray(data.rooms) ? data.rooms : []);
    } catch { /* offline — the list is a nicety, playback still works */ }
  }, [authHeaders]);

  const [activeTab, setActiveTab] = useState<MobileTab>('home');
  const [showSetup, setShowSetup] = useState(false);
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(null);
  const [showAdminModal, setShowAdminModal] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [partyQueue, setPartyQueue] = useState<PartyQueueEntry[]>([]);

  useEffect(() => {
    if (!token || !isConfigured) { setIsAdmin(false); return; }
    let active = true;
    void fetch(apiUrl('/api/v1/me/permissions'), { headers: { ...authHeader(token) } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { role?: string; permissions?: Record<string, { read?: boolean; write?: boolean }> | string[] } | null) => {
        if (!active || !d) return;
        const role = (d.role ?? '').toLowerCase();
        const roleAdmin = role === 'admin' || role === 'superadmin' || role === 'operator';
        const permAdmin = Array.isArray(d.permissions)
          ? d.permissions.length > 0
          : Boolean(
            d.permissions
            && typeof d.permissions === 'object'
            && Object.values(d.permissions).some((p) => Boolean(p && (p.read || p.write))),
          );
        setIsAdmin(roleAdmin || permAdmin);
      })
      .catch(() => { });
    return () => { active = false; };
  }, [token]);

  const reloadTracks = useCallback(async () => {
    if (!isConfigured) return;
    try {
      const res = await fetch(apiUrl(`/api/v1/tracks?ts=${Date.now()}`), {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (res.ok) {
        const d = (await res.json()) as { tracks?: Track[] };
        if (Array.isArray(d.tracks)) {
          setTracks(d.tracks);
          void writeCache('tracks', d.tracks);
        }
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    let alive = true;
    void fetch(apiUrl('/api/v1/playlists/discover?limit=24'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { playlists?: Array<{ id: string; title: string; coverUrl?: string | null; _count?: { items?: number }; items?: unknown[] }> } | null) => {
        if (!alive || !d?.playlists) return;
        setCurated(
          d.playlists.map((p) => ({
            id: p.id,
            title: p.title,
            coverUrl: p.coverUrl ?? null,
            trackCount: p._count?.items ?? (Array.isArray(p.items) ? p.items.length : 0),
          })),
        );
      })
      .catch(() => { /* offline — the library still works */ });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void reloadTracks();
    });
    return () => sub.remove();
  }, [reloadTracks]);

  const createPlaylist = useCallback(async (title: string) => {
    if (!token) {
      setMsg('برای ساخت پلی‌لیست ابتدا وارد حساب شو');
      return;
    }
    try {
      const res = await fetch(apiUrl('/api/v1/playlists'), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      if (res.ok) {
        const d = (await res.json()) as { playlist?: { id: string; title?: string; name?: string } };
        if (d.playlist) {
          setPlaylists((prev) => [{ id: d.playlist!.id, name: d.playlist!.title ?? d.playlist!.name ?? title }, ...prev]);
        }
        setMsg(`پلی‌لیست «${title}» ساخته شد`);
      } else {
        setMsg('ساخت پلی‌لیست ناموفق بود');
      }
    } catch {
      setMsg('خطا در اتصال به سرور');
    }
  }, [authHeaders, token]);

  const createBlendPlaylist = useCallback(async () => {
    if (!token) {
      setMsg('برای ساخت پلی‌لیست مشترک ابتدا وارد حساب شو');
      return;
    }
    try {
      const res = await fetch(apiUrl('/api/v1/playlists/blend'), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'میکس مشترک من' }),
      });
      if (res.ok) {
        const d = (await res.json()) as { playlist?: Playlist };
        if (d.playlist) setPlaylists((prev) => [d.playlist!, ...prev]);
        setMsg('پلی‌لیست مشترک (Blend) ساخته شد');
      } else {
        setMsg('ساخت پلی‌لیست مشترک ناموفق بود');
      }
    } catch {
      setMsg('خطا در اتصال به سرور');
    }
  }, [authHeaders, token]);

  const loadPartyQueue = useCallback(async (roomId: string) => {
    if (!roomId) return;
    try {
      // There is no per-room queue route: /rooms/state is the one REST snapshot
      // (room + members + messages + the vote-ordered queue) the API exposes.
      const res = await fetch(apiUrl('/api/v1/rooms/state'), { headers: authHeaders() });
      if (res.ok) {
        const data = (await res.json()) as {
          room?: {
            queue?: Array<{ id: string; votes?: number; track?: { title?: string; artistName?: string } }>;
          };
        };
        setPartyQueue(
          (data.room?.queue ?? []).map((item) => ({
            id: item.id,
            trackTitle: item.track?.title ?? '',
            artistName: item.track?.artistName ?? '',
            votes: item.votes ?? 0,
          })),
        );
      }
    } catch { /* ignore */ }
  }, [authHeaders]);

  const votePartyItem = useCallback(async (itemId: string) => {
    if (!activeRoomId) return;
    try {
      // The vote endpoint keys off the queue item id, not the room id.
      const res = await fetch(apiUrl(`/api/v1/rooms/queue/${encodeURIComponent(itemId)}/vote`), {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.ok) void loadPartyQueue(activeRoomId);
    } catch { /* ignore */ }
  }, [activeRoomId, authHeaders, loadPartyQueue]);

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
      const joined = (await res.json()) as { room?: { id?: string } };
      if (joined.room?.id) {
        setActiveRoomId(joined.room.id);
        void loadPartyQueue(joined.room.id);
      }
      setMsg(MOBILE_STRINGS.roomJoined);
      setRoomCode('');
      void loadRooms();
    } catch {
      setMsg(MOBILE_STRINGS.roomJoinFailed);
    }
  }, [authHeaders, loadPartyQueue, loadRooms, roomCode]);

  const queueAction = useCallback((track: Track, mode: 'queue' | 'next') => {
    // Both methods are no-ops for a track already in the queue — the engine is
    // the single source of truth for order, so never splice its queue by hand.
    const added = mode === 'queue' ? engine.enqueue(track) : engine.insertNext(track);
    setMsg(added
      ? (mode === 'queue' ? MOBILE_STRINGS.queued : MOBILE_STRINGS.playingNext)
      : MOBILE_STRINGS.alreadyQueued);
  }, [engine]);

  // Restore the chosen profile and the cover index before the first online run;
  // the offline switch, queue and conflicts are restored by useOfflineSync.
  useEffect(() => {
    void (async () => {
      const [saved, index] = await Promise.all([
        SecureStore.getItemAsync(PROFILE_KEY).catch(() => null),
        readCache<Record<string, CoverEntry>>('covers'),
      ]);
      if (index) setCovers(index);
      setProfileId(saved ?? null);
      await finishRestore();
    })();
  }, [finishRestore]);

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
      await FileSystem.deleteAsync(existing.uri, { idempotent: true }).catch(() => { });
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
      await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => { });
      setMsg(MOBILE_STRINGS.pinFailed);
    }
  }, [authHeaders, pinFor, pins, savePins]);

  // Restore the session from the keychain and validate it against the API: a
  // stale token used to show a logged-in shell whose every call returned 401.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    void (async () => {
      try {
        const saved = await SecureStore.getItemAsync(STORAGE_KEYS.token).catch(() => null);
        if (!saved || !isConfigured) return;
        const res = await fetch(apiUrl('/api/v1/auth/me'), {
          headers: { ...authHeader(saved) },
          signal: controller.signal,
        });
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
        /* keychain unavailable or timeout — stay logged out / offline */
      } finally {
        clearTimeout(timer);
        if (!cancelled) setRestoring(false);
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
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
  const currentId = player.index >= 0 ? player.queue[player.index]?.id ?? null : null;
  // The queue entry is a full Track; `trackById` only holds the catalogue that
  // was loaded into the app. A podcast episode (`pod-<uuid>`) never appears in
  // that map, so resolving through the map alone left `current` null: audio
  // played while the player bar and the Now Playing sheet had nothing to render.
  // `PlayerEngine` is deliberately minimal — it knows id/streamUrl/duration and
  // nothing about covers or titles — but its queue is only ever filled from the
  // app's own Track list (and the synthetic podcast Track), so the queue entry is
  // a Track at runtime. Look the catalogue up first to get the fresh row, and fall
  // back to the queue entry for ids the catalogue does not hold (`pod-<uuid>`).
  const queued = player.index >= 0 ? player.queue[player.index] : undefined;
  const current: Track | null =
    trackById.get(currentId ?? '') ?? (queued as unknown as Track | undefined) ?? null;
  const visibleTracks = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter((x) => `${x.title} ${x.artistName}`.toLowerCase().includes(q));
  }, [tracks, query]);

  const currentCoverUri = useMemo(
    () => (current ? freshCover(covers[current.id], current.coverUrl) ?? absoluteUrl(current.coverUrl) : null),
    [current, covers],
  );

  // Audio lifecycle + MediaSession + the leaf-only position store.
  const { position, buffering, seekBy, seekTo, setRate, setVolume, resetPosition, unloadSound } = usePlayback({
    engine,
    currentId,
    current,
    currentCoverUri,
    playing: player.playing,
    tracksRef,
    pinsRef,
    profileRef,
    authHeaders,
    queueOrSend,
    announce: setMsg,
  });

  // Queue/next helpers used by ExploreScreen & LibraryScreen.
  const queueActionRef = useRef(queueAction);
  queueActionRef.current = queueAction;

  // Infinite Auto-DJ: when reaching the final track in queue, append related radio tracks.
  const autoDjFetchedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!isConfigured || !player.playing || !current?.id || player.queue.length === 0) return;
    if (player.index < player.queue.length - 1) return;
    // A podcast episode is not in the catalogue (`pod-<uuid>`), so the radio
    // endpoint can only answer 404 — and an episode queue is episodes, not a
    // station.
    if (current.id.startsWith('pod-')) return;
    if (autoDjFetchedRef.current.has(current.id)) return;
    autoDjFetchedRef.current.add(current.id);
    void fetch(apiUrl(`/api/v1/tracks/${encodeURIComponent(current.id)}/radio?limit=6`))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { tracks?: Track[] } | null) => {
        if (!d?.tracks?.length) return;
        for (const t of d.tracks) engine.enqueue(t);
      })
      .catch(() => undefined);
  }, [current?.id, engine, player.index, player.playing, player.queue.length]);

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

  async function persistSession(nextToken: string, user: Me | null) {
    const nextUserId = user?.id ?? null;
    if (accountRef.current !== nextUserId) {
      await Promise.allSettled([clearOfflineActions(), clearPins()]);
      clearLocalState();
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
        headers: { ...authHeader(sessionToken) },
      }).catch(() => undefined);
    }
    await unloadSound();
    engine.setQueue([], 0);
    engine.pause();
    setTracks([]);
    resetPosition();
    setToken(null);
    setMe(null);
    accountRef.current = null;
    setLikedIds([]);
    setPlaylists([]);
    setProfiles([]);
    setProfileId(null);
    setRooms([]);
    clearLocalState();
    setMsg('');
    await Promise.allSettled([clearOfflineActions(), clearPins()]);
    await SecureStore.deleteItemAsync(STORAGE_KEYS.token).catch(() => undefined);
    await SecureStore.deleteItemAsync(PROFILE_KEY).catch(() => undefined);
  }

  async function submit(
    path: 'login' | 'register',
    email: string,
    password: string,
    displayName: string,
    username?: string,
    totpCode?: string,
  ) {
    setBusy(true); setMsg('');
    try {
      const res = await fetch(apiUrl(`/api/v1/auth/${path}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(path === 'register'
          ? { email, password, displayName, ...(username?.trim() ? { username: username.trim() } : {}) }
          : { identifier: email, email, password, ...(totpCode ? { totpCode } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 2FA: the password was right, the code is the outstanding factor.
        if (res.status === 401 && (data as { totpRequired?: boolean }).totpRequired) {
          setTotpPending({ email, password });
        }
        setMsg(data.error ?? tr('error'));
        return;
      }
      setTotpPending(null);
      await persistSession(data.token, data.user ?? null);
      setActiveTab('home');
    } catch {
      setMsg(MOBILE_STRINGS.networkFailed);
    } finally {
      setBusy(false);
    }
  }

  const persistSessionRef = useRef(persistSession);
  persistSessionRef.current = persistSession;

  useEffect(() => {
    async function handleDeepLink(url: string | null) {
      if (!url) return;
      if (url.includes('jamiomusic://explore')) {
        setActiveTab('explore');
        return;
      }
      if (url.includes('jamiomusic://likes')) {
        setActiveTab('library');
        return;
      }
      if (url.includes('jamiomusic://mix')) {
        const list = tracksRef.current;
        if (list.length > 0) {
          engine.setQueue(list, 0);
          engine.play();
        }
        setActiveTab('home');
        return;
      }
      const trackMatch = url.match(/jamiomusic:\/\/track\/([^/?#]+)/);
      if (trackMatch?.[1]) {
        const found = tracksRef.current.find((x) => x.id === trackMatch[1] || x.slug === trackMatch[1]);
        if (found) {
          engine.setQueue(tracksRef.current, Math.max(0, tracksRef.current.indexOf(found)));
          engine.play();
          setShowNowPlayingModal(true);
        }
        return;
      }
      if (!url.includes('jamiomusic://auth')) return;
      const m = url.match(/[?&]token=([^&]+)/);
      const t = m?.[1] ? decodeURIComponent(m[1]) : '';
      if (!t || !isConfigured) return;
      try {
        const res = await fetch(apiUrl('/api/v1/auth/me'), { headers: { ...authHeader(t) } });
        if (res.ok) {
          const d = (await res.json()) as { user?: Me };
          await persistSessionRef.current(t, d.user ?? null);
          setActiveTab('home');
        }
      } catch { /* ignore */ }
    }
    void Linking.getInitialURL().then(handleDeepLink);
    const sub = Linking.addEventListener('url', (ev) => { void handleDeepLink(ev.url); });
    return () => sub.remove();
  }, [engine]);

  // A failed or slow font load must never leave the app blank: Vazirmatn is a
  // refinement, not a prerequisite. Render immediately and let the faces swap in.
  const fontsReady = Boolean(fontsLoaded) || Boolean(fontError) || fontFallback;
  if (!fontsReady) {
    return <View style={{ flex: 1, backgroundColor: theme.bg }} />;
  }

  if (!isConfigured || showSetup) {
    return <SetupScreen />;
  }

  if (restoring) {
    return (
      <View style={s.center}>
        <StatusBar style={theme.mode === 'light' ? 'dark' : 'light'} />
        <ActivityIndicator color={theme.accent} />
      </View>
    );
  }

  return (
    <AppErrorBoundary>
    <AppThemeProvider>
      <ThemedShellRoot>
        <AppLangProvider>
          <View style={{ flex: 1 }}>
            {activeTab === 'home' && (
              <HomeScreen
                tracks={tracks}
                currentTrackId={current?.id}
                offline={offlineMode}
                pendingCount={pending.length}
                onToggleOffline={() => void toggleOfflineMode()}
                onPlayTrack={(track, list) => {
                  const q = list && list.length > 0 ? list : tracks;
                  const idx = Math.max(0, q.findIndex((t) => t.id === track.id));
                  engine.setQueue(q, idx);
                  engine.play();
                }}
                onPlayQueue={(list) => {
                  if (list.length > 0) {
                    engine.setQueue(list, 0);
                    engine.play();
                  }
                }}
                onOpenAlbum={(artistName, albumTitle) => setDetailTarget({ kind: 'album', artistName, albumTitle })}
                onOpenArtist={(artistName, artistId) => setDetailTarget({ kind: 'artist', artistName, artistId })}
                onOpenPlaylist={(playlistId, playlistName) => setDetailTarget({ kind: 'playlist', playlistId, playlistName })}
                onRefresh={reloadTracks}
                token={token}
              />
            )}

            {activeTab === 'explore' && (
              <ExploreScreen
                query={query}
                onChangeQuery={setQuery}
                tracks={visibleTracks}
                currentTrackId={current?.id}
                token={token}
                onPlayTrack={(track, list) => {
                  const q = list && list.length > 0 ? list : visibleTracks;
                  const idx = Math.max(0, q.findIndex((t) => t.id === track.id));
                  engine.setQueue(q, idx);
                  engine.play();
                }}
                onPlayQueue={(list) => {
                  if (list.length > 0) {
                    engine.setQueue(list, 0);
                    engine.play();
                  }
                }}
                onQueueNext={(track) => queueAction(track, 'next')}
                onOpenArtist={(artistName, artistId) => setDetailTarget({ kind: 'artist', artistName, artistId })}
                onTrackImported={() => void reloadTracks()}
              />
            )}

            {activeTab === 'podcasts' && (
              <PodcastsScreen
                currentTrackId={current?.id}
                onPlayEpisode={(ep, list) => {
                  // Episode ids are `pod-<id>` once they become tracks; matching on the
                  // raw episode id never hit, so the queue always started at index 0.
                  const trackId = `pod-${ep.id}`;
                  const q = list.length > 0 ? list : [];
                  const idx = Math.max(0, q.findIndex((t) => t.id === trackId));
                  if (q.length === 0) return;
                  // Re-tapping the episode that just finished must restart it, not
                  // re-select the same index and leave the deck parked at the end.
                  if (currentId === trackId) {
                    seekTo(0);
                    engine.play();
                    return;
                  }
                  engine.setQueue(q, idx);
                  engine.play();
                }}
              />
            )}

            {activeTab === 'library' && (
              <LibraryScreen
                playlists={playlists}
                curated={curated}
                onOpenAlbum={(artistName, albumTitle) => setDetailTarget({ kind: 'album', artistName, albumTitle })}
                likedIds={likedIds}
                tracks={tracks}
                pins={pins}
                queue={player.queue}
                queueIndex={player.index}
                trackById={trackById}
                pending={pending}
                conflicts={conflicts}
                deferredCount={deferredCount}
                onPlayPlaylist={(p) => {
                  void fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(p.id)}`), { headers: authHeaders() })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d: { playlist?: { items?: Array<{ track?: Track }> } } | null) => {
                      const list = (d?.playlist?.items ?? []).map((it) => it.track).filter(Boolean) as Track[];
                      if (list.length > 0) {
                        engine.setQueue(list, 0);
                        engine.play();
                      }
                    })
                    .catch(() => { });
                }}
                onPlayTrack={(track, list) => {
                  const q = list && list.length > 0 ? list : tracks;
                  const idx = Math.max(0, q.findIndex((t) => t.id === track.id));
                  engine.setQueue(q, idx);
                  engine.play();
                }}
                onPlayQueueIndex={(index) => engine.playAt(index)}
                onTogglePin={(track) => { void togglePin(track); }}
                onReplayDeferred={() => void replayDeferred()}
                onRetryConflict={retryConflict}
                onServerWins={conflictServerWins}
                onLocalWins={conflictLocalWins}
                onDismissConflict={(id) => { void dismissOneConflict(id); }}
                onDismissAll={() => { void dismissAll(); }}
                onCreateBlend={() => { void createBlendPlaylist(); }}
                onCreatePlaylist={createPlaylist}
                onImportPlaylistUrl={async (url) => {
                  setMsg('در حال وارد کردن پلی‌لیست...');
                  try {
                    const res = await fetch(apiUrl('/api/v1/discover/import-user-playlist'), {
                      method: 'POST',
                      headers: { ...authHeaders(), 'content-type': 'application/json' },
                      body: JSON.stringify({ url }),
                    });
                    const d = (await res.json()) as { playlist?: { id?: string; title?: string }; importedCount?: number; error?: string };
                    if (!res.ok) {
                      setMsg(d.error ?? 'خطا در ایمپورت پلی‌لیست');
                      return;
                    }
                    if (d.playlist?.id) {
                      setPlaylists((prev) => [{ id: d.playlist!.id!, name: d.playlist!.title ?? 'Imported Playlist' }, ...prev]);
                    }
                    setMsg(`پلی‌لیست «${d.playlist?.title ?? ''}» با ${d.importedCount ?? 0} قطعه اضافه شد`);
                    void reloadTracks();
                  } catch {
                    setMsg('خطا در اتصال به سرور');
                  }
                }}
                onDownloadPlaylist={(p) => {
                  void (async () => {
                    setMsg(`در حال دریافت لیست «${p.name}» برای دانلود آفلاین...`);
                    try {
                      const res = await fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(p.id)}`), { headers: authHeaders() });
                      if (!res.ok) { setMsg('خطا در دریافت پلی‌لیست'); return; }
                      const d = (await res.json()) as { playlist?: { items?: Array<{ track?: Track }> } };
                      const list = (d?.playlist?.items ?? []).map((it) => it.track).filter(Boolean) as Track[];
                      const { downloadTrackDirect } = await import('./src/direct-downloads');
                      let done = 0;
                      for (const t of list) {
                        setMsg(`دانلود آفلاین ${done + 1} از ${list.length}: ${t.title}`);
                        await downloadTrackDirect(t, authHeaders()).catch(() => { });
                        done += 1;
                      }
                      setMsg(`دانلود آفلاین «${p.name}» کامل شد (${done} قطعه)`);
                    } catch {
                      setMsg('خطا در دانلود آفلاین پلی‌لیست');
                    }
                  })();
                }}
              />
            )}

            {activeTab === 'social' && (
              <SocialProfileScreen
                token={token}
                me={me}
                playlists={playlists}
                onOpenPlaylist={(playlistId, playlistName) => setDetailTarget({ kind: 'playlist', playlistId, playlistName })}
                profiles={profiles}
                profileId={profileId}
                rooms={rooms}
                showRooms={showRooms}
                roomCode={roomCode}
                partyQueue={partyQueue}
                authBusy={busy}
                authMsg={msg}
                needsTotp={totpPending !== null}
                onCancelTotp={() => { setTotpPending(null); setMsg(''); }}
                onAuthSubmit={submit}
                onLogout={() => void logout()}
                onChooseProfile={chooseProfile}
                onToggleRooms={(next) => { setShowRooms(next); if (next) void loadRooms(); }}
                onChangeRoomCode={setRoomCode}
                onJoinRoom={() => { void joinRoom(); }}
                onVoteParty={(itemId) => { void votePartyItem(itemId); }}
                onChangeServer={() => setShowSetup(true)}
                isAdmin={isAdmin}
                onOpenAdmin={() => setShowAdminModal(true)}
                onOpenArtist={(artistName, artistId) => setDetailTarget({ kind: 'artist', artistName, artistId })}
                onPlayTrack={(track, list) => {
                  const q = list && list.length > 0 ? list : tracks;
                  const idx = Math.max(0, q.findIndex((t) => t.id === track.id));
                  engine.setQueue(q, idx);
                  engine.play();
                }}
                tracks={tracks}
                likedIds={likedIds}
                playlistCount={playlists.length}
              />
            )}
          </View>

          {msg ? (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                marginHorizontal: 14,
                marginBottom: 6,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 14,
                backgroundColor: theme.surfaceElevated,
                borderWidth: 1,
                borderColor: theme.border,
              }}
            >
              <Ionicons name="information-circle-outline" size={15} color={theme.muted} />
              <Text numberOfLines={2} style={{ flex: 1, color: theme.muted, fontSize: 11.5 }}>
                {msg}
              </Text>
            </View>
          ) : null}

          {current && (
            <>
              <NowPlayingBar
                track={current}
                playing={player.playing}
                shuffle={player.shuffle}
                liked={likedIds.includes(current.id)}
                engine={engine}
                position={position}
                buffering={buffering}
                coverUri={currentCoverUri}
                onSeek={(seconds) => { void seekTo(Math.round(seconds * 1000)); }}
                onPressBar={() => setShowNowPlayingModal(true)}
                onToggleLike={() => {
                  // A podcast episode (`pod-<uuid>`) is not a catalogue track, so the
                  // likes route would only 404; nothing to like.
                  if (current.id.startsWith('pod-')) return;
                  const isLiked = likedIds.includes(current.id);
                  setLikedIds((prev) => (isLiked ? prev.filter((id) => id !== current.id) : [...prev, current.id]));
                  void queueOrSend({
                    key: `${isLiked ? 'unlike' : 'like'}:${current.id}`,
                    path: `/api/v1/tracks/${encodeURIComponent(current.id)}/like`,
                    method: isLiked ? 'DELETE' : 'POST',
                    headers: authHeaders(),
                  });
                }}
              />
              <NowPlayingModal
                visible={showNowPlayingModal}
                onClose={() => setShowNowPlayingModal(false)}
                track={current}
                playing={player.playing}
                shuffle={player.shuffle}
                repeat={player.repeat}
                liked={likedIds.includes(current.id)}
                engine={engine}
                position={position}
                coverUri={currentCoverUri}
                onSeekBy={(seconds) => { void seekBy(seconds); }}
                onSeekTo={(ms) => { void seekTo(ms); }}
                onSetRate={(rate) => { void setRate(rate); }}
                onSetVolume={(vol) => { void setVolume(vol); }}
                onToggleLike={() => {
                  // A podcast episode (`pod-<uuid>`) is not a catalogue track, so the
                  // likes route would only 404; nothing to like.
                  if (current.id.startsWith('pod-')) return;
                  const isLiked = likedIds.includes(current.id);
                  setLikedIds((prev) => (isLiked ? prev.filter((id) => id !== current.id) : [...prev, current.id]));
                  void queueOrSend({
                    key: `${isLiked ? 'unlike' : 'like'}:${current.id}`,
                    path: `/api/v1/tracks/${encodeURIComponent(current.id)}/like`,
                    method: isLiked ? 'DELETE' : 'POST',
                    headers: authHeaders(),
                  });
                }}
                onOpenArtist={(artistName, artistId) => setDetailTarget({ kind: 'artist', artistName, artistId })}
                onOpenAlbum={(artistName, albumTitle) => setDetailTarget({ kind: 'album', artistName, albumTitle })}
                trackById={trackById}
                playlists={playlists}
                authHeaders={authHeaders}
              />
            </>
          )}

          <DetailSheetModal
            target={detailTarget}
            tracks={tracks}
            currentTrackId={current?.id}
            token={token}
            onClose={() => setDetailTarget(null)}
            onPlayTrack={(track, list) => {
              const idx = Math.max(0, list.findIndex((t) => t.id === track.id));
              engine.setQueue(list, idx);
              engine.play();
            }}
            onPlayShuffle={(list) => {
              if (list.length > 0) {
                engine.setQueue(list, 0);
                if (!engine.getState().shuffle) engine.toggleShuffle();
                engine.play();
              }
            }}
            onOpenTarget={setDetailTarget}
          />

          <MobileAdminSheet
            visible={showAdminModal}
            token={token}
            onClose={() => setShowAdminModal(false)}
            onCatalogUpdated={() => void reloadTracks()}
          />

          <BottomTabs active={activeTab} onChange={setActiveTab} />
        </AppLangProvider>
      </ThemedShellRoot>
    </AppThemeProvider>
    </AppErrorBoundary>
  );
}

function ThemedShellRoot({ children }: { children: React.ReactNode }) {
  const { theme, mode, revision } = useAppTheme();
  const { isRTL } = useAppLang();
  // The root owns the direction: every row inside inherits it, so the screens no
  // longer have to mirror themselves one by one.
  return (
    <View
      key={revision}
      style={[s.root, directionStyle(isRTL), { backgroundColor: theme.bg, paddingHorizontal: 0, paddingTop: 40 }]}
    >
      <StatusBar style={mode === 'light' ? 'dark' : 'light'} />
      {children}
    </View>
  );
}
