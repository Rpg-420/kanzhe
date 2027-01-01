/**
 * Full-screen Now Playing Player — clean, uncluttered Spotify / Apple Music layout
 * with an expandable Tools Bottom Sheet so primary controls stay calm and spacious.
 */
import React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  DeviceEventEmitter,
  Easing,
  FlatList,
  Image,
  Modal,
  NativeModules,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from './ui/Icon';
import {
  PlayerEngine,
  activeLrcIndex,
  formatDuration,
  parseLrc,
  type LrcLine,
  type RepeatMode,
  type Track,
} from '@kanzhe/core';
import { apiUrl } from './config';
import { accessibleSeekSeconds } from './accessible-seek';
import {
  getRouteAudioProfile,
  saveRouteAudioProfile,
  type AudioRouteType,
  type EqPresetKey,
  type ReverbPresetKey,
} from './audio-profiles-store';
import { BrandMark } from './BrandMark';
import { CoverArt, resolveCoverUri } from './CoverArt';
import { downloadTrackDirect, listDirectDownloads, shareDirectDownload } from './direct-downloads';
import { EqualizerBars } from './EqualizerBars';
import { formatAppString, directionStyle, inputTextStyle, useAppLang, type AppStrings } from './i18n';
import { normalizePersian } from './persian';
import { splitCreditLine } from './credits';
import { QueueSheetModal } from './QueueSheetModal';
import { getAppSettings, subscribeAppSettings } from './settings-store';
import { ShareCardModal } from './ShareCardModal';
import { copyText, shareTrack, trackWebUrl } from './share';
import { ambientForTrack, TOUCH_TARGET, useAppTheme, type Theme } from './theme';
import { useReducedMotion } from './ui/reduced-motion';
import { FONT, RADIUS, SPACE, TYPE, typeStyle } from './ui/tokens';
import type { PositionStore, Store } from './usePlayback';
import { audioSleepTimer, eqInfo } from './nativeAudio';

const PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const;
const SKIP_SECONDS = 15;
const EQ_BAND_LABELS = ['۶۰', '۲۳۰', '۹۱۰', '۳٫۶k', '۱۴k'] as const;
const EQ_PRESET_BANDS: Record<'flat' | 'bass' | 'pop' | 'vocal' | 'classic', number[]> = {
  flat: [0, 0, 0, 0, 0],
  bass: [0.85, 0.55, 0, -0.15, 0.1],
  pop: [-0.15, 0.35, 0.55, 0.4, -0.1],
  vocal: [-0.3, -0.1, 0.65, 0.55, 0.2],
  classic: [0.45, 0.25, -0.1, 0.3, 0.5],
};
const TIMER_OPTIONS = [5, 15, 30, 45, 60] as const;
const WAVEFORM_BARS = 44;

/** Deterministic bar heights (0.18–1) for the waveform scrubber. */
function waveformHeights(seed: string, count = WAVEFORM_BARS): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    const t = Math.abs(hash % 1000) / 1000;
    // Gentle bell envelope so the middle bars read louder, like real audio.
    const envelope = 0.72 + 0.28 * Math.sin((i / Math.max(1, count - 1)) * Math.PI);
    out.push(Math.max(0.18, (0.22 + t * 0.78) * envelope));
  }
  return out;
}

export interface NowPlayingModalProps {
  visible: boolean;
  onClose: () => void;
  track: Track;
  playing: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  liked?: boolean;
  engine: PlayerEngine;
  position: PositionStore;
  buffering?: Store<boolean>;
  coverUri?: string | null;
  onSeekBy: (seconds: number) => void;
  onSeekTo: (positionMs: number) => void;
  onNext?: () => void;
  onPrev?: () => void;
  onSetRate?: (rate: number) => void;
  onSetVolume?: (vol: number) => void;
  /** Sleep-timer fade: duck the deck only, never the stored base volume. */
  onSleepDuck?: (vol: number) => void;
  onSleepRestore?: () => void;
  onToggleLike?: () => void;
  /** Seeds a queue before playing (see NowPlayingBar.onResume). */
  onResume?: () => void;
  onOpenArtist?: (artistName: string, artistId?: string | null) => void;
  onOpenAlbum?: (artistName: string, albumTitle: string) => void;
  trackById?: Map<string, Track>;
  playlists?: Array<{ id: string; name: string }>;
  authHeaders: () => Record<string, string>;
  stopAfterTrack?: boolean;
  onToggleStopAfterTrack?: () => void;
  /** True while the listener is in a listening room; enables add-to-room-queue. */
  inRoom?: boolean;
  onAddToRoom?: (trackId: string) => void;
  onAnnounce?: (msg: string) => void;
}

interface TimedComment {
  id: string;
  body: string;
  atSeconds: number;
  author?: { displayName?: string };
}

/**
 * Stage glow for the full player: one deterministic ambient hue per track (the
 * same song always glows the same colour). The action accent elsewhere stays
 * the listener's palette so controls never turn into a rainbow.
 */
function ambientFor(seed: string, theme: Theme): string {
  if (theme.mode === 'light') return theme.accent;
  return ambientForTrack(seed || 'kanzhe');
}

function withAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).padStart(2, '0');
  return `#${clean}${a}`;
}

