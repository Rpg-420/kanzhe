/** * Kanzhe Radio mobile — real playback via expo-av from the same API.
 *
 * Set EXPO_PUBLIC_API_URL (e.g. http://<LAN-IP>:4001) and run `npm run start`.
 * There is no baked-in server address: if the env var is missing the app says so.
 * The session token is kept in the OS keychain (expo-secure-store), so closing
 * the app no longer logs the listener out.
 *
 * Playback state — queue order, next/prev, shuffle, repeat, position — lives in
 * the shared `PlayerEngine` from @kanzhe/core, the same brain the web and
 * desktop players use, so the three surfaces cannot drift. This file owns the
 * screen composition and account/catalogue state; audio lives in usePlayback,
 * offline replay in useOfflineSync, and the pure lock-screen helpers in
 * src/media-session.ts.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Pressable, Text, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { loadAsync } from 'expo-font';
import { PlayerEngine, type PlayerState, type Track } from '@kanzhe/core';
import { absoluteUrl, apiUrl, isApiConfigured, loadRuntimeApiUrl, setStreamCdnUrl } from './src/config';
import { audioCurrentTrackId, audioPlaying, audioPosition, nativeAudioAvailable } from './src/nativeAudio';
import { foldSearch } from './src/persian';
import { initEqualizer } from './src/equalizer';
import { initNetworkType } from './src/network';
import { clearOfflineActions } from './offline-actions';
import { NowPlayingBar } from './src/NowPlayingBar';
import { NowPlayingModal } from './src/NowPlayingModal';
import { SetupScreen } from './src/SetupScreen';
import { BottomTabs, type MobileTab } from './src/BottomTabs';
import { AuthModal } from './src/AuthModal';
import { HomeScreen } from './src/screens/HomeScreen';
import { ExploreScreen } from './src/screens/ExploreScreen';
import { LibraryScreen } from './src/screens/LibraryScreen';
import { PodcastsScreen } from './src/screens/PodcastsScreen';
import { SocialProfileScreen } from './src/screens/SocialProfileScreen';
import { SettingsModal } from './src/screens/SettingsModal';
import { DetailSheetModal, type DetailTarget } from './src/screens/DetailSheets';
import { MobileAdminSheet } from './src/screens/MobileAdminSheet';
import { AppLangProvider, directionStyle, useAppLang } from './src/i18n';
import { bootstrapRTL } from './src/rtl';
import { LOCALE, MOBILE_STRINGS } from './src/strings';
import { s } from './src/styles';
import { AppThemeProvider, theme, useAppTheme } from './src/theme';
import { FONT, RADIUS } from './src/ui/tokens';
import { DEFAULT_FONT_ID, fontAssetMap, type FontId } from './src/ui/fonts';
import { loadAppSettings } from './src/settings-store';
import { AppErrorBoundary } from './src/AppErrorBoundary';
import { BrandSplash } from './src/BrandSplash';

/**
 * Every screen that still sets its own sizes should still *look* like the same app,
 * so Vazirmatn is applied to `Text` at the host-component level. Components that
 * pick a weight explicitly (see src/ui) override it per style.
 */
try {
  const TextWithDefaults = Text as unknown as { defaultProps?: Record<string, unknown> };
  TextWithDefaults.defaultProps = {
    ...(TextWithDefaults.defaultProps ?? {}),
    // `writingDirection` is the only way to give a wrapped Persian paragraph a real
    // RTL direction without flipping the whole native layout: without it the second
    // line of a wrapped sentence is laid out LTR and lands on the wrong side.
    style: [
      { fontFamily: FONT.regular },
      LOCALE === 'fa' ? { writingDirection: 'rtl' as const } : null,
      TextWithDefaults.defaultProps?.style,
    ],
  };
} catch {
  // A host component that rejects defaultProps must not take the app down with
  // it — the screens set their own family through src/ui anyway.
}
import { freshCover, readCache, writeCache } from './src/features/offline/offline-cache';
import type { CoverEntry } from './src/types';
import { useAuthSession } from './src/features/authentication/useAuthSession';
import { useOfflineLibrary } from './src/features/offline/useOfflineLibrary';
import { useRooms } from './src/features/social/useRooms';
import { usePlaylists } from './src/features/library/usePlaylists';
import { useAppUpdate } from './src/features/settings/useAppUpdate';
import { UpdateBanner } from './src/features/settings/UpdateBanner';
import { useCatalogue } from './src/features/library/useCatalogue';
import { useAccountLikes } from './src/features/library/useAccountLikes';
import { downloadPlaylist, importPlaylistUrl } from './src/features/library/playlistActions';
import { useAdminCapabilities } from './src/features/authentication/useAdminCapabilities';
import { useAutoDj } from './src/features/playback/useAutoDj';
import { useDeviceSync } from './src/features/playback/useDeviceSync';
import { useDeepLinks } from './src/features/navigation/useDeepLinks';
import { useOfflineSync } from './src/useOfflineSync';
import { usePlayback } from './src/usePlayback';