function NowPlayingModalComponent({
  visible,
  onClose,
  track,
  playing,
  shuffle,
  repeat,
  liked = false,
  engine,
  position,
  buffering,
  coverUri,
  onSeekBy,
  onSeekTo,
  onNext,
  onPrev,
  onSetRate,
  onSetVolume,
  onSleepDuck,
  onSleepRestore,
  onToggleLike,
  onResume,
  onOpenArtist,
  onOpenAlbum,
  trackById,
  playlists = [],
  authHeaders,
  stopAfterTrack = false,
  onToggleStopAfterTrack,
  inRoom = false,
  onAddToRoom,
  onAnnounce,
}: NowPlayingModalProps) {
  const { lang, isRTL, rowDir, alignStart: dynAlign, m, num } = useAppLang();
  const mRef = useRef(m);
  mRef.current = m;
  const { theme } = useAppTheme();
  // One player, one accent: a per-track colour made the same screen look like a
  // different app on every song (and fought the app's own accent elsewhere).
  const trackAccent = theme.accent;
  const styles = useMemo(() => createStyles({ ...theme, accent: trackAccent }, rowDir, dynAlign), [theme, trackAccent, rowDir, dynAlign]);
  const [isBuffering, setIsBuffering] = useState(() => buffering?.getSnapshot() ?? false);
  useEffect(() => {
    if (!buffering) return;
    if (!visible) return;
    setIsBuffering(buffering.getSnapshot());
    return buffering.subscribe(() => setIsBuffering(buffering.getSnapshot()));
  }, [buffering, visible]);
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const artSize = Math.min(308, Math.max(186, Math.min(winWidth - 52, Math.round(winHeight * 0.36))));
  const armLength = Math.round(artSize * 0.5);
  const topInset = Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) + 8 : 52;

  const reduceMotion = useReducedMotion();
  const [rateIndex, setRateIndex] = useState(0);
  const [panelMode, setPanelMode] = useState<'art' | 'lyrics' | 'comments'>('art');
  const [carMode, setCarMode] = useState(false);
  const [playerMode, setPlayerMode] = useState<'cover' | 'vinyl'>('cover');
  const [showToolsSheet, setShowToolsSheet] = useState(false);
  const [showEqSheet, setShowEqSheet] = useState(false);
  const [showDevicesSheet, setShowDevicesSheet] = useState(false);
  const [showTimerSheet, setShowTimerSheet] = useState(false);
  const [posterLine, setPosterLine] = useState<string | null>(null);
  const [shareLyricOverride, setShareLyricOverride] = useState<string | undefined>(undefined);
  const [volume, setVolume] = useState(0.8);
  const [showShareCard, setShowShareCard] = useState(false);
  const [copyNotice, setCopyNotice] = useState(false);
  const copyNoticeRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spin = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (playerMode !== 'vinyl' || reduceMotion || !visible || !playing || carMode) {
      spin.stopAnimation();
      return;
    }
    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: 14000,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [playerMode, reduceMotion, visible, playing, carMode, spin]);
  const spinDeg = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  // Tonearm: rests just outside the disc while paused, swings onto the record while playing.
  const armSwing = useRef(new Animated.Value(playing ? 1 : 0)).current;
  useEffect(() => {
    if (reduceMotion) {
      armSwing.setValue(playing ? 1 : 0);
      return;
    }
    Animated.timing(armSwing, {
      toValue: playing ? 1 : 0,
      duration: 420,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [playing, reduceMotion, armSwing]);
  const armRotate = armSwing.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '22deg'] });
  const stageAmbient = ambientFor(`${track.id}:${track.artistName}`, theme);
  const labelText = track.albumTitle
    ? formatAppString(m.playingFrom, { name: normalizePersian(track.albumTitle) })
    : m.nowPlaying;
  const [showQueueSheet, setShowQueueSheet] = useState(false);
  const [showPlaylistPicker, setShowPlaylistPicker] = useState(false);
  const [playlistStatus, setPlaylistStatus] = useState('');
  const [downloadingDirect, setDownloadingDirect] = useState(false);
  const [downloadDone, setDownloadDone] = useState(false);
  const [sleepMinutes, setSleepMinutes] = useState<number>(0);
  const hadSleepRef = useRef(false);
  const trackIdRef = useRef(track.id);
  trackIdRef.current = track.id;
  const playlistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onNextRef = useRef(onNext);
  const onPrevRef = useRef(onPrev);
  onNextRef.current = onNext;
  onPrevRef.current = onPrev;
  const artPanResponder = useMemo(
    () => PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 18 && Math.abs(g.dx) > Math.abs(g.dy) * 1.3,
      onPanResponderRelease: (_, g) => {
        if (g.dx < -55) onNextRef.current?.();
        else if (g.dx > 55) onPrevRef.current?.();
      },
    }),
    [],
  );
  useEffect(() => () => {
    if (playlistTimerRef.current) clearTimeout(playlistTimerRef.current);
    if (copyNoticeRef.current) clearTimeout(copyNoticeRef.current);
  }, []);
  const isCatalogTrack = !track.id.startsWith('pod-') && !track.id.startsWith('dl-') && !track.id.startsWith('preview-');
  const canDirectDownload = !track.id.startsWith('dl-') && !track.streamUrl.startsWith('file://');
  const [eqPreset, setEqPreset] = useState<'flat' | 'bass' | 'pop' | 'vocal' | 'classic'>('flat');
  const [eqBands, setEqBands] = useState<number[]>([0, 0, 0, 0, 0]);
  /** The device's real band frequencies: the effect may have four bands or twelve. */
  const [eqFreqs, setEqFreqs] = useState<number[]>([]);
  useEffect(() => {
    let alive = true;
    void eqInfo().then((info) => { if (alive && info) setEqFreqs(info.bands.map((b) => b.freqHz)); });
    return () => { alive = false; };
  }, []);
  const eqBandCount = Math.max(eqBands.length, eqFreqs.length, 1);
  const eqBandLabels = Array.from({ length: eqBandCount }, (_, i) => {
    const f = eqFreqs[i];
    if (!f) return EQ_BAND_LABELS[i] ?? `#${num(i + 1)}`;
    return f >= 1000 ? `${num(Math.round(f / 100) / 10)}k` : num(Math.round(f));
  });
  const [bassBoost, setBassBoost] = useState(false);
  const [reverbPreset, setReverbPreset] = useState<'none' | 'smallroom' | 'mediumhall' | 'largehall'>('none');
  const [audioRoute, setAudioRoute] = useState<{ route: 'bluetooth' | 'wired' | 'speaker'; name: string; isCarLikely?: boolean }>({
    route: 'speaker',
    name: m.audioPhoneSpeaker,
  });
  const carSwipeXRef = useRef<number | null>(null);

  useEffect(() => {
    const jm = (NativeModules as {
      KanzheMedia?: {
        getAudioRoute?: () => Promise<{ route: AudioRouteType; name: string; isCarLikely?: boolean } | null>;
        setEqualizerBands?: (b: number[]) => void;
        setBassBoost?: (s: number) => void;
        setReverbPreset?: (p: string) => void;
        setKeepScreenOn?: (on: boolean) => void;
      };
    }).KanzheMedia;

    const applyRouteProfile = (route: AudioRouteType, isCar = false) => {
      void getRouteAudioProfile(route).then((prof) => {
        // A car kit is never allowed to inherit a bass-heavy profile: keep the
        // sound flat unless the listener changes it by hand while connected.
        const safe = isCar
          ? { eqPreset: 'flat' as EqPresetKey, eqBands: [0, 0, 0, 0, 0], bassBoost: false, reverb: 'none' as ReverbPresetKey }
          : prof;
        setEqPreset(safe.eqPreset);
        setEqBands(safe.eqBands);
        setBassBoost(safe.bassBoost);
        setReverbPreset(safe.reverb);
        jm?.setEqualizerBands?.(safe.eqBands);
        jm?.setBassBoost?.(safe.bassBoost ? 700 : 0);
        jm?.setReverbPreset?.(safe.reverb);
      });
    };

    void jm?.getAudioRoute?.().then((info) => {
      if (info) {
        setAudioRoute(info);
        applyRouteProfile(info.route, Boolean(info.isCarLikely));
      }
    }).catch(() => { });

    const sub = DeviceEventEmitter.addListener('kanzheAudioRoute', (info: { route?: AudioRouteType; name?: string; isCarLikely?: boolean } | null) => {
      if (!info?.route) return;
      setAudioRoute({ route: info.route, name: info.name ?? mRef.current.audioSpeaker, isCarLikely: info.isCarLikely });
      // Only auto-apply a stored profile outside the car; driving stays flat
      // and predictable whatever was saved for Bluetooth earlier.
      if (!info.isCarLikely) applyRouteProfile(info.route, false);
      else {
        setEqPreset('flat');
        setEqBands([0, 0, 0, 0, 0]);
        setBassBoost(false);
        setReverbPreset('none');
        jm?.setEqualizerBands?.([0, 0, 0, 0, 0]);
        jm?.setBassBoost?.(0);
        jm?.setReverbPreset?.('none');
      }
      if (info.isCarLikely && getAppSettings().autoCarMode) setCarMode(true);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const jm = (NativeModules as { KanzheMedia?: { setKeepScreenOn?: (on: boolean) => void } }).KanzheMedia;
    jm?.setKeepScreenOn?.(visible && carMode);
    return () => { jm?.setKeepScreenOn?.(false); };
  }, [visible, carMode]);

  // Closing the player always leaves the driving screen behind.
  useEffect(() => {
    if (!visible) setCarMode(false);
  }, [visible]);

  const persistActiveRouteAudio = (
    nextPreset: EqPresetKey,
    nextBands: number[],
    nextBass: boolean,
    nextReverb: ReverbPresetKey,
  ) => {
    void saveRouteAudioProfile(audioRoute.route, {
      eqPreset: nextPreset,
      eqBands: nextBands,
      bassBoost: nextBass,
      reverb: nextReverb,
    });
  };
  const [comments, setComments] = useState<TimedComment[]>([]);
  const [commentInput, setCommentInput] = useState('');
  const [lyricsText, setLyricsText] = useState<string | null>(null);
  const [translatedLines, setTranslatedLines] = useState<string[] | null>(null);
  const [showTranslation, setShowTranslation] = useState(false);
  const [loadingLyrics, setLoadingLyrics] = useState(false);
  const showLyrics = panelMode === 'lyrics';

  // The callbacks are re-created inline by the parent on every render. Keeping
  // them in the dependency list restarted the countdown each time, so the sleep
  // timer could never fire; a ref keeps the latest function without re-arming.
  const sleepCbRef = useRef({ onSetVolume, onSleepDuck, onSleepRestore });
  sleepCbRef.current = { onSetVolume, onSleepDuck, onSleepRestore };
  useEffect(() => {
    const { onSetVolume, onSleepDuck, onSleepRestore } = sleepCbRef.current;
    if (sleepMinutes <= 0) {
      void audioSleepTimer(0);
      if (hadSleepRef.current) {
        hadSleepRef.current = false;
        // Restore the level the listener had before the timer; forcing 1 permanently
        // raised their volume after any sleep-timer use.
        if (onSleepRestore) onSleepRestore();
        else onSetVolume?.(1);
      }
      return;
    }
    hadSleepRef.current = true;
    const totalMs = sleepMinutes * 60 * 1000;
    // The native service owns the real deadline so sleep fires with the screen
    // off or the React runtime suspended; JS keeps only the volume fade.
    void audioSleepTimer(totalMs);
    const fadeStartMs = Math.max(0, totalMs - 15_000);
    const fadeTimers: ReturnType<typeof setTimeout>[] = [];
    const steps = [0.75, 0.5, 0.28, 0.12, 0.04];
    steps.forEach((vol, i) => {
      fadeTimers.push(setTimeout(() => {
        if (onSleepDuck) onSleepDuck(vol);
        else onSetVolume?.(vol);
      }, fadeStartMs + i * 3000));
    });
    const endTimer = setTimeout(() => {
      engine.pause();
      hadSleepRef.current = false;
      if (onSleepRestore) onSleepRestore();
      else onSetVolume?.(1);
      setSleepMinutes(0);
    }, totalMs);
    return () => {
      void audioSleepTimer(0);
      fadeTimers.forEach(clearTimeout);
      clearTimeout(endTimer);
    };
  }, [sleepMinutes, engine]);

  useEffect(() => {
    if (!visible || !track.id) return;
    let active = true;
    setLyricsText(null);
    setTranslatedLines(null);
    setShowTranslation(false);
    setDownloadDone(false);
    setComments([]);
    if (!isCatalogTrack) {
      setLoadingLyrics(false);
      setPanelMode('art');
      return () => { active = false; };
    }
    setLoadingLyrics(true);

    fetch(apiUrl(`/api/v1/tracks/${encodeURIComponent(track.id)}/lyrics`), { headers: authHeaders() })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (active) setLyricsText(data?.syncedLyrics ?? null); })
      .catch(() => { })
      .finally(() => { if (active) setLoadingLyrics(false); });

    fetch(apiUrl(`/api/v1/tracks/${encodeURIComponent(track.id)}/comments`))
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { comments?: TimedComment[] } | null) => {
        if (active && Array.isArray(data?.comments)) setComments(data.comments);
      })
      .catch(() => { });

    return () => { active = false; };
  }, [visible, track.id, isCatalogTrack, authHeaders]);

  const cues = useMemo<LrcLine[]>(() => (lyricsText ? parseLrc(lyricsText) : []), [lyricsText]);

  // "Lyrics on cover art": the current synced line floats over the artwork while
  // the art panel is the one on screen. The setting is read through a
  // subscription so flipping it in Settings lands here without a reopen.
  const [lyricsOnCover, setLyricsOnCover] = useState(getAppSettings().showLyricsOnCover);
  useEffect(
    () => subscribeAppSettings(() => setLyricsOnCover(getAppSettings().showLyricsOnCover)),
    [],
  );
  const handleNext = () => {
    if (onNext) onNext();
    else { engine.next(); engine.play(); }
  };
  const handlePrev = () => {
    if (onPrev) onPrev();
    else { engine.prev(); engine.play(); }
  };

  const nextRepeatMode = (current: RepeatMode): RepeatMode => {
    if (current === 'off') return 'all';
    if (current === 'all') return 'one';
    return 'off';
  };

  const repeatLabel = (mode: RepeatMode): string => {
    if (mode === 'all') return m.repeatAllLabel;
    if (mode === 'one') return m.repeatOneLabel;
    return m.repeatOffLabel;
  };

  const toggleRate = () => {
    const nextIdx = (rateIndex + 1) % PLAYBACK_RATES.length;
    setRateIndex(nextIdx);
    onSetRate?.(PLAYBACK_RATES[nextIdx]);
  };

  async function postTimedComment() {
    if (!isCatalogTrack) return;
    const body = commentInput.trim();
    if (!body) return;
    const atSeconds = Math.max(0, Math.floor(position.getSnapshot().positionMs / 1000));
    try {
      const res = await fetch(apiUrl(`/api/v1/tracks/${encodeURIComponent(track.id)}/comments`), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ body, atSeconds }),
      });
      if (res.ok) {
        const d = (await res.json()) as { comment?: TimedComment };
        if (d.comment) setComments((prev) => [d.comment!, ...prev]);
        setCommentInput('');
      } else {
        onAnnounce?.(m.commentFailed);
      }
    } catch {
      onAnnounce?.(m.networkError);
    }
  }

  async function toggleTranslateLyrics() {
    if (!isCatalogTrack) return;
    if (showTranslation) { setShowTranslation(false); return; }
    if (translatedLines) { setShowTranslation(true); return; }
    const requestedId = track.id;
    try {
      const res = await fetch(apiUrl(`/api/v1/tracks/${encodeURIComponent(requestedId)}/lyrics/translate`), {
        headers: authHeaders(),
      });
      if (trackIdRef.current !== requestedId) return;
      if (res.ok) {
        const d = (await res.json()) as { lines?: string[]; translations?: string[] };
        const arr = d.lines ?? d.translations;
        if (Array.isArray(arr) && arr.some(Boolean)) {
          setTranslatedLines(arr);
          setShowTranslation(true);
        } else {
          onAnnounce?.(m.translationMissing);
        }
      } else {
        onAnnounce?.(m.translationFailed);
      }
    } catch {
      onAnnounce?.(m.translationError);
    }
  }

  async function addCurrentToPlaylist(playlistId: string, playlistName: string) {
    if (!isCatalogTrack) return;
    try {
      const res = await fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(playlistId)}/items`), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ trackId: track.id }),
      });
      setPlaylistStatus(res.ok ? formatAppString(m.addedToPlaylistNamed, { name: playlistName }) : m.addToPlaylistFailed);
      if (res.ok) {
        if (playlistTimerRef.current) clearTimeout(playlistTimerRef.current);
        playlistTimerRef.current = setTimeout(() => { setShowPlaylistPicker(false); setPlaylistStatus(''); }, 900);
      }
    } catch {
      setPlaylistStatus(m.networkErrorShort);
    }
  }

  const setBandValue = (idx: number, value: number) => {
    // Pad to the device's band count first: a 5-entry saved profile on a device
    // with more bands must never leave the extra bands unreachable.
    const base = Array.from({ length: eqBandCount }, (_, i) => eqBands[i] ?? 0);
    const next = base.map((v, i) => (i === idx ? Math.max(-1, Math.min(1, Number(value.toFixed(2)))) : v));
    setEqBands(next);
    (NativeModules as { KanzheMedia?: { setEqualizerBands?: (b: number[]) => void } })
      .KanzheMedia?.setEqualizerBands?.(next);
    persistActiveRouteAudio(eqPreset, next, bassBoost, reverbPreset);
  };
  const setBassBoostValue = (next: boolean) => {
    setBassBoost(next);
    (NativeModules as { KanzheMedia?: { setBassBoost?: (s: number) => void } })
      .KanzheMedia?.setBassBoost?.(next ? 700 : 0);
    persistActiveRouteAudio(eqPreset, eqBands, next, reverbPreset);
  };
  const setReverbValue = (next: ReverbPresetKey) => {
    setReverbPreset(next);
    (NativeModules as { KanzheMedia?: { setReverbPreset?: (p: string) => void } })
      .KanzheMedia?.setReverbPreset?.(next);
    persistActiveRouteAudio(eqPreset, eqBands, bassBoost, next);
  };
  const applyEqPreset = (key: EqPresetKey) => {
    const nextBands = EQ_PRESET_BANDS[key];
    setEqPreset(key);
    setEqBands(nextBands);
    (NativeModules as { KanzheMedia?: { setEqualizerPreset?: (p: string) => void } })
      .KanzheMedia?.setEqualizerPreset?.(key);
    persistActiveRouteAudio(key, nextBands, bassBoost, reverbPreset);
  };

  const togglePlay = () => {
    if (playing) { engine.pause(); return; }
    if (onResume) { onResume(); return; }
    engine.play();
  };

  const bandwidthKbps = track.qualityBitrate || 128;
  const posterResolved = resolveCoverUri(coverUri);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={() => {
        // Hardware back leaves the driving screen instead of closing the player.
        if (carMode) setCarMode(false);
        else onClose();
      }}
    >
      <View style={[styles.root, directionStyle(isRTL), { paddingTop: topInset }]}>
        {/* Deterministic per-track ambient stage glow (never the action accent). */}
        <LinearGradient
          pointerEvents="none"
          colors={[withAlpha(stageAmbient, theme.mode === 'light' ? 0.16 : 0.34), theme.bg, theme.bg]}
          locations={[0, 0.46, 1]}
          style={StyleSheet.absoluteFill}
        />
        <View
          pointerEvents="none"
          style={[styles.ambientBlob, { backgroundColor: stageAmbient, opacity: theme.mode === 'light' ? 0.1 : 0.16 }]}
        />

        {copyNotice ? (
          <View
            pointerEvents="none"
            accessibilityLiveRegion="polite"
            style={[styles.copyToast, { flexDirection: rowDir, backgroundColor: theme.card, borderColor: theme.border }]}
          >
            <Ionicons name="checkmark-circle" size={16} color={theme.accent} />
            <Text style={[styles.copyToastText, { color: theme.fg }]}>{m.linkCopied}</Text>
          </View>
        ) : null}
        <View style={styles.content}>
          {carMode ? (
            <>
              {/* Minimal driving header: badge + one exit control only. */}
              <View style={[styles.carHeader, { flexDirection: rowDir }]}>
                <View style={[styles.carBadge, { flexDirection: rowDir }]}>
                  <Ionicons name="car-sport" size={14} color={theme.accentText} />
                  <Text style={styles.carBadgeText}>{m.carMode}</Text>
                </View>
                <Pressable
                  accessibilityLabel={m.exitCarMode}
                  accessibilityRole="button"
                  hitSlop={10}
                  onPress={() => setCarMode(false)}
                  style={styles.carExitBtn}
                >
                  <Ionicons name="exit-outline" size={18} color={theme.accentText} />
                  <Text style={styles.carExitText}>{m.exitCarMode}</Text>
                </Pressable>
              </View>

              <View
                style={styles.carWrap}
                onTouchStart={(e) => { carSwipeXRef.current = e.nativeEvent.pageX; }}
                onTouchEnd={(e) => {
                  const startX = carSwipeXRef.current;
                  carSwipeXRef.current = null;
                  if (startX === null) return;
                  const dx = e.nativeEvent.pageX - startX;
                  if (Math.abs(dx) > 65) {
                    const goNext = isRTL ? dx > 0 : dx < 0;
                    if (goNext) handleNext();
                    else handlePrev();
                  }
                }}
              >
                <View style={styles.carNow}>
                  <View style={styles.carArt}>
                    <CoverArt uri={coverUri} size={Math.min(196, Math.round(winWidth * 0.46))} radius={28} />
                  </View>
                  <Text style={styles.carTitle} numberOfLines={2}>{normalizePersian(track.title)}</Text>
                  <Text style={styles.carArtist} numberOfLines={1}>
                    {normalizePersian(track.artistName)}{track.albumTitle ? ` · ${normalizePersian(track.albumTitle)}` : ''}
                  </Text>
                </View>

                <View style={styles.carProgressWrap}>
                  <CarProgress
                    visible={visible}
                    position={position}
                    fallbackDurationMs={Math.max(0, (track.duration ?? 0) * 1000)}
                    lang={lang}
                    label={m.playbackPosition}
                    accent={theme.accent}
                    trackColor={theme.border}
                    onSeekTo={onSeekTo}
                    styles={styles}
                  />
                </View>

                {/* Physical LTR like the full player: previous left, next right. */}
                <View style={[styles.carControls, { flexDirection: isRTL ? 'row-reverse' : 'row' }]}>
                  <Pressable
                    onPress={handlePrev}
                    style={styles.carBtn}
                    accessibilityRole="button"
                    accessibilityLabel={m.previousA11y}
                  >
                    <Ionicons name="play-skip-back" size={36} color={theme.fg} />
                  </Pressable>
                  <Pressable
                    onPress={togglePlay}
                    style={styles.carPlayBtn}
                    accessibilityRole="button"
                    accessibilityLabel={playing ? m.pauseA11y : m.playA11y}
                  >
                    {playing && isBuffering ? (
                      <ActivityIndicator size="large" color={theme.bg} />
                    ) : (
                      <Ionicons name={playing ? 'pause' : 'play'} size={42} color={theme.bg} />
                    )}
                  </Pressable>
                  <Pressable
                    onPress={handleNext}
                    style={styles.carBtn}
                    accessibilityRole="button"
                    accessibilityLabel={m.nextA11y}
                  >
                    <Ionicons name="play-skip-forward" size={36} color={theme.fg} />
                  </Pressable>
                </View>

                <View style={[styles.carActions, { flexDirection: rowDir }]}>
                  {onToggleLike && (
                    <Pressable onPress={onToggleLike} style={[styles.carPill, liked && styles.carPillOn]}>
                      <Ionicons name={liked ? 'heart' : 'heart-outline'} size={18} color={liked ? theme.accentText : theme.fg} />
                      <Text style={[styles.carPillText, liked && { color: theme.accentText }]}>
                        {liked ? m.unlikeAction : m.likeAction}
                      </Text>
                    </Pressable>
                  )}
                  <Pressable onPress={() => setShowQueueSheet(true)} style={styles.carPill}>
                    <Ionicons name="list-outline" size={18} color={theme.fg} />
                    <Text style={styles.carPillText}>{m.queueTab}</Text>
                  </Pressable>
                </View>
                <Text style={styles.carNote}>{m.carSafeNote}</Text>
              </View>
            </>
          ) : (
            <>
              {/* Top bar: close, source label, car + more */}
              <View style={[styles.header, { flexDirection: rowDir }]}>
                <Pressable
                  accessibilityLabel={m.close}
                  accessibilityRole="button"
                  hitSlop={10}
                  onPress={onClose}
                  style={styles.iconBtn}
                >
                  <Ionicons name="chevron-down" size={22} color={theme.fg} />
                </Pressable>

                <Pressable
                  onPress={() => {
                    if (track.albumTitle && onOpenAlbum) {
                      onOpenAlbum(track.artistName, track.albumTitle);
                      onClose();
                    }
                  }}
                  style={styles.headerCenter}
                >
                  <Text numberOfLines={1} style={styles.headerLabel}>{labelText}</Text>
                </Pressable>

                <View style={[styles.headerActions, { flexDirection: 'row' }]}>
                  <Pressable
                    accessibilityLabel={m.carMode}
                    accessibilityRole="button"
                    hitSlop={8}
                    onPress={() => setCarMode(true)}
                    style={styles.iconBtn}
                  >
                    <Ionicons name="car-sport-outline" size={19} color={theme.fg} />
                  </Pressable>
                  <Pressable
                    accessibilityLabel={m.toolsTab}
                    accessibilityRole="button"
                    hitSlop={8}
                    onPress={() => setShowToolsSheet(true)}
                    style={styles.iconBtn}
                  >
                    <Ionicons name="ellipsis-horizontal" size={19} color={theme.fg} />
                  </Pressable>
                </View>
              </View>

              {panelMode === 'comments' ? (
                <CommentsPanel
                  visible={visible}
                  position={position}
                  lang={lang}
                  m={m}
                  num={num}
                  comments={comments}
                  commentInput={commentInput}
                  onChangeInput={setCommentInput}
                  onPost={() => void postTimedComment()}
                  onClose={() => setPanelMode('art')}
                  onSeekTo={onSeekTo}
                  styles={styles}
                  theme={theme}
                />
              ) : (
                <ScrollView
                  style={styles.stageScroll}
                  contentContainerStyle={styles.stageContent}
                  showsVerticalScrollIndicator={false}
                >
                  {panelMode === 'art' && (
                    <View style={[styles.modeSwitch, { flexDirection: 'row' }]} accessibilityRole="radiogroup" accessibilityLabel={m.playerViewsA11y}>
                      <Pressable
                        accessibilityRole="radio"
                        accessibilityState={{ selected: playerMode === 'cover' }}
                        onPress={() => setPlayerMode('cover')}
                        style={[styles.modeBtn, playerMode === 'cover' && styles.modeBtnOn]}
                      >
                        <Text style={[styles.modeBtnText, playerMode === 'cover' && styles.modeBtnTextOn]}>{m.viewCover}</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="radio"
                        accessibilityState={{ selected: playerMode === 'vinyl' }}
                        onPress={() => setPlayerMode('vinyl')}
                        style={[styles.modeBtn, playerMode === 'vinyl' && styles.modeBtnOn]}
                      >
                        <Ionicons name="disc-outline" size={13} color={playerMode === 'vinyl' ? theme.fg : theme.muted} />
                        <Text style={[styles.modeBtnText, playerMode === 'vinyl' && styles.modeBtnTextOn]}>{m.viewVinyl}</Text>
                      </Pressable>
                    </View>
                  )}

                  {panelMode === 'art' && (
                    <>
                      <View style={styles.stage} {...artPanResponder.panHandlers}>
                        {playerMode === 'cover' ? (
                          <View style={[styles.sleeve, { width: artSize, height: artSize }]}>
                            <CoverArt uri={coverUri} size={artSize} radius={22} />
                            <CoverLyricOverlay
                              visible={visible}
                              enabled={lyricsOnCover}
                              position={position}
                              cues={cues}
                              styles={styles}
                            />
                            <View style={[styles.sleeveTag, { flexDirection: rowDir }]}>
                              <Text style={styles.sleeveTagText}>KANZHE · {num(bandwidthKbps)} KBPS</Text>
                              {track.releaseYear ? <Text style={styles.sleeveTagYear}>{num(track.releaseYear)}</Text> : null}
                            </View>
                          </View>
                        ) : (
                          <View style={[styles.turntable, { width: artSize + 12, height: artSize + 12 }]}>
                            <Animated.View
                              style={[
                                styles.disc,
                                {
                                  width: artSize,
                                  height: artSize,
                                  borderRadius: artSize / 2,
                                  transform: [{ rotate: reduceMotion ? '0deg' : spinDeg }],
                                },
                              ]}
                            >
                              {[0.9, 0.78, 0.66, 0.54].map((ratio) => (
                                <View
                                  key={ratio}
                                  pointerEvents="none"
                                  style={[
                                    styles.groove,
                                    {
                                      width: artSize * ratio,
                                      height: artSize * ratio,
                                      borderRadius: (artSize * ratio) / 2,
                                    },
                                  ]}
                                />
                              ))}
                              <View
                                style={[
                                  styles.vinylLabel,
                                  {
                                    width: artSize * 0.4,
                                    height: artSize * 0.4,
                                    borderRadius: artSize * 0.2,
                                  },
                                ]}
                              >
                                <CoverArt uri={coverUri} size={Math.round(artSize * 0.4)} radius={Math.round(artSize * 0.2)} />
                              </View>
                              <View style={[styles.spindle, { backgroundColor: theme.bg }]} />
                            </Animated.View>
                            {/* Tonearm pivots from the physical top-right corner. RN swaps
                                plain left/right under RTL, so pick the logical edge that
                                resolves to the right side in either language. */}
                            <View pointerEvents="none" style={[styles.tonearmMount, isRTL ? { start: 4 } : { end: 4 }]}>
                              <View style={[styles.tonearmPlate, { backgroundColor: theme.card, borderColor: theme.border }]} />
                              <Animated.View style={[styles.tonearmArm, { transform: [{ rotate: armRotate }] }]}>
                                <View style={[styles.tonearmRod, { height: armLength, backgroundColor: theme.muted }]}>
                                  <View style={[styles.tonearmHead, { backgroundColor: theme.muted }]} />
                                  <View style={[styles.tonearmTip, { backgroundColor: theme.accent }]} />
                                </View>
                                <View style={[styles.tonearmPivot, { backgroundColor: theme.fg, borderColor: theme.card }]} />
                              </Animated.View>
                            </View>
                          </View>
                        )}
                      </View>

                      {((playing && isBuffering) || PLAYBACK_RATES[rateIndex] !== 1) && (
                        <View style={[styles.statusPillsRow, { flexDirection: rowDir }]}>
                          {playing && isBuffering && (
                            <View style={styles.statusChip}>
                              <ActivityIndicator size={11} color={theme.accent} />
                              <Text style={styles.statusChipText}>{m.preparingStream}</Text>
                            </View>
                          )}
                          {PLAYBACK_RATES[rateIndex] !== 1 && (
                            <Pressable onPress={toggleRate} style={styles.statusChip}>
                              <Text style={styles.statusChipText}>{num(PLAYBACK_RATES[rateIndex])}x</Text>
                            </Pressable>
                          )}
                        </View>
                      )}

                      <View style={[styles.titleRow, { flexDirection: rowDir }]}>
                        <View style={styles.titleMain}>
                          <Text style={[styles.trackTitle, { textAlign: dynAlign }]} numberOfLines={2}>
                            {normalizePersian(track.title)}
                          </Text>
                          <View style={[styles.creditRow, { flexDirection: rowDir }]}>
                            {splitCreditLine(track.artistName).map((name, index, all) => (
                              <React.Fragment key={`credit-${index}`}>
                                <Pressable hitSlop={8} onPress={() => { onOpenArtist?.(name, null); onClose(); }}>
                                  <Text style={[styles.artistName, { textAlign: dynAlign }]} numberOfLines={1}>
                                    {normalizePersian(name)}
                                  </Text>
                                </Pressable>
                                {index < all.length - 1 ? <Text style={styles.artistName}>{m.creditSeparator}</Text> : null}
                              </React.Fragment>
                            ))}
                            {track.albumTitle ? (
                              <>
                                <Text style={styles.creditDot}>·</Text>
                                <Pressable
                                  hitSlop={8}
                                  disabled={!onOpenAlbum}
                                  onPress={() => {
                                    onOpenAlbum?.(track.artistName, track.albumTitle!);
                                    onClose();
                                  }}
                                >
                                  <Text style={[styles.trackSub, { textAlign: dynAlign }]} numberOfLines={1}>
                                    {normalizePersian(track.albumTitle)}
                                  </Text>
                                </Pressable>
                              </>
                            ) : null}
                          </View>
                        </View>
                        {onToggleLike && (
                          <Pressable
                            onPress={onToggleLike}
                            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                            style={styles.heartBtn}
                            accessibilityRole="button"
                            accessibilityLabel={lang === 'fa' ? (liked ? m.unlikeAction : m.likeAction) : liked ? m.unlikeAction : m.likeAction}
                          >
                            <Ionicons name={liked ? 'heart' : 'heart-outline'} size={22} color={liked ? theme.accentText : theme.fg} />
                          </Pressable>
                        )}
                      </View>
                    </>
                  )}

                  {panelMode === 'lyrics' && (
                    <LyricsPanel
                      visible={visible}
                      position={position}
                      m={m}
                      cues={cues}
                      lyricsText={lyricsText}
                      translatedLines={translatedLines}
                      showTranslation={showTranslation}
                      loading={loadingLyrics}
                      onToggleTranslate={() => void toggleTranslateLyrics()}
                      onClose={() => setPanelMode('art')}
                      onOpenPoster={(lineText) => setPosterLine(lineText)}
                      styles={styles}
                      theme={theme}
                    />
                  )}
                </ScrollView>
              )}

              {/* Bottom transport block: waveform, transport, tools, quality */}
              <View style={styles.bottomBlock}>
                <PlaybackProgress
                  visible={visible}
                  position={position}
                  fallbackDurationMs={Math.max(0, (track.duration ?? 0) * 1000)}
                  measureKey={`0-${panelMode}`}
                  seed={`${track.id}:${track.title}`}
                  lang={lang}
                  m={m}
                  num={num}
                  sleepMinutes={sleepMinutes}
                  stopAfterTrack={stopAfterTrack}
                  onSeekTo={onSeekTo}
                  styles={styles}
                  theme={theme}
                />

                {/* LTR audio transport: prev left, play centre, next right. */}
                <View style={[styles.controlsRow, { flexDirection: 'row' }]}>
                  {track.id.startsWith('pod-') ? (
                    <Pressable
                      accessibilityLabel={m.previousA11y}
                      accessibilityRole="button"
                      onPress={() => onSeekTo(Math.max(0, position.getSnapshot().positionMs - 15_000))}
                      style={styles.secondaryIcon}
                    >
                      <Ionicons name="play-back-outline" size={22} color={theme.fg} />
                    </Pressable>
                  ) : (
                    <Pressable
                      accessibilityLabel={m.shuffleA11y}
                      accessibilityRole="button"
                      onPress={() => engine.toggleShuffle()}
                      style={styles.secondaryIcon}
                    >
                      <Ionicons name="shuffle" size={22} color={shuffle ? theme.accentText : theme.muted} />
                    </Pressable>
                  )}
                  <Pressable accessibilityLabel={isRTL ? m.nextA11y : m.previousA11y} accessibilityRole="button" onPress={isRTL ? handleNext : handlePrev} style={styles.transportBtn}>
                    <Ionicons name={isRTL ? 'play-skip-forward' : 'play-skip-back'} size={30} color={theme.fg} />
                  </Pressable>
                  <Pressable
                    accessibilityLabel={playing ? m.pauseA11y : m.playA11y}
                    accessibilityRole="button"
                    accessibilityState={{ selected: playing }}
                    onPress={togglePlay}
                    style={styles.playBtn}
                  >
                    {playing && isBuffering ? (
                      <ActivityIndicator size="large" color={theme.bg} />
                    ) : (
                      <Ionicons name={playing ? 'pause' : 'play'} size={32} color={theme.bg} />
                    )}
                  </Pressable>
                  <Pressable accessibilityLabel={isRTL ? m.previousA11y : m.nextA11y} accessibilityRole="button" onPress={isRTL ? handlePrev : handleNext} style={styles.transportBtn}>
                    <Ionicons name={isRTL ? 'play-skip-back' : 'play-skip-forward'} size={30} color={theme.fg} />
                  </Pressable>
                  {track.id.startsWith('pod-') ? (
                    <Pressable
                      accessibilityLabel={m.nextA11y}
                      accessibilityRole="button"
                      onPress={() => {
                        const snap = position.getSnapshot();
                        const dur = snap.durationMs > 0 ? snap.durationMs : Math.max(0, (track.duration ?? 0) * 1000);
                        onSeekTo(Math.min(dur, snap.positionMs + 30_000));
                      }}
                      style={styles.secondaryIcon}
                    >
                      <Ionicons name="play-forward-outline" size={22} color={theme.fg} />
                    </Pressable>
                  ) : (
                    <Pressable accessibilityLabel={repeatLabel(repeat)} accessibilityRole="button" onPress={() => engine.setRepeat(nextRepeatMode(repeat))} style={styles.secondaryIcon}>
                      <Ionicons name={repeat === 'one' ? 'repeat-outline' : 'repeat'} size={22} color={repeat !== 'off' ? theme.accentText : theme.muted} />
                    </Pressable>
                  )}
                </View>

                <View style={[styles.toolsRow, { flexDirection: rowDir }]}>
                  {isCatalogTrack && (
                    <Pressable
                      accessibilityLabel={m.lyricsTab}
                      accessibilityRole="button"
                      onPress={() => setPanelMode((mMode) => (mMode === 'lyrics' ? 'art' : 'lyrics'))}
                      style={styles.toolBtn}
                    >
                      <Ionicons name="document-text-outline" size={20} color={showLyrics ? theme.accentText : theme.fg} />
                      <Text style={[styles.toolLabel, showLyrics && { color: theme.accentText }]}>{m.toolLyricsShort}</Text>
                    </Pressable>
                  )}
                  <Pressable accessibilityLabel={m.queueTab} accessibilityRole="button" onPress={() => setShowQueueSheet(true)} style={styles.toolBtn}>
                    <Ionicons name="list-outline" size={20} color={theme.fg} />
                    <Text style={styles.toolLabel}>{m.toolQueueShort}</Text>
                  </Pressable>
                  <Pressable accessibilityLabel={m.eqStudioTitle} accessibilityRole="button" onPress={() => setShowEqSheet(true)} style={styles.toolBtn}>
                    <Ionicons name="options-outline" size={20} color={theme.fg} />
                    <Text style={styles.toolLabel}>{m.toolEqShort}</Text>
                  </Pressable>
                  <Pressable accessibilityLabel={m.devicesTitle} accessibilityRole="button" onPress={() => setShowDevicesSheet(true)} style={styles.toolBtn}>
                    <Ionicons name="volume-medium-outline" size={20} color={theme.fg} />
                    <Text style={styles.toolLabel}>{m.toolOutputShort}</Text>
                  </Pressable>
                  <Pressable accessibilityLabel={m.sleepTimer} accessibilityRole="button" onPress={() => setShowTimerSheet(true)} style={styles.toolBtn}>
                    <Ionicons name="moon-outline" size={20} color={sleepMinutes > 0 ? theme.accentText : theme.fg} />
                    <Text style={[styles.toolLabel, sleepMinutes > 0 && { color: theme.accentText }]}>{m.toolTimerShort}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityLabel={m.storyCard}
                    accessibilityRole="button"
                    onPress={() => { setShareLyricOverride(undefined); setShowShareCard(true); }}
                    style={styles.toolBtn}
                  >
                    <Ionicons name="share-social-outline" size={20} color={theme.fg} />
                    <Text style={styles.toolLabel}>{m.toolShareShort}</Text>
                  </Pressable>
                </View>

                <View style={[styles.qualityRow, { flexDirection: rowDir }]}>
                  <Pressable onPress={() => setShowDevicesSheet(true)} style={[styles.qualityPill, styles.qualityPillOn]}>
                    <Ionicons
                      name={audioRoute.route === 'bluetooth' ? 'bluetooth' : audioRoute.route === 'wired' ? 'headset-outline' : 'phone-portrait-outline'}
                      size={12}
                      color={theme.accentText}
                    />
                    <Text style={[styles.qualityPillText, { color: theme.accentText }]} numberOfLines={1}>
                      {audioRoute.route === 'speaker' ? m.deviceThisPhone : audioRoute.name}
                    </Text>
                  </Pressable>
                  <View style={styles.qualityPill}>
                    <Ionicons name="volume-medium-outline" size={12} color={theme.muted} />
                    <Text style={styles.qualityPillText}>{num(bandwidthKbps)} kbps</Text>
                  </View>
                  <View style={styles.qualityPill}>
                    <Ionicons name="checkmark-circle-outline" size={12} color={theme.muted} />
                    <Text style={styles.qualityPillText}>
                      {track.streamUrl.startsWith('file://') ? m.qualityOffline : m.qualityStudio}
                    </Text>
                  </View>
                </View>
              </View>
            </>
          )}
        </View>

        {/* ── Tools sheet: every power action in one place ── */}
        <Modal visible={showToolsSheet} animationType="slide" transparent onRequestClose={() => setShowToolsSheet(false)}>
          <Pressable style={styles.sheetBackdrop} onPress={() => setShowToolsSheet(false)}>
            <Pressable onPress={() => {}} style={[styles.toolsSheet, directionStyle(isRTL)]}>
              <View style={styles.sheetGrip} />
              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 16 }}>
                <Text style={styles.toolsTitle}>{m.toolsTitle}</Text>
                <View style={[styles.toolsGrid, { flexDirection: rowDir }]}>
                  <Pressable onPress={() => { setCarMode((c) => !c); setShowToolsSheet(false); }} style={styles.toolTile}>
                    <Ionicons name="car-sport-outline" size={20} color={carMode ? theme.accentText : theme.fg} />
                    <Text style={styles.toolText}>{m.carMode}</Text>
                  </Pressable>
                  {isCatalogTrack && (
                    <Pressable onPress={() => { setPanelMode('comments'); setShowToolsSheet(false); }} style={styles.toolTile}>
                      <Ionicons name="chatbubble-ellipses-outline" size={20} color={theme.fg} />
                      <Text style={styles.toolText}>{m.commentsTitle} ({num(comments.length)})</Text>
                    </Pressable>
                  )}
                  <Pressable onPress={() => { setShowToolsSheet(false); setShowTimerSheet(true); }} style={styles.toolTile}>
                    <Ionicons name="moon-outline" size={20} color={sleepMinutes > 0 ? theme.accentText : theme.fg} />
                    <Text style={styles.toolText}>{sleepMinutes > 0 ? `${num(sleepMinutes)} ${m.minutesUnit}` : m.sleepTimer}</Text>
                  </Pressable>
                  <Pressable onPress={() => { onToggleStopAfterTrack?.(); setShowToolsSheet(false); }} style={styles.toolTile}>
                    <Ionicons name="stop-circle-outline" size={20} color={stopAfterTrack ? theme.accentText : theme.fg} />
                    <Text style={styles.toolText}>{m.stopAfterTrackTool}</Text>
                  </Pressable>
                  <Pressable onPress={toggleRate} style={styles.toolTile}>
                    <Ionicons name="speedometer-outline" size={20} color={rateIndex > 0 ? theme.accentText : theme.fg} />
                    <Text style={styles.toolText}>{m.speedLabel} {num(PLAYBACK_RATES[rateIndex])}x</Text>
                  </Pressable>
                  <Pressable onPress={() => { setShowToolsSheet(false); setShareLyricOverride(undefined); setShowShareCard(true); }} style={styles.toolTile}>
                    <Ionicons name="share-social-outline" size={20} color={theme.accentText} />
                    <Text style={styles.toolText}>{m.storyCard}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      setShowToolsSheet(false);
                      const title = `${normalizePersian(track.title)} — ${normalizePersian(track.artistName)}`;
                      void (async () => {
                        const safeName = `${track.artistName}-${track.title}`
                          .replace(/[\\/:*?"<>|]/g, '_')
                          .slice(0, 80);
                        const idPart = track.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 6) || 'track';
                        if (track.id.startsWith('dl-') || track.streamUrl.startsWith('file://')) {
                          await shareDirectDownload(track.streamUrl, title);
                          return;
                        }
                        const local = (await listDirectDownloads()).find(
                          (f) => f.filename.startsWith(`${safeName}-${idPart}`),
                        );
                        if (local) {
                          await shareDirectDownload(local.uri, title);
                          return;
                        }
                        await shareTrack(track, { fa: lang === 'fa' });
                      })();
                    }}
                    style={styles.toolTile}
                  >
                    <Ionicons name="share-social-outline" size={20} color={theme.accentText} />
                    <Text style={styles.toolText}>{m.shareLink}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      setShowToolsSheet(false);
                      void copyText(trackWebUrl(track)).then((ok) => {
                        onAnnounce?.(ok ? m.linkCopied : m.networkErrorShort);
                        if (!ok) return;
                        setCopyNotice(true);
                        if (copyNoticeRef.current) clearTimeout(copyNoticeRef.current);
                        copyNoticeRef.current = setTimeout(() => setCopyNotice(false), 2200);
                      });
                    }}
                    style={styles.toolTile}
                    accessibilityLabel={m.copyLink}
                  >
                    <Ionicons name="link-outline" size={20} color={theme.fg} />
                    <Text style={styles.toolText}>{m.copyLink}</Text>
                  </Pressable>
                  {canDirectDownload && (
                    <Pressable
                      disabled={downloadingDirect}
                      onPress={() => {
                        setDownloadingDirect(true);
                        void downloadTrackDirect(track, authHeaders())
                          .then((uri) => {
                            setDownloadDone(true);
                            onAnnounce?.(`${m.downloaded} · ${uri.split('/').pop() ?? ''}`);
                          })
                          .catch((e: unknown) => {
                            console.info('[download] failed', String(e));
                            onAnnounce?.(formatAppString(m.downloadFailed, { detail: String((e as Error)?.message ?? e).slice(0, 60) }));
                          })
                          .finally(() => setDownloadingDirect(false));
                      }}
                      style={styles.toolTile}
                    >
                      <Ionicons name={downloadDone ? 'checkmark-done' : 'download-outline'} size={20} color={downloadDone ? theme.accentText : theme.fg} />
                      <Text style={styles.toolText}>{downloadDone ? m.downloaded : m.directDownload}</Text>
                    </Pressable>
                  )}
                  {isCatalogTrack && playlists.length > 0 && (
                    <Pressable onPress={() => { setShowToolsSheet(false); setShowPlaylistPicker(true); }} style={styles.toolTile}>
                      <Ionicons name="add-circle-outline" size={20} color={theme.accentText} />
                      <Text style={styles.toolText}>{m.addToPlaylist}</Text>
                    </Pressable>
                  )}
                  {inRoom && isCatalogTrack && onAddToRoom && (
                    <Pressable onPress={() => { setShowToolsSheet(false); onAddToRoom(track.id); }} style={styles.toolTile}>
                      <Ionicons name="people-outline" size={20} color={theme.accentText} />
                      <Text style={styles.toolText}>{m.addToRoomQueue}</Text>
                    </Pressable>
                  )}
                  {track.albumTitle && (
                    <Pressable onPress={() => { setShowToolsSheet(false); onOpenAlbum?.(track.artistName, track.albumTitle!); onClose(); }} style={styles.toolTile}>
                      <Ionicons name="disc-outline" size={20} color={theme.fg} />
                      <Text style={styles.toolText}>{m.albumPage}</Text>
                    </Pressable>
                  )}
                  {isCatalogTrack && (
                    <Pressable
                      onPress={() => {
                        setShowToolsSheet(false);
                        void fetch(apiUrl(`/api/v1/tracks/${encodeURIComponent(track.id)}/radio?limit=20`))
                          .then((r) => (r.ok ? r.json() : null))
                          .then((d: { tracks?: Track[] } | null) => {
                            if (d?.tracks?.length) {
                              engine.setQueue([track, ...d.tracks], 0);
                              engine.play();
                            } else {
                              onAnnounce?.(m.noSimilarTracks);
                            }
                          })
                          .catch(() => onAnnounce?.(m.radioLoadFailed));
                      }}
                      style={styles.toolTile}
                    >
                      <Ionicons name="radio-outline" size={20} color={theme.accentText} />
                      <Text style={styles.toolText}>{m.trackRadio}</Text>
                    </Pressable>
                  )}
                </View>
                <View style={{ flexDirection: 'row', direction: 'ltr', justifyContent: 'center', gap: 16 }}>
                  <Pressable onPress={() => onSeekBy(-SKIP_SECONDS)} style={styles.miniPill}>
                    <Ionicons name="play-back-outline" size={14} color={theme.fg} />
                    <Text style={styles.miniPillText}>-{num(SKIP_SECONDS)} {m.secondsUnit}</Text>
                  </Pressable>
                  <Pressable onPress={() => onSeekBy(SKIP_SECONDS)} style={styles.miniPill}>
                    <Text style={styles.miniPillText}>+{num(SKIP_SECONDS)} {m.secondsUnit}</Text>
                    <Ionicons name="play-forward-outline" size={14} color={theme.fg} />
                  </Pressable>
                </View>
                <View style={{ flexDirection: rowDir, justifyContent: 'space-between', alignItems: 'center' }}>
                  <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 5 }}>
                    <Ionicons
                      name={audioRoute.route === 'bluetooth' ? 'bluetooth' : audioRoute.route === 'wired' ? 'headset-outline' : 'volume-high-outline'}
                      size={14}
                      color={theme.accentText}
                    />
                    <Text style={[typeStyle(TYPE.micro), { color: theme.muted }]}>{audioRoute.name}</Text>
                  </View>
                  <Text style={[typeStyle(TYPE.micro), { color: theme.muted }]}>
                    {m.quality}: {num(bandwidthKbps)} kbps
                  </Text>
                </View>
              </ScrollView>
            </Pressable>
          </Pressable>
        </Modal>

        {/* ── Studio EQ sheet ── */}
        <Modal visible={showEqSheet} animationType="slide" transparent onRequestClose={() => setShowEqSheet(false)}>
          <Pressable style={styles.sheetBackdrop} onPress={() => setShowEqSheet(false)}>
            <Pressable onPress={() => {}} style={[styles.sheetCard, directionStyle(isRTL)]}>
              <View style={styles.sheetGrip} />
              <View style={[styles.sheetHead, { flexDirection: rowDir }]}>
                <View style={[styles.sheetTitleRow, { flexDirection: rowDir }]}>
                  <Ionicons name="options-outline" size={18} color={theme.accentText} />
                  <Text style={styles.sheetTitle}>{m.eqStudioTitle}</Text>
                </View>
                <Pressable accessibilityLabel={m.close} accessibilityRole="button" hitSlop={10} onPress={() => setShowEqSheet(false)} style={styles.sheetClose}>
                  <Ionicons name="close" size={20} color={theme.muted} />
                </Pressable>
              </View>
              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 14 }}>
                <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                  {([
                    { key: 'flat', label: m.eqFlat },
                    { key: 'pop', label: m.eqPop },
                    { key: 'bass', label: m.eqBass },
                    { key: 'vocal', label: m.eqVocal },
                    { key: 'classic', label: m.eqClassic },
                  ] as const).map((eq) => (
                    <Pressable
                      key={eq.key}
                      onPress={() => applyEqPreset(eq.key)}
                      style={[styles.chip, eqPreset === eq.key && styles.chipOn]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: eqPreset === eq.key }}
                    >
                      <Text style={[styles.chipText, eqPreset === eq.key && styles.chipTextOn]}>{eq.label}</Text>
                    </Pressable>
                  ))}
                </View>

                {/* Bar scope: the current curve, drawn as plain Views (no SVG runtime). */}
                <View style={styles.eqScope} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                  <View style={styles.eqScopeZero} />
                  <View style={[styles.eqScopeBars, { flexDirection: 'row' }]}>
                    {Array.from({ length: eqBandCount }, (_, idx) => {
                      const v = eqBands[idx] ?? 0;
                      const h = Math.max(6, Math.round(((v + 1) / 2) * 56));
                      return (
                        <View key={idx} style={styles.eqScopeCol}>
                          <View style={styles.eqScopeHalf}>
                            {v >= 0 ? (
                              <View style={[styles.eqScopeBarUp, { height: h, backgroundColor: theme.accentText }]} />
                            ) : null}
                          </View>
                          <View style={[styles.eqScopeHalf, { justifyContent: 'flex-start' }]}>
                            {v < 0 ? (
                              <View style={[styles.eqScopeBarDown, { height: h, backgroundColor: theme.accent }]} />
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                  <View style={[styles.eqScopeLabels, { flexDirection: 'row' }]}>
                    <Text style={styles.eqScopeLabel}>+{num(12)} dB</Text>
                    <Text style={styles.eqScopeLabel}>{num(0)}</Text>
                    <Text style={styles.eqScopeLabel}>−{num(12)} dB</Text>
                  </View>
                </View>

                <View style={[styles.eqFaders, { flexDirection: 'row' }]}>
                  {eqBandLabels.map((label, idx) => (
                    <Fader
                      key={`${label}-${idx}`}
                      label={label}
                      value={eqBands[idx] ?? 0}
                      a11yLabel={formatAppString(m.eqFaderA11y, { label })}
                      num={num}
                      theme={theme}
                      styles={styles}
                      onChange={(next) => setBandValue(idx, next)}
                    />
                  ))}
                </View>

                <View style={[styles.eqExtras, { flexDirection: rowDir }]}>
                  <Pressable
                    onPress={() => setBassBoostValue(!bassBoost)}
                    style={[styles.eqPill, bassBoost && styles.eqPillOn]}
                    accessibilityRole="switch"
                    accessibilityState={{ checked: bassBoost }}
                  >
                    <Ionicons name="volume-high-outline" size={15} color={bassBoost ? theme.accentText : theme.fg} />
                    <Text style={[styles.eqPillText, bassBoost && { color: theme.accentText }]}>{m.eqFxBass}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setReverbValue(reverbPreset === 'none' ? 'mediumhall' : 'none')}
                    style={[styles.eqPill, reverbPreset !== 'none' && styles.eqPillOn]}
                    accessibilityRole="switch"
                    accessibilityState={{ checked: reverbPreset !== 'none' }}
                  >
                    <Ionicons name="headset-outline" size={15} color={reverbPreset !== 'none' ? theme.accentText : theme.fg} />
                    <Text style={[styles.eqPillText, reverbPreset !== 'none' && { color: theme.accentText }]}>{m.eqFxSpatial}</Text>
                  </Pressable>
                </View>

                <View style={{ gap: 8 }}>
                  <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: dynAlign }]}>{m.eqSpatialTitle}</Text>
                  <View style={[styles.chipRow, { flexDirection: rowDir }]}>
                    {([
                      { key: 'none', label: m.reverbNone },
                      { key: 'smallroom', label: m.reverbSmall },
                      { key: 'mediumhall', label: m.reverbMedium },
                      { key: 'largehall', label: m.reverbLarge },
                    ] as const).map((rev) => (
                      <Pressable
                        key={rev.key}
                        onPress={() => setReverbValue(rev.key)}
                        style={[styles.chip, reverbPreset === rev.key && styles.chipOn]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: reverbPreset === rev.key }}
                      >
                        <Text style={[styles.chipText, reverbPreset === rev.key && styles.chipTextOn]}>{rev.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                  {!(NativeModules as { KanzheMedia?: { setEqualizerBands?: unknown } }).KanzheMedia?.setEqualizerBands ? (
                    <Text style={[typeStyle(TYPE.micro), { color: theme.muted, textAlign: dynAlign }]}>
                      {m.hardwareEqNote}
                    </Text>
                  ) : null}
                </View>
              </ScrollView>
            </Pressable>
          </Pressable>
        </Modal>

        {/* ── Output / devices sheet (real route + volume only) ── */}
        <Modal visible={showDevicesSheet} animationType="slide" transparent onRequestClose={() => setShowDevicesSheet(false)}>
          <Pressable style={styles.sheetBackdrop} onPress={() => setShowDevicesSheet(false)}>
            <Pressable onPress={() => {}} style={[styles.sheetCard, directionStyle(isRTL)]}>
              <View style={styles.sheetGrip} />
              <View style={[styles.sheetHead, { flexDirection: rowDir }]}>
                <View style={[styles.sheetTitleRow, { flexDirection: rowDir }]}>
                  <Ionicons name="volume-medium-outline" size={18} color={theme.accentText} />
                  <Text style={styles.sheetTitle}>{m.devicesTitle}</Text>
                </View>
                <Pressable accessibilityLabel={m.close} accessibilityRole="button" hitSlop={10} onPress={() => setShowDevicesSheet(false)} style={styles.sheetClose}>
                  <Ionicons name="close" size={20} color={theme.muted} />
                </Pressable>
              </View>
              <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: dynAlign, marginBottom: 10 }]}>{m.devicesHint}</Text>
              <View style={{ gap: 8 }}>
                {([
                  { key: 'speaker' as const, icon: 'phone-portrait-outline' as const, title: m.deviceThisPhone, sub: m.deviceInternalSpeaker },
                  {
                    key: 'bluetooth' as const,
                    icon: 'bluetooth' as const,
                    title: audioRoute.route === 'bluetooth' ? audioRoute.name : m.deviceBluetooth,
                    sub: m.deviceBluetooth,
                  },
                  {
                    key: 'wired' as const,
                    icon: 'headset-outline' as const,
                    title: audioRoute.route === 'wired' ? audioRoute.name : m.deviceWired,
                    sub: m.deviceWired,
                  },
                ]).map((dev) => {
                  const active = audioRoute.route === dev.key;
                  return (
                    <Pressable
                      key={dev.key}
                      onPress={() => {
                        if (!active) onAnnounce?.(m.deviceSwitchHint);
                      }}
                      style={[styles.devRow, { flexDirection: rowDir }, active && styles.devRowOn]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={`${dev.title} · ${active ? m.deviceActiveHint : m.deviceSwitchHint}`}
                    >
                      <View style={[styles.devIco, active && { backgroundColor: theme.accentSoft }]}>
                        <Ionicons name={dev.icon} size={19} color={active ? theme.accentText : theme.muted} />
                      </View>
                      <View style={styles.devMain}>
                        <Text style={[styles.devTitle, { textAlign: dynAlign }]} numberOfLines={1}>{dev.title}</Text>
                        <Text style={[styles.devSub, { textAlign: dynAlign }]} numberOfLines={1}>
                          {active ? dev.sub : m.deviceSwitchHint}
                        </Text>
                      </View>
                      {active ? (
                        <EqualizerBars playing={playing} size={14} color={theme.accentText} />
                      ) : (
                        <Ionicons name="chevron-back" size={14} color={theme.muted} />
                      )}
                    </Pressable>
                  );
                })}
              </View>
              <View style={[styles.volRow, { flexDirection: rowDir }]}>
                <Ionicons name="volume-low-outline" size={16} color={theme.muted} />
                <VolumeSlider
                  value={volume}
                  trackColor={theme.border}
                  fillColor={theme.accent}
                  thumbColor={theme.fg}
                  label={m.deviceVolume}
                  onChange={(v) => { setVolume(v); onSetVolume?.(v); }}
                />
                <Text style={styles.volPct}>{num(Math.round(volume * 100))}٪</Text>
              </View>
            </Pressable>
          </Pressable>
        </Modal>

        {/* ── Sleep timer sheet ── */}
        <Modal visible={showTimerSheet} animationType="slide" transparent onRequestClose={() => setShowTimerSheet(false)}>
          <Pressable style={styles.sheetBackdrop} onPress={() => setShowTimerSheet(false)}>
            <Pressable onPress={() => {}} style={[styles.sheetCard, directionStyle(isRTL)]}>
              <View style={styles.sheetGrip} />
              <View style={[styles.sheetHead, { flexDirection: rowDir }]}>
                <View style={[styles.sheetTitleRow, { flexDirection: rowDir }]}>
                  <Ionicons name="moon-outline" size={18} color={theme.accentText} />
                  <Text style={styles.sheetTitle}>{m.sleepTimer}</Text>
                </View>
                <Pressable accessibilityLabel={m.close} accessibilityRole="button" hitSlop={10} onPress={() => setShowTimerSheet(false)} style={styles.sheetClose}>
                  <Ionicons name="close" size={20} color={theme.muted} />
                </Pressable>
              </View>
              <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: dynAlign, marginBottom: 12 }]}>{m.timerHint}</Text>
              <View style={[styles.timerGrid, { flexDirection: rowDir }]}>
                {TIMER_OPTIONS.map((mins) => {
                  const on = sleepMinutes === mins;
                  return (
                    <Pressable
                      key={mins}
                      onPress={() => setSleepMinutes(mins)}
                      style={[styles.timerOpt, on && styles.timerOptOn]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                    >
                      <Text style={[styles.timerOptText, on && { color: theme.accentText }]}>
                        {mins === 60 ? `${num(1)} ${m.hourUnit}` : `${num(mins)} ${m.minutesUnit}`}
                      </Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  onPress={() => setSleepMinutes(0)}
                  style={[styles.timerOpt, sleepMinutes === 0 && styles.timerOptOn]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: sleepMinutes === 0 }}
                >
                  <Text style={[styles.timerOptText, sleepMinutes === 0 && { color: theme.accentText }]}>{m.timerOff}</Text>
                </Pressable>
              </View>
              <Pressable onPress={() => setShowTimerSheet(false)} style={[styles.sheetPrimary, { flexDirection: rowDir }]}>
                <Text style={styles.sheetPrimaryText}>{m.timerConfirm}</Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>

        {/* ── Poster lyric card ── */}
        <Modal visible={posterLine !== null} animationType="fade" transparent onRequestClose={() => setPosterLine(null)}>
          <View style={[styles.posterBackdrop, directionStyle(isRTL)]}>
            <View style={styles.posterCard}>
              {posterResolved ? (
                <Image source={{ uri: posterResolved }} style={StyleSheet.absoluteFill} resizeMode="cover" />
              ) : (
                <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.card, alignItems: 'center', justifyContent: 'center' }]}>
                  <BrandMark size={84} color={theme.accentText} />
                </View>
              )}
              <LinearGradient
                pointerEvents="none"
                colors={['rgba(0,0,0,0.25)', 'rgba(0,0,0,0.55)', 'rgba(0,0,0,0.9)']}
                locations={[0, 0.45, 1]}
                style={StyleSheet.absoluteFill}
              />
              <Pressable
                accessibilityLabel={m.close}
                accessibilityRole="button"
                hitSlop={10}
                onPress={() => setPosterLine(null)}
                style={styles.posterClose}
              >
                <Ionicons name="close" size={20} color="#ffffff" />
              </Pressable>
              <View style={styles.posterBody}>
                <View style={[styles.posterBrandRow, { flexDirection: rowDir }]}>
                  <BrandMark size={18} color={theme.onOverlay} />
                  <Text style={styles.posterBrandText}>{m.posterBrand}</Text>
                </View>
                <Text style={styles.posterQuote}>{posterLine}</Text>
                <View style={styles.posterMeta}>
                  <Text style={styles.posterTitle} numberOfLines={1}>{normalizePersian(track.title)}</Text>
                  <Text style={styles.posterArtist} numberOfLines={1}>
                    {normalizePersian(track.artistName)}{track.albumTitle ? ` · ${normalizePersian(track.albumTitle)}` : ''}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    const line = posterLine ?? undefined;
                    setPosterLine(null);
                    setShareLyricOverride(line);
                    setShowShareCard(true);
                  }}
                  style={[styles.posterShareBtn, { flexDirection: rowDir }]}
                >
                  <Ionicons name="share-social-outline" size={18} color={theme.bg} />
                  <Text style={styles.posterShareText}>{m.posterShare}</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </Modal>

        <QueueSheetModal visible={showQueueSheet} engine={engine} trackById={trackById} onClose={() => setShowQueueSheet(false)} />
        <ShareCardLayer
          visible={showShareCard}
          track={track}
          coverUri={coverUri ?? undefined}
          cues={cues}
          position={position}
          overrideLyricLine={shareLyricOverride}
          onClose={() => setShowShareCard(false)}
        />

        <Modal visible={showPlaylistPicker} animationType="fade" transparent onRequestClose={() => setShowPlaylistPicker(false)}>
          <View style={styles.pickerBackdrop}>
            <View style={[styles.pickerCard, directionStyle(isRTL)]}>
              <View style={styles.cardHeaderRow}>
                <Text style={styles.cardHeading}>{m.addToPlaylist}</Text>
                <Pressable
                  onPress={() => setShowPlaylistPicker(false)}
                  accessibilityRole="button"
                  accessibilityLabel={m.close}
                  hitSlop={10}
                >
                  <Ionicons name="close" size={20} color={theme.muted} />
                </Pressable>
              </View>
              {playlistStatus ? <Text style={styles.pickerStatus}>{playlistStatus}</Text> : null}
              {playlists.map((p) => (
                <Pressable key={p.id} onPress={() => void addCurrentToPlaylist(p.id, p.name)} style={styles.pickerRow}>
                  <Text style={styles.pickerName}>{normalizePersian(p.name)}</Text>
                  <Ionicons name="add" size={18} color={theme.accentText} />
                </Pressable>
              ))}
            </View>
          </View>
        </Modal>
      </View>
    </Modal>
  );
}

export const NowPlayingModal = React.memo(NowPlayingModalComponent);

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse', alignStart: 'left' | 'right') => StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: theme.bg,
  },
  ambientBlob: {
    position: 'absolute',
    top: -120,
    alignSelf: 'center',
    width: 380,
    height: 380,
    borderRadius: 190,
  },
  content: {
    flex: 1,
    paddingHorizontal: SPACE.lg,
    paddingTop: SPACE.sm,
    paddingBottom: SPACE.md,
    gap: SPACE.sm,
  },
  header: { alignItems: 'center', justifyContent: 'space-between', gap: SPACE.sm },
  headerCenter: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: SPACE.xs, minHeight: TOUCH_TARGET },
  headerLabel: { fontSize: 11.5, fontWeight: '600', color: theme.muted, textAlign: 'center' },
  headerActions: { alignItems: 'center', gap: SPACE.xs },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeSwitch: {
    alignSelf: 'center',
    alignItems: 'center',
    gap: 2,
    padding: 3,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  modeBtn: {
    minHeight: 32,
    minWidth: 72,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  modeBtnOn: { backgroundColor: theme.surfaceElevated, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border },
  modeBtnText: { fontSize: 11.5, fontWeight: '600', color: theme.muted },
  modeBtnTextOn: { color: theme.fg },
  stageScroll: { flex: 1 },
  stageContent: { gap: SPACE.md, paddingBottom: SPACE.sm, flexGrow: 1 },
  stage: { alignItems: 'center', justifyContent: 'center' },
  sleeve: {
    borderRadius: 22,
    overflow: 'hidden',
    backgroundColor: theme.card,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 14 },
    elevation: 12,
  },
  sleeveTag: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 10,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  sleeveTagText: { fontSize: 9.5, fontWeight: '700', color: '#ffffff', letterSpacing: 0.6 },
  sleeveTagYear: { fontSize: 10, fontWeight: '600', color: 'rgba(255,255,255,0.82)', fontVariant: ['tabular-nums'] },
  turntable: { alignItems: 'center', justifyContent: 'center' },
  disc: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.card,
    borderWidth: 6,
    borderColor: theme.bg,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 12 },
    elevation: 12,
  },
  groove: {
    position: 'absolute',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  vinylLabel: { overflow: 'hidden', borderWidth: 2, borderColor: theme.border },
  spindle: { position: 'absolute', width: 8, height: 8, borderRadius: 4 },
  // Zero-size mount at the pivot: rotating it rotates the rod around the pivot itself,
  // with no transformOrigin keyword to be mirrored by the layout direction.
  tonearmMount: { position: 'absolute', top: 10, width: 0, height: 0 },
  tonearmPlate: { position: 'absolute', top: -13, left: -13, width: 26, height: 26, borderRadius: 13, borderWidth: 1 },
  tonearmArm: { position: 'absolute', top: 0, left: 0, width: 0, height: 0 },
  tonearmRod: { position: 'absolute', top: -2, left: -2, width: 4, borderRadius: 2 },
  tonearmHead: { position: 'absolute', bottom: -3, left: -7, width: 14, height: 22, borderRadius: 4 },
  tonearmTip: { position: 'absolute', bottom: 2, left: -5, width: 10, height: 3, borderRadius: 1.5 },
  tonearmPivot: { position: 'absolute', top: -8, left: -8, width: 16, height: 16, borderRadius: 8, borderWidth: 2 },
  statusPillsRow: { flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: SPACE.sm },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.xs,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    minHeight: 30,
  },
  statusChipText: { ...typeStyle(TYPE.micro), color: theme.muted },
  titleRow: { alignItems: 'center', gap: SPACE.sm, width: '100%' },
  titleMain: { flex: 1, minWidth: 0, alignItems: 'flex-start' },
  trackTitle: { fontSize: 21, lineHeight: 28, fontWeight: '800', color: theme.fg, fontFamily: FONT.black },
  creditRow: { flexWrap: 'wrap', alignItems: 'center', marginTop: 3, columnGap: 2, rowGap: 2 },
  artistName: { fontSize: 12.5, fontWeight: '600', color: theme.accentText, fontFamily: FONT.semi, marginTop: 0 },
  creditDot: { fontSize: 12.5, color: theme.muted, fontFamily: FONT.semi, marginHorizontal: 6 },
  trackSub: { fontSize: 12, color: theme.muted, fontFamily: FONT.regular },
  heartBtn: {
    width: 44,
    height: 44,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Lyrics panel (in-page under the artwork, or full panel mode)
  lyricsPanel: {
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    borderRadius: 18,
    padding: SPACE.md,
    gap: 6,
  },
  lyricsPanelFull: { flex: 1, minHeight: 260 },
  lyricsHead: { alignItems: 'center', justifyContent: 'space-between', gap: SPACE.sm, marginBottom: 4 },
  lyricsHint: { flex: 1, fontSize: 11, color: theme.muted, textAlign: alignStart },
  lyricsHeading: { fontSize: 15, fontWeight: '700', color: theme.fg, textAlign: alignStart, fontFamily: FONT.bold },
  lyricLine: {
    fontSize: 15,
    lineHeight: 26,
    color: theme.muted,
    textAlign: 'center',
    paddingVertical: 4,
    paddingHorizontal: SPACE.sm,
    borderRadius: 10,
    fontFamily: FONT.medium,
  },
  lyricLineActive: {
    color: theme.fg,
    fontWeight: '800',
    fontFamily: FONT.black,
    backgroundColor: theme.accentSoft,
  },
  lyricsActiveLine: { ...typeStyle(TYPE.heading), color: theme.fg, textAlign: 'center' },
  translatedLine: { ...typeStyle(TYPE.caption), color: theme.accentText, textAlign: 'center' },
  lyricsSkeleton: { gap: 10, paddingVertical: 8 },
  lyricsSkeletonBar: { height: 14, borderRadius: 7, backgroundColor: theme.border },
  emptyText: { ...typeStyle(TYPE.body), color: theme.muted, textAlign: 'center', marginTop: SPACE.lg, marginBottom: SPACE.lg },
  bottomBlock: { gap: SPACE.sm },
  // Waveform scrubber
  waveformWrap: { gap: 2 },
  dragPillWrap: { alignItems: 'center' },
  dragPill: {
    paddingHorizontal: SPACE.md,
    paddingVertical: 2,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.accentSoft,
    borderWidth: 1,
    borderColor: theme.accent,
  },
  dragPillText: { fontSize: 10.5, color: theme.accentText, fontVariant: ['tabular-nums'] },
  waveformHit: { height: 48, justifyContent: 'center' },
  waveformBars: { alignItems: 'center', gap: 2, height: 40 },
  waveBar: { flex: 1, borderRadius: 2, minWidth: 2 },
  timesRow: { alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 2 },
  timeText: { fontSize: 11, color: theme.muted, fontVariant: ['tabular-nums'], fontFamily: FONT.medium },
  timeTextActive: { color: theme.accentText, fontFamily: FONT.bold },
  sleepBadge: { ...typeStyle(TYPE.micro), color: theme.accentText },
  controlsRow: { alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 2, direction: 'ltr' },
  secondaryIcon: {
    width: 44,
    height: 44,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transportBtn: {
    width: 52,
    height: 52,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBtn: {
    width: 70,
    height: 70,
    borderRadius: 35,
    backgroundColor: theme.fg,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  toolsRow: { alignItems: 'flex-start', justifyContent: 'space-between', paddingHorizontal: 2 },
  toolBtn: {
    minWidth: 44,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 2,
  },
  toolLabel: { fontSize: 10, color: theme.muted, fontFamily: FONT.medium, textAlign: 'center' },
  qualityRow: { alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: 6 },
  qualityPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    maxWidth: '48%',
  },
  qualityPillOn: { backgroundColor: theme.accentSoft, borderColor: theme.accent },
  qualityPillText: { fontSize: 10.5, color: theme.muted, fontWeight: '600', fontFamily: FONT.semi },
  // Car mode
  carHeader: { alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  carProgressWrap: { width: '100%', paddingHorizontal: 4 },
  carBadge: {
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.accentSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.accent,
  },
  carBadgeText: { fontSize: 11.5, fontWeight: '700', color: theme.accentText, fontFamily: FONT.bold },
  carExitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.accentSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.accent,
  },
  carExitText: { fontSize: 12, fontWeight: '700', color: theme.accentText, fontFamily: FONT.bold },
  carWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: SPACE.lg, paddingVertical: SPACE.sm },
  carNow: { alignItems: 'center', gap: 8 },
  carArt: {
    borderRadius: 28,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 12 },
    elevation: 12,
    marginBottom: SPACE.sm,
  },
  carTitle: { fontSize: 30, lineHeight: 38, fontWeight: '800', color: theme.fg, textAlign: 'center', fontFamily: FONT.black },
  carArtist: { fontSize: 15, fontWeight: '600', color: theme.accentText, textAlign: 'center', fontFamily: FONT.semi },
  carProgressTrack: { width: '100%', height: 6, borderRadius: 3, overflow: 'hidden' },
  carProgressFill: { height: 6, borderRadius: 3 },
  carProgressHit: { width: '100%', height: 44, justifyContent: 'center' },
  carProgressTimes: { width: '100%', alignItems: 'center', justifyContent: 'space-between', marginTop: 2, paddingHorizontal: 2 },
  carTimeText: { fontSize: 12.5, color: theme.muted, fontVariant: ['tabular-nums'], fontFamily: FONT.medium },
  carControls: { alignItems: 'center', justifyContent: 'center', gap: SPACE.xxl },
  carBtn: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  carPlayBtn: {
    width: 92,
    height: 92,
    borderRadius: 46,
    backgroundColor: theme.fg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  carActions: { alignItems: 'center', justifyContent: 'center', gap: SPACE.sm, flexWrap: 'wrap' },
  carPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  carPillOn: { backgroundColor: theme.accentSoft, borderColor: theme.accent },
  carPillText: { fontSize: 12.5, fontWeight: '600', color: theme.fg, fontFamily: FONT.semi },
  carNote: { fontSize: 11.5, color: theme.muted, textAlign: 'center' },
  // Sheets
  sheetBackdrop: { flex: 1, backgroundColor: theme.overlay, justifyContent: 'flex-end' },
  sheetCard: {
    backgroundColor: theme.card,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    paddingHorizontal: SPACE.lg,
    paddingTop: SPACE.sm,
    paddingBottom: SPACE.xl,
    maxHeight: '88%',
  },
  toolsSheet: {
    backgroundColor: theme.card,
    borderTopLeftRadius: RADIUS.xl,
    borderTopRightRadius: RADIUS.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    padding: SPACE.xl,
    maxHeight: '82%',
  },
  sheetGrip: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: theme.border, marginBottom: SPACE.sm },
  sheetHead: { alignItems: 'center', justifyContent: 'space-between', marginBottom: SPACE.sm },
  sheetTitleRow: { alignItems: 'center', gap: SPACE.sm, flex: 1, minWidth: 0 },
  sheetTitle: { fontSize: 16, fontWeight: '700', color: theme.fg, fontFamily: FONT.bold },
  sheetClose: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  chipRow: { flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  chip: {
    minHeight: 34,
    paddingHorizontal: 13,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipOn: { backgroundColor: theme.accentSoft, borderColor: theme.accent },
  chipText: { fontSize: 11.5, fontWeight: '600', color: theme.muted, fontFamily: FONT.semi },
  chipTextOn: { color: theme.accentText },
  // Studio EQ
  eqScope: {
    height: 112,
    borderRadius: RADIUS.lg,
    backgroundColor: theme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    justifyContent: 'center',
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  eqScopeZero: {
    position: 'absolute',
    left: SPACE.md,
    right: SPACE.md,
    top: '50%',
    height: StyleSheet.hairlineWidth,
    backgroundColor: theme.border,
  },
  eqScopeBars: { flex: 1, alignItems: 'stretch', justifyContent: 'center', gap: 6 },
  eqScopeCol: { flex: 1, alignItems: 'center' },
  eqScopeHalf: { flex: 1, width: 6, alignItems: 'center', justifyContent: 'flex-end' },
  eqScopeBarUp: { width: 6, borderRadius: 3, marginBottom: 0 },
  eqScopeBarDown: { width: 6, borderRadius: 3, marginTop: 0 },
  eqScopeLabels: { position: 'absolute', top: 4, left: SPACE.md, right: SPACE.md, justifyContent: 'space-between', direction: 'ltr' },
  eqScopeLabel: { fontSize: 8.5, color: theme.muted, fontVariant: ['tabular-nums'] },
  eqFaders: { alignItems: 'flex-end', justifyContent: 'space-around', gap: 4 },
  eqFader: { flex: 1, alignItems: 'center', gap: 6 },
  eqFaderVal: { fontSize: 11, fontWeight: '700', color: theme.accentText, fontVariant: ['tabular-nums'], fontFamily: FONT.bold },
  eqFaderLabel: { fontSize: 10.5, color: theme.muted, fontVariant: ['tabular-nums'] },
  faderHit: { width: 44, height: 124, alignItems: 'center', justifyContent: 'center' },
  faderRail: { width: 4, height: 100, borderRadius: 2 },
  faderThumb: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 3,
    borderColor: theme.bg,
  },
  eqExtras: { alignItems: 'center', justifyContent: 'center', gap: SPACE.sm, flexWrap: 'wrap' },
  eqPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  eqPillOn: { backgroundColor: theme.accentSoft, borderColor: theme.accent },
  eqPillText: { fontSize: 11.5, fontWeight: '600', color: theme.fg, fontFamily: FONT.semi },
  // Devices
  devRow: {
    alignItems: 'center',
    gap: SPACE.sm,
    paddingHorizontal: SPACE.sm,
    paddingVertical: SPACE.sm,
    minHeight: 58,
    borderRadius: 14,
    backgroundColor: theme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  devRowOn: { backgroundColor: theme.accentSoft, borderColor: theme.accent },
  devIco: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: theme.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  devMain: { flex: 1, minWidth: 0 },
  devTitle: { fontSize: 13, fontWeight: '700', color: theme.fg, fontFamily: FONT.semi },
  devSub: { fontSize: 10.5, color: theme.muted, marginTop: 2 },
  volRow: { alignItems: 'center', gap: SPACE.sm, marginTop: SPACE.md },
  volPct: { fontSize: 12, fontWeight: '700', color: theme.fg, minWidth: 38, textAlign: 'center', fontVariant: ['tabular-nums'], fontFamily: FONT.bold },
  // Timer
  timerGrid: { flexWrap: 'wrap', gap: SPACE.sm, marginBottom: SPACE.md },
  timerOpt: {
    width: '31%',
    minHeight: 48,
    borderRadius: 14,
    backgroundColor: theme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timerOptOn: { backgroundColor: theme.accentSoft, borderColor: theme.accent },
  timerOptText: { fontSize: 12.5, fontWeight: '600', color: theme.fg, fontFamily: FONT.semi },
  sheetPrimary: {
    minHeight: 50,
    borderRadius: 16,
    backgroundColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetPrimaryText: { fontSize: 14, fontWeight: '700', color: theme.onAccent, fontFamily: FONT.bold },
  // Poster lyric card
  posterBackdrop: { flex: 1, backgroundColor: theme.overlay, padding: SPACE.xl, justifyContent: 'center' },
  posterCard: {
    flex: 1,
    maxHeight: 640,
    borderRadius: 26,
    overflow: 'hidden',
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  posterClose: {
    position: 'absolute',
    top: 12,
    right: 12,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(0,0,0,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  posterBody: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    padding: SPACE.xl,
    gap: SPACE.md,
  },
  posterBrandRow: { alignItems: 'center', gap: 8 },
  posterBrandText: { fontSize: 11.5, fontWeight: '600', color: 'rgba(255,255,255,0.86)', letterSpacing: 0.2 },
  posterQuote: {
    fontSize: 26,
    lineHeight: 38,
    fontWeight: '800',
    color: '#ffffff',
    textAlign: 'center',
    fontFamily: FONT.black,
  },
  posterMeta: { alignItems: 'center', gap: 2 },
  posterTitle: { fontSize: 14, fontWeight: '700', color: '#ffffff', fontFamily: FONT.bold },
  posterArtist: { fontSize: 11.5, color: 'rgba(255,255,255,0.78)' },
  posterShareBtn: {
    minHeight: 50,
    borderRadius: 16,
    backgroundColor: theme.fg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: SPACE.xs,
  },
  posterShareText: { fontSize: 13.5, fontWeight: '700', color: theme.bg, fontFamily: FONT.bold },
  // Content panels
  glassCard: {
    flex: 1,
    marginVertical: SPACE.md,
    padding: SPACE.lg,
    borderRadius: RADIUS.lg,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  cardHeaderRow: {
    flexDirection: rowDir,
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: SPACE.sm,
  },
  cardHeading: { ...typeStyle(TYPE.bodyStrong), color: theme.fg },
  miniPill: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.surfaceElevated,
    minHeight: 40,
  },
  miniPillOn: { backgroundColor: theme.accent },
  miniPillText: { ...typeStyle(TYPE.micro), color: theme.fg },
  // Floating lyric line over the artwork
  coverLyricWrap: {
    position: 'absolute',
    left: SPACE.md,
    right: SPACE.md,
    bottom: 42,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    backgroundColor: 'rgba(0,0,0,0.58)',
  },
  coverLyricText: { ...typeStyle(TYPE.bodyStrong), color: theme.onOverlay, textAlign: 'center' },
  toolsTitle: { ...typeStyle(TYPE.heading), color: theme.fg, textAlign: 'center' },
  toolsGrid: { flexDirection: rowDir, flexWrap: 'wrap', gap: SPACE.sm },
  copyToast: {
    position: 'absolute',
    top: 68,
    alignSelf: 'center',
    zIndex: 30,
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: 1,
    elevation: 6,
  },
  copyToastText: { fontSize: 13, fontWeight: '600' },
  toolTile: {
    width: '31%',
    backgroundColor: theme.surfaceElevated,
    borderRadius: RADIUS.md,
    paddingVertical: SPACE.md,
    paddingHorizontal: SPACE.sm,
    minHeight: TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.xs,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  toolText: { ...typeStyle(TYPE.micro), color: theme.fg, textAlign: 'center' },
  commentInputRow: { flexDirection: rowDir, gap: SPACE.sm, marginBottom: SPACE.sm },
  commentInput: {
    flex: 1,
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    minHeight: 44,
    color: theme.fg,
    ...typeStyle(TYPE.body),
    textAlign: alignStart,
  },
  commentSendBtn: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    borderRadius: RADIUS.sm,
    backgroundColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  commentRow: {
    flexDirection: rowDir,
    alignItems: 'flex-start',
    gap: SPACE.sm,
    paddingVertical: SPACE.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
  },
  commentTime: { ...typeStyle(TYPE.mono), color: theme.accentText, minWidth: 42, textAlign: 'center' },
  commentAuthor: { ...typeStyle(TYPE.micro), color: theme.muted, textAlign: alignStart },
  commentBody: { ...typeStyle(TYPE.body), color: theme.fg, textAlign: alignStart, marginTop: SPACE.xxs },
  pickerBackdrop: { flex: 1, backgroundColor: theme.overlay, justifyContent: 'center', padding: SPACE.xl },
  pickerCard: {
    backgroundColor: theme.card,
    borderRadius: RADIUS.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    padding: SPACE.lg,
    gap: SPACE.sm,
  },
  pickerStatus: { ...typeStyle(TYPE.caption), color: theme.accentText, textAlign: alignStart },
  pickerRow: {
    paddingVertical: SPACE.sm,
    paddingHorizontal: SPACE.md,
    minHeight: TOUCH_TARGET,
    borderRadius: RADIUS.sm,
    backgroundColor: theme.surfaceElevated,
    flexDirection: rowDir,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  pickerName: { ...typeStyle(TYPE.bodyStrong), color: theme.fg },
});

type NowPlayingStyles = ReturnType<typeof createStyles>;

/** Deterministic 44-bar waveform scrubber. Audio timelines run LTR. */
const PlaybackProgress = React.memo(function PlaybackProgress({
  visible,
  position,
  fallbackDurationMs,
  measureKey,
  seed,
  lang,
  m,
  num,
  sleepMinutes,
  stopAfterTrack,
  onSeekTo,
  styles,
  theme,
}: {
  visible: boolean;
  position: PositionStore;
  fallbackDurationMs: number;
  measureKey: string;
  seed: string;
  lang: 'fa' | 'en';
  m: AppStrings;
  num: (v: string | number) => string;
  sleepMinutes: number;
  stopAfterTrack: boolean;
  onSeekTo: (positionMs: number) => void;
  styles: NowPlayingStyles;
  theme: Theme;
}) {
  const [clock, setClock] = useState(() => position.getSnapshot());
  useEffect(() => {
    if (!visible) return;
    setClock(position.getSnapshot());
    return position.subscribe(() => setClock(position.getSnapshot()));
  }, [position, visible]);
  const { isRTL } = useAppLang();
  const heights = useMemo(() => waveformHeights(seed), [seed]);
  const totalMs = clock.durationMs > 0 ? clock.durationMs : fallbackDurationMs;
  const progress = totalMs > 0 ? Math.max(0, Math.min(1, clock.positionMs / totalMs)) : 0;
  const barMetricsRef = useRef<{ left: number | null; width: number }>({ left: null, width: 300 });
  const barRef = useRef<View>(null);
  const dragTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [dragMs, setDragMs] = useState<number | null>(null);
  const shownProgress = dragMs !== null && totalMs > 0
    ? Math.max(0, Math.min(1, dragMs / totalMs))
    : progress;
  const shownMs = dragMs ?? clock.positionMs;
  const remainingMs = Math.max(0, totalMs - shownMs);

  const measureBar = () => {
    barRef.current?.measureInWindow((x, _y, w) => {
      if (w > 0) {
        barMetricsRef.current = { left: x, width: w };
      }
    });
  };
  useEffect(() => {
    if (!visible) return;
    const t1 = setTimeout(measureBar, 60);
    const t2 = setTimeout(measureBar, 380);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, measureKey]);
  useEffect(() => () => {
    if (dragTimerRef.current) clearTimeout(dragTimerRef.current);
  }, []);

  const dragOriginRef = useRef<{ startPageX: number; startRatio: number } | null>(null);

  const seekToRatio = (rawRatio: number, commit: boolean) => {
    if (totalMs <= 0) return;
    const ratio = Math.max(0, Math.min(1, rawRatio));
    const ms = Math.round(ratio * totalMs);
    if (!commit) {
      setDragMs(ms);
      return;
    }
    setDragMs(ms);
    onSeekTo(ms);
    // Let the engine report the new position before the preview is released.
    if (dragTimerRef.current) clearTimeout(dragTimerRef.current);
    dragTimerRef.current = setTimeout(() => setDragMs(null), 600);
  };

  /**
   * Anchor on the touch-down point and follow the finger's horizontal travel
   * (`pageX` delta). Reading `locationX` on every move jumps whenever Android
   * reports it against a different target; a pageX delta cannot drift, and a
   * plain tap still lands exactly under the finger.
   */
  // Timeline is drawn from the right in RTL: convert physical (left-based)
  // positions and rightward finger travel into logical progress.
  const logicalRatio = (raw: number) => {
    const clamped = Math.max(0, Math.min(1, raw));
    return isRTL ? 1 - clamped : clamped;
  };
  const logicalDelta = (dx: number, width: number) => (isRTL ? -dx : dx) / width;

  const onBarGrant = (event: { nativeEvent: { pageX: number; locationX: number } }) => {
    measureBar();
    const { left, width } = barMetricsRef.current;
    const trackW = Math.max(1, width);
    const raw = left !== null && width > 0
      ? (event.nativeEvent.pageX - left) / trackW
      : event.nativeEvent.locationX / trackW;
    const startRatio = logicalRatio(raw);
    dragOriginRef.current = { startPageX: event.nativeEvent.pageX, startRatio };
    seekToRatio(startRatio, false);
  };
  const onBarMove = (event: { nativeEvent: { pageX: number } }) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    const trackW = Math.max(1, barMetricsRef.current.width);
    seekToRatio(origin.startRatio + logicalDelta(event.nativeEvent.pageX - origin.startPageX, trackW), false);
  };
  const onBarRelease = (event: { nativeEvent: { pageX: number } }) => {
    const origin = dragOriginRef.current;
    dragOriginRef.current = null;
    if (!origin) return;
    const trackW = Math.max(1, barMetricsRef.current.width);
    seekToRatio(origin.startRatio + logicalDelta(event.nativeEvent.pageX - origin.startPageX, trackW), true);
  };
  const onBarTerminate = () => {
    dragOriginRef.current = null;
    setDragMs(null);
  };

  const filledCount = Math.round(shownProgress * heights.length);

  return (
    <View style={styles.waveformWrap}>
      {dragMs !== null && (
        <View style={styles.dragPillWrap}>
          <View style={styles.dragPill}>
            <Text style={styles.dragPillText}>{formatDuration(Math.floor(dragMs / 1000), lang)}</Text>
          </View>
        </View>
      )}
      <View
        ref={barRef}
        style={styles.waveformHit}
        onLayout={({ nativeEvent }) => {
          barMetricsRef.current.width = nativeEvent.layout.width;
          measureBar();
        }}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={onBarGrant}
        onResponderMove={onBarMove}
        onResponderRelease={onBarRelease}
        onResponderTerminate={onBarTerminate}
        accessibilityRole="adjustable"
        accessibilityLabel={m.playbackPosition}
        accessible
        accessibilityState={{ disabled: totalMs <= 0 }}
        accessibilityActions={totalMs > 0 ? [{ name: 'increment' }, { name: 'decrement' }] : []}
        onAccessibilityAction={({ nativeEvent }) => {
          const seconds = accessibleSeekSeconds(nativeEvent.actionName, shownMs, totalMs);
          if (seconds !== null) { setDragMs(null); onSeekTo(seconds * 1000); }
        }}
        accessibilityValue={{
          min: 0,
          max: Math.round(totalMs / 1000),
          now: Math.round(shownMs / 1000),
        }}
      >
        {/* Plain `row` starts at the inline start edge: on the right in RTL, on
            the left in LTR. The first bar is always the start of the track and
            the filled prefix grows from that same edge the seek math measures
            from, so the colour follows the finger. `direction` styles are
            ignored on Android, so ordering rides the native layout direction. */}
        <View pointerEvents="none" style={[styles.waveformBars, { flexDirection: 'row' }]}>
          {heights.map((h, i) => (
            <View
              key={i}
              style={[
                styles.waveBar,
                {
                  height: Math.round(7 + h * 29),
                  backgroundColor: i < filledCount ? theme.accent : withAlpha(theme.fg, theme.mode === 'light' ? 0.2 : 0.24),
                },
              ]}
            />
          ))}
        </View>
      </View>
      {/* Elapsed sits at the inline start (right in RTL, under the start of
          the timeline); remaining sits at the end. */}
      <View style={[styles.timesRow, { flexDirection: 'row' }]}>
        <Text style={[styles.timeText, dragMs !== null && styles.timeTextActive]}>
          {formatDuration(Math.floor(shownMs / 1000), lang)}
        </Text>
        {(sleepMinutes > 0 || stopAfterTrack) && (
          <Text style={styles.sleepBadge}>
            {stopAfterTrack
              ? m.stopAfterTrackShort
              : formatAppString(m.sleepBadge, { n: num(sleepMinutes) })}
          </Text>
        )}
        <Text style={styles.timeText}>−{formatDuration(Math.ceil(remainingMs / 1000), lang)}</Text>
      </View>
    </View>
  );
});

/** Seekable progress bar used inside the simplified driving screen. */
const CarProgress = React.memo(function CarProgress({
  visible,
  position,
  fallbackDurationMs,
  lang,
  label,
  accent,
  trackColor,
  onSeekTo,
  styles,
}: {
  visible: boolean;
  position: PositionStore;
  fallbackDurationMs: number;
  lang: 'fa' | 'en';
  label: string;
  accent: string;
  trackColor: string;
  onSeekTo: (positionMs: number) => void;
  styles: NowPlayingStyles;
}) {
  const { isRTL } = useAppLang();
  const [clock, setClock] = useState(() => position.getSnapshot());
  useEffect(() => {
    if (!visible) return;
    setClock(position.getSnapshot());
    return position.subscribe(() => setClock(position.getSnapshot()));
  }, [position, visible]);
  const totalMs = clock.durationMs > 0 ? clock.durationMs : fallbackDurationMs;
  const [dragMs, setDragMs] = useState<number | null>(null);
  const barRef = useRef<View>(null);
  const metricsRef = useRef<{ left: number | null; width: number }>({ left: null, width: 300 });
  const dragOriginRef = useRef<{ startPageX: number; startRatio: number } | null>(null);

  const measure = () => {
    barRef.current?.measureInWindow((x, _y, w) => {
      if (w > 0) metricsRef.current = { left: x, width: w };
    });
  };
  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(measure, 80);
    return () => clearTimeout(t);
  }, [visible]);

  // Physical left-to-right coordinate → logical ratio (RTL starts on the right).
  const ratioAt = (pageX: number, locationX: number) => {
    const { left, width } = metricsRef.current;
    const w = Math.max(1, width);
    const raw = Math.max(0, Math.min(1, left !== null && width > 0 ? (pageX - left) / w : locationX / w));
    return isRTL ? 1 - raw : raw;
  };
  const dragDelta = (dx: number, width: number) => (isRTL ? -dx : dx) / width;
  const previewAt = (ratio: number) => {
    if (totalMs > 0) setDragMs(Math.round(ratio * totalMs));
  };

  const shownMs = dragMs ?? clock.positionMs;
  const progress = totalMs > 0 ? Math.max(0, Math.min(1, shownMs / totalMs)) : 0;
  const remainingMs = Math.max(0, totalMs - shownMs);

  return (
    <View style={{ width: '100%' }}>
      <View
        ref={barRef}
        style={styles.carProgressHit}
        onLayout={({ nativeEvent }) => {
          metricsRef.current.width = nativeEvent.layout.width;
          measure();
        }}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(e) => {
          measure();
          const ratio = ratioAt(e.nativeEvent.pageX, e.nativeEvent.locationX);
          dragOriginRef.current = { startPageX: e.nativeEvent.pageX, startRatio: ratio };
          previewAt(ratio);
        }}
        onResponderMove={(e) => {
          const origin = dragOriginRef.current;
          if (!origin) return;
          const w = Math.max(1, metricsRef.current.width);
          previewAt(Math.max(0, Math.min(1, origin.startRatio + dragDelta(e.nativeEvent.pageX - origin.startPageX, w))));
        }}
        onResponderRelease={(e) => {
          const origin = dragOriginRef.current;
          dragOriginRef.current = null;
          if (!origin || totalMs <= 0) { setDragMs(null); return; }
          const w = Math.max(1, metricsRef.current.width);
          const ratio = Math.max(0, Math.min(1, origin.startRatio + dragDelta(e.nativeEvent.pageX - origin.startPageX, w)));
          setDragMs(null);
          onSeekTo(Math.round(ratio * totalMs));
        }}
        onResponderTerminate={() => { dragOriginRef.current = null; setDragMs(null); }}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityState={{ disabled: totalMs <= 0 }}
        accessibilityValue={{ min: 0, max: Math.round(totalMs / 1000), now: Math.round(shownMs / 1000) }}
      >
        {/* Explicit physical anchor: RTL fills from the right edge leftward,
            matching the elapsed-on-right labels and the inverted seek math. */}
        <View
          pointerEvents="none"
          style={{
            width: '100%',
            height: 6,
            borderRadius: 3,
            overflow: 'hidden',
            backgroundColor: trackColor,
            position: 'relative',
          }}
        >
          <View
            style={[
              {
                position: 'absolute',
                top: 0,
                bottom: 0,
                height: '100%',
                borderRadius: 3,
                backgroundColor: accent,
                width: `${progress * 100}%`,
              },
              { start: 0 },
            ]}
          />
        </View>
      </View>
      <View style={[styles.carProgressTimes, { flexDirection: 'row' }]}>
        <Text style={styles.carTimeText}>{formatDuration(Math.floor(shownMs / 1000), lang)}</Text>
        <Text style={styles.carTimeText}>−{formatDuration(Math.ceil(remainingMs / 1000), lang)}</Text>
      </View>
    </View>
  );
});


/** Vertical EQ fader: drag, tap-track or use accessibility actions. */
function Fader({
  label,
  value,
  a11yLabel,
  num,
  theme,
  styles,
  onChange,
}: {
  label: string;
  value: number;
  a11yLabel: string;
  num: (v: string | number) => string;
  theme: Theme;
  styles: NowPlayingStyles;
  onChange: (next: number) => void;
}) {
  const [height, setHeight] = useState(100);
  const thumb = 24;
  const usable = Math.max(1, height - thumb);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const usableRef = useRef(usable);
  const heightRef = useRef(height);
  const startRef = useRef(value);
  const hitRef = useRef<View>(null);
  valueRef.current = value;
  onChangeRef.current = onChange;
  usableRef.current = usable;
  heightRef.current = height;

  const commit = (raw: number) => {
    const clamped = Math.max(-1, Math.min(1, raw));
    onChangeRef.current(Math.round(clamped * 20) / 20);
  };

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        // Touching the rail jumps the fader to that height; dragging then moves
        // relative to where the finger actually landed (dy), never locationY.
        const y = e.nativeEvent.locationY;
        const h = heightRef.current;
        if (Number.isFinite(y) && y >= 0 && y <= h) {
          const bottom = h - y - thumb / 2;
          const next = (bottom / Math.max(1, h - thumb)) * 2 - 1;
          startRef.current = Math.max(-1, Math.min(1, next));
          commit(startRef.current);
        } else {
          startRef.current = valueRef.current;
        }
      },
      onPanResponderMove: (_, g) => {
        commit(startRef.current - (g.dy / usableRef.current) * 2);
      },
    }),
  ).current;

  const signed = value > 0 ? `+${num(Math.round(value * 12))}` : value < 0 ? `−${num(Math.abs(Math.round(value * 12)))}` : num(0);
  const bottom = ((value + 1) / 2) * usable;

  return (
    <View style={styles.eqFader}>
      <Text style={styles.eqFaderVal}>{signed}</Text>
      <View
        ref={hitRef}
        style={styles.faderHit}
        {...responder.panHandlers}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={a11yLabel}
        accessibilityValue={{ min: -12, max: 12, now: Math.round(value * 12) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === 'increment') commit(valueRef.current + 0.25);
          else if (nativeEvent.actionName === 'decrement') commit(valueRef.current - 0.25);
        }}
        onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)}
      >
        <View style={[styles.faderRail, { backgroundColor: withAlpha(theme.fg, 0.16) }]} pointerEvents="none" />
        <View
          pointerEvents="none"
          style={[styles.faderThumb, { bottom, backgroundColor: theme.fg }]}
        />
      </View>
      <Text style={styles.eqFaderLabel}>{label}</Text>
    </View>
  );
}

/** Horizontal volume slider bound to the real player volume. */
function VolumeSlider({
  value,
  trackColor,
  fillColor,
  thumbColor,
  label,
  onChange,
}: {
  value: number;
  trackColor: string;
  fillColor: string;
  thumbColor: string;
  label: string;
  onChange: (next: number) => void;
}) {
  const { isRTL } = useAppLang();
  const rtlRef = useRef(isRTL);
  rtlRef.current = isRTL;
  const [width, setWidth] = useState(200);
  const widthRef = useRef(width);
  const leftRef = useRef<number | null>(null);
  const sliderRef = useRef<View>(null);
  const onChangeRef = useRef(onChange);
  const dragOriginRef = useRef<{ startPageX: number; startRatio: number } | null>(null);
  widthRef.current = width;
  onChangeRef.current = onChange;

  const measure = () => {
    sliderRef.current?.measureInWindow((x, _y, w) => {
      if (w > 0) {
        leftRef.current = x;
        widthRef.current = w;
        setWidth(w);
      }
    });
  };
  useEffect(() => {
    const t = setTimeout(measure, 80);
    return () => clearTimeout(t);
  }, []);

  const setFromRatio = (rawRatio: number) => {
    const ratio = Math.max(0, Math.min(1, rawRatio));
    onChangeRef.current(Math.round(ratio * 100) / 100);
  };

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        // Measure in physical window coordinates: under native RTL both
        // locationX (relative to the touched child) and flex alignment are
        // mirrored, which made the slider jump and only reach 0 at one edge.
        measure();
        const w = Math.max(1, widthRef.current);
        const x = leftRef.current;
        const raw = x !== null ? (e.nativeEvent.pageX - x) / w : e.nativeEvent.locationX / w;
        // The sheet sets direction: rtl, so under native RTL the track paints
        // with zero at the physical right edge (next to the low-volume icon)
        // and mirrors absolute `left` positions. Mirror the touch ratio to
        // match what the user sees under the finger.
        const oriented = rtlRef.current ? 1 - raw : raw;
        const ratio = Math.max(0, Math.min(1, oriented));
        dragOriginRef.current = { startPageX: e.nativeEvent.pageX, startRatio: ratio };
        setFromRatio(ratio);
      },
      onPanResponderMove: (e) => {
        const origin = dragOriginRef.current;
        if (!origin) return;
        const w = Math.max(1, widthRef.current);
        const delta = (e.nativeEvent.pageX - origin.startPageX) / w;
        setFromRatio(origin.startRatio + (rtlRef.current ? -delta : delta));
      },
      onPanResponderRelease: () => { dragOriginRef.current = null; },
      onPanResponderTerminate: () => { dragOriginRef.current = null; },
    }),
  ).current;

  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <View
      ref={sliderRef}
      style={{ flex: 1, height: 44, justifyContent: 'center' }}
      onLayout={({ nativeEvent }) => {
        widthRef.current = nativeEvent.layout.width;
        setWidth(nativeEvent.layout.width);
        measure();
      }}
      {...responder.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: pct }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'increment') onChangeRef.current(Math.min(1, Math.round((value + 0.1) * 100) / 100));
        else if (nativeEvent.actionName === 'decrement') onChangeRef.current(Math.max(0, Math.round((value - 0.1) * 100) / 100));
      }}
    >
      <View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: trackColor, overflow: 'hidden' }}>
        <View
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            width: `${pct}%`,
            borderRadius: 2,
            backgroundColor: fillColor,
          }}
        />
      </View>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: 13,
          left: Math.max(0, Math.min(width - 18, value * (width - 18))),
          width: 18,
          height: 18,
          borderRadius: 9,
          backgroundColor: thumbColor,
        }}
      />
    </View>
  );
}

const LyricsPanel = React.memo(function LyricsPanel({
  visible,
  position,
  m,
  cues,
  lyricsText,
  translatedLines,
  showTranslation,
  loading,
  onToggleTranslate,
  onClose,
  onOpenPoster,
  styles,
  theme,
}: {
  visible: boolean;
  position: PositionStore;
  m: AppStrings;
  cues: LrcLine[];
  lyricsText: string | null;
  translatedLines: string[] | null;
  showTranslation: boolean;
  loading: boolean;
  onToggleTranslate: () => void;
  onClose: () => void;
  onOpenPoster: (line: string) => void;
  styles: NowPlayingStyles;
  theme: Theme;
}) {
  const [pos, setPos] = useState(() => position.getSnapshot());
  useEffect(() => {
    if (!visible) return;
    setPos(position.getSnapshot());
    return position.subscribe(() => setPos(position.getSnapshot()));
  }, [position, visible]);
  const activeIndex = useMemo(() => activeLrcIndex(cues, pos.positionMs / 1000), [cues, pos.positionMs]);

  return (
    <View style={[styles.lyricsPanel, styles.lyricsPanelFull]}>
      <View style={[styles.lyricsHead, { flexDirection: 'row' }]}>
        <Text style={styles.lyricsHint} numberOfLines={2}>{m.lyricsPosterHint}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Pressable
            onPress={onToggleTranslate}
            style={[styles.miniPill, showTranslation && styles.miniPillOn]}
            accessibilityRole="button"
            accessibilityState={{ selected: showTranslation }}
          >
            <Ionicons name="language-outline" size={14} color={showTranslation ? theme.onAccent : theme.accentText} />
            <Text style={[styles.miniPillText, showTranslation && { color: theme.onAccent }]}>{m.translateShort}</Text>
          </Pressable>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={m.close}
            style={styles.sheetClose}
          >
            <Ionicons name="close" size={19} color={theme.muted} />
          </Pressable>
        </View>
      </View>
      {loading ? (
        <View style={styles.lyricsSkeleton} accessible accessibilityLabel={m.lyricsSkeleton}>
          {[0.82, 0.62, 0.74, 0.55, 0.68].map((w, i) => (
            <View key={i} style={[styles.lyricsSkeletonBar, { width: `${Math.round(w * 100)}%` }]} />
          ))}
        </View>
      ) : cues.length > 0 ? (
        cues.map((item, index) => (
          <Pressable
            key={`${index}-${item.at}`}
            onPress={() => onOpenPoster(item.text)}
            accessibilityRole="button"
            style={({ pressed }) => [pressed && { opacity: 0.75 }]}
          >
            <Text style={[styles.lyricLine, index === activeIndex && styles.lyricLineActive]}>
              {item.text}
            </Text>
            {showTranslation && translatedLines?.[index] ? (
              <Text style={styles.translatedLine}>{translatedLines[index]}</Text>
            ) : null}
          </Pressable>
        ))
      ) : lyricsText ? (
        lyricsText.split('\n').filter((l) => l.trim()).map((line, i) => (
          <Pressable key={i} onPress={() => onOpenPoster(line)} accessibilityRole="button">
            <Text style={styles.lyricLine}>{line}</Text>
          </Pressable>
        ))
      ) : (
        <Text style={styles.emptyText}>{m.lyricsUnavailable}</Text>
      )}
    </View>
  );
});

const CommentsPanel = React.memo(function CommentsPanel({
  visible,
  position,
  lang,
  m,
  num,
  comments,
  commentInput,
  onChangeInput,
  onPost,
  onClose,
  onSeekTo,
  styles,
  theme,
}: {
  visible: boolean;
  position: PositionStore;
  lang: 'fa' | 'en';
  m: AppStrings;
  num: (v: string | number) => string;
  comments: TimedComment[];
  commentInput: string;
  onChangeInput: (value: string) => void;
  onPost: () => void;
  onClose: () => void;
  onSeekTo: (positionMs: number) => void;
  styles: NowPlayingStyles;
  theme: Theme;
}) {
  const [pos, setPos] = useState(() => position.getSnapshot());
  useEffect(() => {
    if (!visible) return;
    setPos(position.getSnapshot());
    return position.subscribe(() => setPos(position.getSnapshot()));
  }, [position, visible]);
  const placeholder = formatAppString(m.commentPlaceholder, {
    time: formatDuration(Math.floor(pos.positionMs / 1000), lang),
  });
  return (
    <View style={styles.glassCard}>
      <View style={styles.cardHeaderRow}>
        <Text style={styles.cardHeading}>{formatAppString(m.commentsHeading, { n: num(comments.length) })}</Text>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={m.close}
          hitSlop={10}
          style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
        >
          <Ionicons name="close" size={20} color={theme.muted} />
        </Pressable>
      </View>
      <View style={styles.commentInputRow}>
        <TextInput
          style={[styles.commentInput, inputTextStyle(lang === 'fa')]}
          placeholder={placeholder}
          placeholderTextColor={theme.placeholder}
          value={commentInput}
          onChangeText={onChangeInput}
          onSubmitEditing={onPost}
        />
        <Pressable
          onPress={onPost}
          style={styles.commentSendBtn}
          accessibilityRole="button"
          accessibilityLabel={lang === 'fa' ? 'ارسال نظر' : 'Post comment'}
        >
          <Ionicons name="send" size={16} color={theme.onAccent} />
        </Pressable>
      </View>
      <FlatList
        data={comments}
        keyExtractor={(c) => c.id}
        ListEmptyComponent={<Text style={styles.emptyText}>{m.noComments}</Text>}
        renderItem={({ item }) => (
          <Pressable onPress={() => onSeekTo(item.atSeconds * 1000)} style={styles.commentRow}>
            <Text style={styles.commentTime}>{formatDuration(item.atSeconds, lang)}</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.commentAuthor}>{item.author?.displayName ?? m.listenerAnon}</Text>
              <Text style={styles.commentBody}>{normalizePersian(item.body)}</Text>
            </View>
          </Pressable>
        )}
      />
    </View>
  );
});

const CoverLyricOverlay = React.memo(function CoverLyricOverlay({
  visible,
  enabled,
  position,
  cues,
  styles,
}: {
  visible: boolean;
  enabled: boolean;
  position: PositionStore;
  cues: LrcLine[];
  styles: NowPlayingStyles;
}) {
  const [pos, setPos] = useState(() => position.getSnapshot());
  useEffect(() => {
    if (!visible || !enabled) return;
    setPos(position.getSnapshot());
    return position.subscribe(() => setPos(position.getSnapshot()));
  }, [position, visible, enabled]);
  if (!enabled) return null;
  const activeIndex = activeLrcIndex(cues, pos.positionMs / 1000);
  const line = activeIndex >= 0 ? cues[activeIndex]?.text?.trim() ?? '' : '';
  if (!line) return null;
  return (
    <View pointerEvents="none" style={styles.coverLyricWrap}>
      <Text style={styles.coverLyricText} numberOfLines={2}>{line}</Text>
    </View>
  );
});

const ShareCardLayer = React.memo(function ShareCardLayer({
  visible,
  track,
  coverUri,
  cues,
  position,
  overrideLyricLine,
  onClose,
}: {
  visible: boolean;
  track: Track;
  coverUri?: string;
  cues: LrcLine[];
  position: PositionStore;
  overrideLyricLine?: string;
  onClose: () => void;
}) {
  const [pos, setPos] = useState(() => position.getSnapshot());
  useEffect(() => {
    if (!visible) return;
    setPos(position.getSnapshot());
    return position.subscribe(() => setPos(position.getSnapshot()));
  }, [position, visible]);
  const activeIndex = activeLrcIndex(cues, pos.positionMs / 1000);
  return (
    <ShareCardModal
      visible={visible}
      track={track}
      coverUri={coverUri}
      lyricLine={overrideLyricLine ?? (activeIndex >= 0 ? cues[activeIndex]?.text : undefined)}
      onClose={onClose}
    />
  );
});