// Keep the public pure helpers exported from App for any existing importer.
export {
  BACKGROUND_AUDIO_MODE, mediaMetadataFor, mediaPlaybackState,
} from './src/media-session';
export type { MediaSessionTrack, MediaPlaybackState } from './src/media-session';


export default function App() {
  // Side effects (RTL direction, reload) are owned by the mount effect, not by
  // module import, so HMR and tests start from a deterministic state.
  // Direction and the initial network read are both cheap one-shot bootstraps:
  // the transport type has to be known before the first stream URL is built.
  useEffect(() => { bootstrapRTL(); void initNetworkType(); initEqualizer(); }, []);

  // The stored font choice is read once, then only that family is loaded under
  // the canonical family keys (Kanzhe-Regular, ...). Loading before the first
  // text frame prevents a flash of the wrong face; a family change takes effect
  // on the next start, which SettingsModal states explicitly.
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [fontsLoaded, setFontsLoaded] = useState(false);
  const [fontError, setFontError] = useState<Error | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const stored = await loadAppSettings();
        const chosen: FontId = stored.fontFamily ?? DEFAULT_FONT_ID;
        await loadAsync({
          ...Ionicons.font,
          ...fontAssetMap(chosen),
        });
        if (alive) { setFontsLoaded(true); }
      } catch (err) {
        if (alive) setFontError(err instanceof Error ? err : new Error(String(err)));
      } finally {
        if (alive) setSettingsLoaded(true);
      }
    })();
    return () => { alive = false; };
  }, []);
  const [fontFallback, setFontFallback] = useState(false);
  // The brand moment plays once per cold start, over the first real frame.
  const [splashGone, setSplashGone] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setFontFallback(true), 1200);
    return () => clearTimeout(timer);
  }, []);

  const accountRef = useRef<string | null>(null);
  // The auth session must tear playback / offline-panel state down before those
  // hooks run, so it reaches them through late-bound refs.
  const unloadSoundRef = useRef<(() => Promise<void>) | null>(null);
  const resetPositionRef = useRef<(() => void) | null>(null);
  const clearLocalStateRef = useRef<(() => void) | null>(null);
  const clearPinsRef = useRef<(() => Promise<void>) | null>(null);
  const serverReadyRef = useRef(false);
  const [serverReady, setServerReady] = useState<boolean>(() => isApiConfigured());
  serverReadyRef.current = serverReady;
  const [msg, setMsg] = useState('');
  // Toasts are transient: a playback hiccup should explain itself and get out of
  // the way, not sit above the player until the next one overwrites it.
  useEffect(() => {
    if (!msg) return;
    const timer = setTimeout(() => setMsg(''), 4200);
    return () => clearTimeout(timer);
  }, [msg]);
  const [query, setQuery] = useState('');
  const [showNowPlayingModal, setShowNowPlayingModal] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  /**
   * Public rails the server builds (charts, genres, moods). The library tab used
   * to show only the user's own playlists, so a fresh install looked empty even
   * though the API served dozens of curated ones.
   */

  // One engine per app instance. `repeat: 'all'` keeps the queue looping, which
  // is what the old modulo-based next/prev did by hand.
  const [engine] = useState(() => new PlayerEngine({ repeat: 'all' }));
  const [player, setPlayer] = useState<PlayerState>(() => engine.getState());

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

  const {
    availableUpdate, dismissUpdate, updateBusy, updateProgress, updateError, installInAppUpdate,
  } = useAppUpdate(serverReady);

  const {
    token, me, setMe, restoring, busy, totpPending, setTotpPending,
    profiles, profileId, profileRef,
    authHeaders, profileHeaders, chooseProfile, requestReauth,
    persistSession, persistSessionRef, logout, submit,
  } = useAuthSession({
    accountRef,
    announce: setMsg,
    onAccountReset: () => {
      setLikedIds([]);
      setPlaylists([]);
    },
    onReauthRedirect: () => setActiveTab('social'),
    serverReadyRef,
    unloadSound: () => unloadSoundRef.current?.() ?? Promise.resolve(),
    resetPosition: () => resetPositionRef.current?.(),
    clearQueue: () => {
      engine.setQueue([], 0);
      engine.pause();
      setTracks([]);
    },
    clearOfflineActions,
    clearLocalState: () => clearLocalStateRef.current?.(),
    clearPins: () => clearPinsRef.current?.() ?? Promise.resolve(),
  });

  const {
    pins, pinsRef, clearPins, togglePin,
    covers, setCovers, cacheCovers,
  } = useOfflineLibrary({ authHeaders, announce: setMsg });
  clearPinsRef.current = clearPins;

  // Stable callback: the catalogue hook keys its one-shot load effect on this
  // identity — an inline arrow here changed it every render and looped the
  // whole catalogue fetch (the frozen-app bug).
  const onFirstCatalogue = useCallback((list: Track[]) => {
    // Only seed the engine when the listener has nothing queued yet.
    if (engine.getState().queue.length === 0) engine.setQueue(list, 0);
  }, [engine]);

  const { tracks, setTracks, tracksRef, curated, reloadTracks } = useCatalogue({
    serverReady,
    onFirstCatalogue,
    cacheCovers,
    announce: setMsg,
  });


  const { likedIds, likedTracks, setLikedIds } = useAccountLikes({
    token,
    userId: me?.id ?? null,
    serverReady,
    authHeaders,
    requestReauth,
  });

  const isAdmin = useAdminCapabilities(token, serverReady);

  const { playlists, setPlaylists, createPlaylist, createBlendPlaylist } = usePlaylists({
    token,
    serverReady,
    userId: me?.id ?? null,
    authHeaders,
    requestReauth,
    announce: setMsg,
    clearAccountCatalogue: () => {
      setLikedIds([]);
      setRooms([]);
    },
  });

  const {
    rooms, setRooms, showRooms, roomCode, setRoomCode,
    activeRoomId, activeRoomCode, partyQueue, liveMembers,
    messages: roomMessages, liveReactions, canAdvance: canAdvanceQueue,
    sendChat, advanceQueue, addTrackToRoom,
    votePartyItem, joinRoom, createRoom, leaveRoom, reactRoom, toggleRooms,
  } = useRooms({ token, userId: me?.id ?? null, displayName: me?.displayName ?? null, authHeaders, announce: setMsg });

  const playlistActionDeps = {
    authHeaders, setPlaylists, announce: setMsg, reloadTracks,
  };

  /** Login / register from the social tab: the session hook owns the request,
   * the shell only owns where the listener lands on success. */
  /** Logout also empties the room list, which the session hook does not own. */
  const logoutAndReset = useCallback(async () => {
    await logout();
    setTracks([]);
    setRooms([]);
  }, [logout, setRooms, setTracks]);

  const submitAuth = useCallback(
    async (path: 'login' | 'register', email: string, password: string, displayName: string, username?: string, totpCode?: string) => {
      const ok = await submit(path, email, password, displayName, username, totpCode);
      // Signing in from the popup lands on the listener's dashboard.
      if (ok) {
        setShowAuthModal(false);
        setActiveTab('social');
      }
    },
    [submit],
  );

  /** SMS sign-in already verified the number server-side; persist and land on the dashboard. */
  const finishPhoneAuth = useCallback(
    async (nextToken: string, user: { id: string; displayName: string; email?: string }) => {
      await persistSession(nextToken, user);
      setShowAuthModal(false);
      setActiveTab('social');
    },
    [persistSession],
  );

  // Session restored/refreshed while the popup is open: dismiss it.
  useEffect(() => {
    if (token && showAuthModal) setShowAuthModal(false);
  }, [token, showAuthModal]);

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

  clearLocalStateRef.current = clearLocalState;

  // Remember the queue so a reopened app starts from what was playing instead
  // of the catalogue's first rows: the playback service survives a swipe, and
  // with a stale queue the UI pointed at another row than the audible track.
  // Only queue/index changes are saved (the subscription drops position-only
  // updates), so this writes once per real change, not once a second.
  const lastSavedQueueRef = useRef('');
  // Saves stay off until the boot restore has read the snapshot: the catalogue
  // can seed the engine before that read resolves, and writing that seed over
  // the snapshot would leave nothing to restore from.
  const queueRestoreDoneRef = useRef(false);
  useEffect(() => {
    if (!queueRestoreDoneRef.current) return;
    if (player.queue.length === 0) return;
    const key = `${player.index}:${player.queue.map((t) => t.id).join(',')}`;
    if (key === lastSavedQueueRef.current) return;
    lastSavedQueueRef.current = key;
    const currentTrack = player.queue[player.index] ?? null;
    void writeCache('playerQueue', { queue: player.queue, index: player.index, currentTrack });
  }, [player]);

  // Restore the cover index and the persisted server address before the first
  // online run; the offline switch, queue and conflicts are restored by
  // useOfflineSync, and the chosen family profile by useAuthSession.
  //
  // The playback service outlives the app: after a swipe, the JS queue comes
  // back from a snapshot that can be older than the service's item, and often
  // paused. Once the queue is restored, adopt the service's row + position +
  // play state so the loader inherits what the listener still hears instead of
  // a paused row at 0. `adopt` does it in one emit; select() reset the position
  // and handed a paused state to the loader, which cut the sound (0.9.11).
  useEffect(() => {
    void (async () => {
      try {
        const [savedUrl, index, savedQueue] = await Promise.all([
          loadRuntimeApiUrl(),
          readCache<Record<string, CoverEntry>>('covers'),
          readCache<{ queue: Track[]; index: number; currentTrack?: Track | null }>('playerQueue'),
        ]);
        const [serviceTrackId, playing] = nativeAudioAvailable
          ? await Promise.all([audioCurrentTrackId(), audioPlaying()])
          : [null, false];
        const savedAt = serviceTrackId
          ? savedQueue?.queue?.findIndex((t) => t.id === serviceTrackId) ?? -1
          : -1;
        // Before serverReady: the catalogue's one-shot load seeds an empty queue,
        // and it must not overwrite the restored one. A queue the catalogue
        // already seeded is only replaced when the saved snapshot holds the
        // row the service is actually playing (otherwise the listener's fresh
        // queue stays). Restoring the snapshot whenever it contains that row is
        // what keeps the UI on the audible track: a stale first-load queue made
        // the loader push its own row over the service (the track changed under
        // the listener after a reopen).
        if (savedQueue?.queue?.length && (engine.getState().queue.length === 0 || savedAt >= 0)) {
          engine.setQueue(savedQueue.queue, savedAt >= 0 ? savedAt : Math.min(savedQueue.index, savedQueue.queue.length - 1));
        }
        setServerReady(savedUrl.length > 0);
        if (index) setCovers(index);
        await finishRestore();
        if (!nativeAudioAvailable || !serviceTrackId) return;
        const positionMs = await audioPosition();
        const state = engine.getState();
        const at = state.queue.findIndex((t) => t.id === serviceTrackId);
        if (at >= 0) {
          engine.adopt(at, positionMs / 1000, playing);
        } else if (savedQueue?.currentTrack?.id === serviceTrackId) {
          // The snapshot's queue did not hold the service's row, but the row it
          // saved as current is that track: put it in front and adopt it so the
          // loader sees the same id as the service and leaves the audio alone.
          engine.setQueue([savedQueue.currentTrack, ...state.queue], 0);
          engine.adopt(0, positionMs / 1000, playing);
        }
      } finally {
        queueRestoreDoneRef.current = true;
      }
    })();
  }, [finishRestore, setCovers, engine]);

  const [activeTab, setActiveTab] = useState<MobileTab>('home');
  const [showSettings, setShowSettings] = useState(false);
  const [showSetup, setShowSetup] = useState(false);
  const [stopAfterTrack, setStopAfterTrack] = useState(false);
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(null);
  const [showAdminModal, setShowAdminModal] = useState(false);
  const queueAction = useCallback((track: Track, mode: 'queue' | 'next') => {
    // Both methods are no-ops for a track already in the queue — the engine is
    // the single source of truth for order, so never splice its queue by hand.
    const added = mode === 'queue' ? engine.enqueue(track) : engine.insertNext(track);
    setMsg(added
      ? (mode === 'queue' ? MOBILE_STRINGS.queued : MOBILE_STRINGS.playingNext)
      : MOBILE_STRINGS.alreadyQueued);
  }, [engine]);

  useEffect(() => {
    if (!serverReady) return;
    let cancelled = false;
    void fetch(apiUrl('/api/v1/config'))
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { streamCdnUrl?: string | null } | null) => {
        if (!cancelled && data) setStreamCdnUrl(data.streamCdnUrl ?? null);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [serverReady]);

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
    const q = foldSearch(query);
    if (!q) return tracks;
    return tracks.filter((x) => foldSearch(`${x.title} ${x.artistName}`).includes(q));
  }, [tracks, query]);

  const currentCoverUri = useMemo(
    () => (current ? freshCover(covers[current.id], current.coverUrl) ?? absoluteUrl(current.coverUrl) : null),
    [current, covers],
  );

  // Smart skip handlers live in App so mini player, full player, Car Mode,
  // and lock-screen / headset controls all use identical queue-continuation logic.
  const positionStoreRef = useRef<{ getSnapshot(): { positionMs: number; durationMs: number } } | null>(null);
  const seekToFnRef = useRef<((positionMs: number) => Promise<void>) | null>(null);

  const playNext = useCallback(() => {
    const st = engine.getState();
    if (st.queue.length === 0) {
      const fallbackList = tracksRef.current;
      if (fallbackList.length > 0) {
        engine.setQueue(fallbackList.slice(0, 30), 0);
        engine.play();
      }
      return;
    }
    if (engine.peekNext(false)) {
      engine.next();
      engine.play();
      return;
    }
    const activeTrack = engine.current();
    if (activeTrack && !activeTrack.id.startsWith('pod-')) {
      const inQueue = new Set(st.queue.map((q) => q.id));
      const candidates = tracksRef.current.filter((t) => !inQueue.has(t.id)).slice(0, 12);
      for (const c of candidates) engine.enqueue(c);
    }
    if (engine.peekNext(false)) {
      engine.next();
      engine.play();
    } else if (st.queue.length > 1) {
      engine.playAt(0);
    } else {
      void seekToFnRef.current?.(0);
      engine.play();
    }
  }, [engine, tracksRef]);

  const playPrev = useCallback(() => {
    const posMs = positionStoreRef.current?.getSnapshot().positionMs ?? 0;
    const st = engine.getState();
    if (st.queue.length === 0) return;
    if (posMs > 3000) {
      void seekToFnRef.current?.(0);
      engine.play();
      return;
    }
    const beforeId = engine.current()?.id ?? null;
    engine.prev();
    if ((engine.current()?.id ?? null) === beforeId) {
      if (st.queue.length > 1 && posMs <= 1500) {
        engine.playAt(st.queue.length - 1);
      } else {
        void seekToFnRef.current?.(0);
        engine.play();
      }
      return;
    }
    engine.play();
  }, [engine]);

  /**
   * Resume from the lock screen / notification.
   *
   * `engine.play()` is a no-op with an empty queue, which is exactly the state a
   * cold start leaves: the now-playing row is restored from storage but the queue
   * is not. Seeding from the loaded catalogue makes the button do something on
   * the first remote press instead of requiring the app to be opened.
   */
  /**
   * Start playback from the row that is already shown, seeding a queue first.
   *
   * `engine.play()` on an empty queue is a no-op, and the loader is keyed on the
   * current id — so a restored now-playing row needs BOTH a queue and a forced
   * reload, or the app claims to play and produces no sound.
   */
  const reloadSoundRef = useRef<() => void>(() => {});

  const resumePlayback = useCallback(() => {
    const st = engine.getState();
    if (st.queue.length === 0) {
      const start = (list: typeof tracksRef.current) => {
        const index = Math.max(0, current ? list.findIndex((t) => t.id === current.id) : 0);
        engine.setQueue(list.slice(0, 30), index);
        engine.play();
        reloadSoundRef.current();
      };
      const list = tracksRef.current;
      if (list.length > 0) {
        start(list);
        return;
      }
      // A cold start can show a restored now-playing row over an empty catalogue
      // (the home screen paints curated rails, not `tracks`). Without this the
      // press was a silent no-op: no queue, so nothing to load.
      void reloadTracks(true).then(() => {
        const fresh = tracksRef.current;
        if (fresh.length > 0) start(fresh);
      });
      return;
    }
    engine.play();
  }, [engine, current, tracksRef, reloadTracks]);

  // Audio lifecycle + MediaSession + the leaf-only position store.
  const { position, buffering, seekBy, seekTo, setRate, setVolume, duckVolume, restoreVolume, reloadSound, unloadSound, resetPosition } = usePlayback({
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
    stopAfterTrack,
    onStopAfterTrackTriggered: () => setStopAfterTrack(false),
    onRemotePlay: resumePlayback,
    onRemoteNext: playNext,
    onRemotePrev: playPrev,
    onRemoteLike: () => {
      if (!current || current.id.startsWith('pod-')) return;
      const isLiked = likedIds.includes(current.id);
      setLikedIds((prev) => (isLiked ? prev.filter((id) => id !== current.id) : [...prev, current.id]));
      void queueOrSend({
        key: `${isLiked ? 'unlike' : 'like'}:${current.id}`,
        path: `/api/v1/tracks/${encodeURIComponent(current.id)}/like`,
        method: isLiked ? 'DELETE' : 'POST',
        headers: authHeaders(),
      });
    },
  });
  unloadSoundRef.current = unloadSound;
  resetPositionRef.current = resetPosition;
  reloadSoundRef.current = reloadSound;
  positionStoreRef.current = position;
  seekToFnRef.current = seekTo;

  // Stable handlers for the memoized NowPlayingModal: inline arrows here made
  // every App render (theme, toast, catalogue) re-render the whole sheet.
  const closeNowPlayingModal = useCallback(() => setShowNowPlayingModal(false), []);
  const openNowPlayingModal = useCallback(() => setShowNowPlayingModal(true), []);
  const handleSeekBy = useCallback((seconds: number) => { void seekBy(seconds); }, [seekBy]);
  const handleSeekTo = useCallback((ms: number) => { void seekTo(ms); }, [seekTo]);
  const handleSetRate = useCallback((rate: number) => { void setRate(rate); }, [setRate]);
  const handleSetVolume = useCallback((vol: number) => { void setVolume(vol); }, [setVolume]);
  const handleSleepDuck = useCallback((vol: number) => { void duckVolume(vol); }, [duckVolume]);
  const handleSleepRestore = useCallback(() => { void restoreVolume(); }, [restoreVolume]);
  const handleToggleLike = useCallback(() => {
    // A podcast episode (`pod-<uuid>`) is not a catalogue track, so the
    // likes route would only 404; nothing to like.
    if (!current || current.id.startsWith('pod-')) return;
    const isLiked = likedIds.includes(current.id);
    setLikedIds((prev) => (isLiked ? prev.filter((id) => id !== current.id) : [...prev, current.id]));
    void queueOrSend({
      key: `${isLiked ? 'unlike' : 'like'}:${current.id}`,
      path: `/api/v1/tracks/${encodeURIComponent(current.id)}/like`,
      method: isLiked ? 'DELETE' : 'POST',
      headers: authHeaders(),
    });
  }, [current, likedIds, setLikedIds, queueOrSend, authHeaders]);
  const handleOpenArtist = useCallback(
    (artistName: string, artistId?: string | null) => setDetailTarget({ kind: 'artist', artistName, artistId }),
    [],
  );
  const handleOpenAlbum = useCallback(
    (artistName: string, albumTitle: string) => setDetailTarget({ kind: 'album', artistName, albumTitle }),
    [],
  );
  const handleToggleStopAfterTrack = useCallback(() => setStopAfterTrack((v) => !v), []);
  const handleAddToRoom = useCallback((trackId: string) => { void addTrackToRoom(trackId); }, [addTrackToRoom]);

  useDeepLinks({
    engine,
    tracksRef,
    setActiveTab,
    setShowNowPlayingModal,
    persistSessionRef,
  });

  useAutoDj({ serverReady, engine, player, current });

  // DeviceSync only makes sense once the listener is signed in.
  useDeviceSync({ token, serverReady, engine, player, profileId, profileHeaders });

  // Queue/next helpers used by ExploreScreen & LibraryScreen.
  const queueActionRef = useRef(queueAction);
  queueActionRef.current = queueAction;

  // A failed or slow font load must never leave the app blank: the typeface is a
  // refinement, not a prerequisite. The timeout below renders the shell after
  // 1.2s even if settings or font loading stalls.
  const fontsReady = (settingsLoaded && (Boolean(fontsLoaded) || Boolean(fontError))) || fontFallback;
  if (!fontsReady) {
    return <View style={{ flex: 1, backgroundColor: theme.bg }} />;
  }

  if (!serverReady || showSetup) {
    return (
      <AppThemeProvider>
        <AppLangProvider>
          <SetupScreen
            onSaved={() => {
              setServerReady(true);
              setShowSetup(false);
              void reloadTracks(true);
            }}
            onCancel={serverReady ? () => setShowSetup(false) : undefined}
          />
        </AppLangProvider>
      </AppThemeProvider>
    );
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
            {availableUpdate ? (
              <UpdateBanner
                versionName={availableUpdate.versionName}
                releaseNotes={availableUpdate.releaseNotes}
                busy={updateBusy}
                progress={updateProgress}
                error={updateError}
                onInstall={() => void installInAppUpdate()}
                onDismiss={dismissUpdate}
              />
            ) : null}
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
                onRefresh={() => reloadTracks(true)}
                token={token}
                likedTracks={likedTracks}
                onOpenSearch={() => setActiveTab('explore')}
                onOpenTab={(tab) => setActiveTab(tab)}
                userName={me?.displayName ?? null}
                onOpenAccount={() => {
                  if (token) setActiveTab('social');
                  else setShowAuthModal(true);
                }}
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
                onOpenSearch={() => setActiveTab('explore')}
                onPlayEpisode={(ep, list) => {
                  // Episode ids are `pod-<id>` once they become tracks; matching on the
                  // raw episode id never hit, so the queue always started at index 0.
                  const trackId = ep.id;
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
                onOpenSearch={() => setActiveTab('explore')}
                onOpenSettings={() => setShowSettings(true)}
                playlists={playlists}
                curated={curated}
                onOpenAlbum={(artistName, albumTitle) => setDetailTarget({ kind: 'album', artistName, albumTitle })}
                likedIds={likedIds}
                likedSnapshot={likedTracks}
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
                onQueueTrack={(t) => queueAction(t, 'queue')}
                onTogglePin={(track) => { void togglePin(track); }}
                onReplayDeferred={() => void replayDeferred()}
                onRetryConflict={retryConflict}
                onServerWins={conflictServerWins}
                onLocalWins={conflictLocalWins}
                onDismissConflict={(id) => { void dismissOneConflict(id); }}
                onDismissAll={() => { void dismissAll(); }}
                onCreateBlend={(targetUser) => { void createBlendPlaylist(targetUser); }}
                onCreatePlaylist={createPlaylist}
                onImportPlaylistUrl={isAdmin ? (url) => importPlaylistUrl(url, playlistActionDeps) : undefined}
                onDownloadPlaylist={(p) => { void downloadPlaylist(p, playlistActionDeps); }}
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
                liveMembers={liveMembers}
                roomMessages={roomMessages}
                liveReactions={liveReactions}
                canAdvanceQueue={canAdvanceQueue}
                authBusy={busy}
                authMsg={msg}
                needsTotp={totpPending !== null}
                onCancelTotp={() => { setTotpPending(null); setMsg(''); }}
                onAuthSubmit={submitAuth}
                onPhoneAuthed={finishPhoneAuth}
                onLogout={() => void logoutAndReset()}
                onChooseProfile={chooseProfile}
                onToggleRooms={toggleRooms}
                onChangeRoomCode={setRoomCode}
                onJoinRoom={() => { void joinRoom(); }}
                onCreateRoom={() => { void createRoom(); }}
                onLeaveRoom={() => { void leaveRoom(); }}
                onReactRoom={(emoji) => { void reactRoom(emoji); }}
                onSendChat={sendChat}
                onAdvanceQueue={() => { void advanceQueue(); }}
                activeRoomId={activeRoomId}
                activeRoomCode={activeRoomCode}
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
                onOpenLibrary={() => setActiveTab('library')}
                onOpenSettings={() => setShowSettings(true)}
                onMeUpdated={(user) => {
                  if (!me) return;
                  const merged = { ...me, ...user };
                  setMe(merged);
                }}
              />
            )}
          </View>

          {msg ? (
            <Pressable
              onPress={() => setMsg('')}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                marginHorizontal: 14,
                marginBottom: 6,
                paddingHorizontal: 12,
                paddingVertical: 9,
                borderRadius: RADIUS.md,
                backgroundColor: theme.surfaceElevated,
                borderWidth: 1,
                borderColor: theme.border,
              }}
            >
              <Ionicons name="information-circle-outline" size={16} color={theme.accent} />
              <Text numberOfLines={2} style={{ flex: 1, color: theme.fg, fontSize: 12, fontFamily: FONT.medium }}>
                {msg}
              </Text>
              <Ionicons name="close" size={14} color={theme.muted} />
            </Pressable>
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
                onNext={playNext}
                onPrev={playPrev}
                onResume={resumePlayback}
                onPressBar={openNowPlayingModal}
                onToggleLike={handleToggleLike}
              />
              <NowPlayingModal
                onResume={resumePlayback}
                visible={showNowPlayingModal}
                onClose={closeNowPlayingModal}
                track={current}
                playing={player.playing}
                shuffle={player.shuffle}
                repeat={player.repeat}
                liked={likedIds.includes(current.id)}
                engine={engine}
                position={position}
                buffering={buffering}
                coverUri={currentCoverUri}
                onSeekBy={handleSeekBy}
                onSeekTo={handleSeekTo}
                onNext={playNext}
                onPrev={playPrev}
                onSetRate={handleSetRate}
                onSetVolume={handleSetVolume}
                onSleepDuck={handleSleepDuck}
                onSleepRestore={handleSleepRestore}
                onToggleLike={handleToggleLike}
                onOpenArtist={handleOpenArtist}
                onOpenAlbum={handleOpenAlbum}
                trackById={trackById}
                playlists={playlists}
                authHeaders={authHeaders}
                stopAfterTrack={stopAfterTrack}
                onToggleStopAfterTrack={handleToggleStopAfterTrack}
                inRoom={Boolean(activeRoomId)}
                onAddToRoom={handleAddToRoom}
                onAnnounce={setMsg}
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
            onCatalogUpdated={() => void reloadTracks(true)}
          />

          <AuthModal
            visible={showAuthModal}
            onClose={() => { setShowAuthModal(false); setTotpPending(null); }}
            busy={busy}
            msg={msg}
            needsTotp={totpPending !== null}
            onCancelTotp={() => setTotpPending(null)}
            onSubmit={submitAuth}
            onPhoneAuthed={finishPhoneAuth}
          />

          <BottomTabs active={activeTab} onChange={setActiveTab} />
          <SettingsModal
            visible={showSettings}
            onClose={() => setShowSettings(false)}
            me={me}
            isAdmin={isAdmin}
            onChangeServer={() => { setShowSettings(false); setShowSetup(true); }}
            onLogout={() => { setShowSettings(false); void logoutAndReset(); }}
          />
          {!splashGone && <BrandSplash onDone={() => setSplashGone(true)} />}
        </AppLangProvider>
      </ThemedShellRoot>
    </AppThemeProvider>
    </AppErrorBoundary>
  );
}

function ThemedShellRoot({ children }: { children: React.ReactNode }) {
  const { theme, mode } = useAppTheme();
  const { isRTL } = useAppLang();
  // The root owns the direction: every row inside inherits it, so the screens no
  // longer have to mirror themselves one by one. Avoid `key={revision}` so theme
  // updates re-style cleanly without unmounting screens or cancelling requests.
  return (
    <View
      style={[s.root, directionStyle(isRTL), { backgroundColor: theme.bg, paddingHorizontal: 0 }]}
    >
      <StatusBar style={mode === 'light' ? 'dark' : 'light'} />
      {children}
    </View>
  );
}
