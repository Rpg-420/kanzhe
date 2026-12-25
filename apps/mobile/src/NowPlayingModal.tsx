/**
 * Full-screen Now Playing Player — clean, uncluttered Spotify / Apple Music layout
 * with an expandable Tools Bottom Sheet so primary controls stay calm and spacious.
 */
import React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  DeviceEventEmitter,
  FlatList,
  Modal,
  NativeModules,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  Share,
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
import { CoverArt } from './CoverArt';
import { downloadTrackDirect, listDirectDownloads, shareDirectDownload } from './direct-downloads';
import { EqualizerBars } from './EqualizerBars';
import { formatAppString, directionStyle, useAppLang, type AppStrings } from './i18n';
import { normalizePersian } from './persian';
import { splitCreditLine } from './credits';
import { QueueSheetModal } from './QueueSheetModal';
import { getAppSettings, subscribeAppSettings } from './settings-store';
import { ShareCardModal } from './ShareCardModal';
import { TOUCH_TARGET, useAppTheme, type Theme } from './theme';
import { ELEVATION, FONT, RADIUS, SPACE, TYPE, typeStyle } from './ui/tokens';
import type { PositionStore, Store } from './usePlayback';
import { audioSleepTimer, eqInfo } from './nativeAudio';

const PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const;
const SKIP_SECONDS = 15;
const EQ_BAND_LABELS = ['60Hz', '230Hz', '910Hz', '3.6k', '14k'] as const;
const EQ_PRESET_BANDS: Record<'flat' | 'bass' | 'pop' | 'vocal' | 'classic', number[]> = {
  flat: [0, 0, 0, 0, 0],
  bass: [0.85, 0.55, 0, -0.15, 0.1],
  pop: [-0.15, 0.35, 0.55, 0.4, -0.1],
  vocal: [-0.3, -0.1, 0.65, 0.55, 0.2],
  classic: [0.45, 0.25, -0.1, 0.3, 0.5],
};
const SLEEP_PRESETS = [0, 15, 30, 60] as const;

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
  onAnnounce?: (msg: string) => void;
}

interface TimedComment {
  id: string;
  body: string;
  atSeconds: number;
  author?: { displayName?: string };
}

function ambientPaletteFor(_seed: string, theme: Theme): [string, string, string] {
  // One palette from the active theme tokens: per-track colour literals made
  // the same sheet look like a different app on every song and ignored the
  // listener's accent/theme choice.
  if (theme.mode === 'light') {
    return [theme.accentSoft, theme.bg, theme.bg];
  }
  return [theme.accentSoft, theme.bg, theme.card];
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
  onAnnounce,
}: NowPlayingModalProps) {
  const { lang, isRTL, rowDir, alignStart: dynAlign, m, num, text } = useAppLang();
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
  const topInset = Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) + 8 : 52;

  const [rateIndex, setRateIndex] = useState(0);
  const [panelMode, setPanelMode] = useState<'art' | 'lyrics' | 'comments'>('art');
  const [carMode, setCarMode] = useState(false);
  const [showToolsSheet, setShowToolsSheet] = useState(false);
  const [showShareCard, setShowShareCard] = useState(false);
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
    if (!f) return EQ_BAND_LABELS[i] ?? `#${i + 1}`;
    return f >= 1000 ? `${Number((f / 1000).toFixed(1))}k` : `${Math.round(f)}`;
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

    const applyRouteProfile = (route: AudioRouteType) => {
      void getRouteAudioProfile(route).then((prof) => {
        setEqPreset(prof.eqPreset);
        setEqBands(prof.eqBands);
        setBassBoost(prof.bassBoost);
        setReverbPreset(prof.reverb);
        jm?.setEqualizerBands?.(prof.eqBands);
        jm?.setBassBoost?.(prof.bassBoost ? 700 : 0);
        jm?.setReverbPreset?.(prof.reverb);
      });
    };

    void jm?.getAudioRoute?.().then((info) => {
      if (info) {
        setAudioRoute(info);
        applyRouteProfile(info.route);
      }
    }).catch(() => { });

    const sub = DeviceEventEmitter.addListener('kanzheAudioRoute', (info: { route?: AudioRouteType; name?: string; isCarLikely?: boolean } | null) => {
      if (!info?.route) return;
      setAudioRoute({ route: info.route, name: info.name ?? mRef.current.audioSpeaker, isCarLikely: info.isCarLikely });
      applyRouteProfile(info.route);
      if (info.isCarLikely && getAppSettings().autoCarMode) setCarMode(true);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const jm = (NativeModules as { KanzheMedia?: { setKeepScreenOn?: (on: boolean) => void } }).KanzheMedia;
    jm?.setKeepScreenOn?.(visible && carMode);
    return () => { jm?.setKeepScreenOn?.(false); };
  }, [visible, carMode]);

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

  function cycleSleepTimer() {
    const idx = SLEEP_PRESETS.indexOf(sleepMinutes as (typeof SLEEP_PRESETS)[number]);
    setSleepMinutes(SLEEP_PRESETS[(idx + 1) % SLEEP_PRESETS.length] ?? 0);
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <LinearGradient
        colors={ambientPaletteFor(track.id + track.artistName, theme)}
        style={[styles.root, { paddingTop: topInset }, directionStyle(isRTL)]}
      >
        {/* Minimal Luxury Top Bar */}
        <View style={[styles.header, { flexDirection: rowDir }]}>
          <Pressable
            accessibilityLabel={m.close}
            accessibilityRole="button"
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            onPress={onClose}
            style={styles.iconPill}
          >
            <Ionicons name="chevron-down" size={22} color={theme.fg} />
          </Pressable>

          <Pressable
            onPress={() => {
              if (!carMode && track.albumTitle && onOpenAlbum) {
                onOpenAlbum(track.artistName, track.albumTitle);
                onClose();
              }
            }}
            style={styles.headerCenter}
          >
            <EqualizerBars playing={playing && visible} bars={5} size={15} color={theme.accent} />
            <Text style={styles.headerTitle} numberOfLines={1}>
              {carMode ? m.carMode : track.albumTitle ? text(track.albumTitle) : m.nowPlaying}
            </Text>
          </Pressable>

          <Pressable
            accessibilityLabel={m.toolsTab}
            accessibilityRole="button"
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            onPress={() => setShowToolsSheet(true)}
            style={styles.iconPill}
          >
            <Ionicons name="ellipsis-horizontal" size={20} color={theme.fg} />
          </Pressable>
        </View>

        {/* Center Stage */}
        {carMode ? (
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
            <Ionicons name="car-sport" size={44} color={theme.accent} />
            <Text style={styles.carTitle} numberOfLines={2}>{normalizePersian(track.title)}</Text>
            <Text style={styles.carArtist} numberOfLines={1}>{normalizePersian(track.artistName)}</Text>
            <Text style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: 'center' }]}>
              {m.swipeToSkip}
            </Text>
            <View style={[styles.carControls, { flexDirection: 'row' }]}>
              <Pressable
                onPress={isRTL ? handleNext : handlePrev}
                style={styles.carBtn}
                accessibilityRole="button"
                accessibilityLabel={isRTL ? m.nextA11y : m.previousA11y}
              >
                <Ionicons name={isRTL ? 'play-skip-forward' : 'play-skip-back'} size={38} color={theme.fg} />
              </Pressable>
              <Pressable
                onPress={() => {
                  if (playing) { engine.pause(); return; }
                  if (onResume) { onResume(); return; }
                  engine.play();
                }}
                style={styles.carPlayBtn}
                accessibilityRole="button"
                accessibilityLabel={playing ? m.pauseA11y : m.playA11y}
              >
                {playing && isBuffering ? (
                  <ActivityIndicator size="large" color={theme.onAccent} />
                ) : (
                  <Ionicons name={playing ? 'pause' : 'play'} size={44} color={theme.onAccent} />
                )}
              </Pressable>
              <Pressable
                onPress={isRTL ? handlePrev : handleNext}
                style={styles.carBtn}
                accessibilityRole="button"
                accessibilityLabel={isRTL ? m.previousA11y : m.nextA11y}
              >
                <Ionicons name={isRTL ? 'play-skip-back' : 'play-skip-forward'} size={38} color={theme.fg} />
              </Pressable>
            </View>
          </View>
        ) : panelMode === 'comments' ? (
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
        ) : showLyrics ? (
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
            onSeekTo={onSeekTo}
            styles={styles}
            theme={theme}
          />
        ) : (
          <View style={styles.artworkWrap}>
            <View style={styles.artworkShadow} {...artPanResponder.panHandlers}>
              <CoverArt uri={coverUri} size={artSize} radius={24} />
              <CoverLyricOverlay
                visible={visible}
                enabled={lyricsOnCover && panelMode === 'art'}
                position={position}
                cues={cues}
                styles={styles}
              />
            </View>
            {(playing && isBuffering) || PLAYBACK_RATES[rateIndex] !== 1 ? (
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
            ) : null}
            <View style={styles.metaRow}>
              <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
                <Text style={[styles.trackTitle, { textAlign: dynAlign }]} numberOfLines={2}>{normalizePersian(track.title)}</Text>
                {/* Each name on the credit line opens that artist, not the first one:
                    "Sina Alam, Homayoun Nasiri & Afshin Babaei" is three pages.
                    Nested <Text> keeps the line as one paragraph — separate views
                    wrapped and swallowed the spaces between names. */}
                <View style={styles.creditRow}>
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
                </View>
              </View>
              {onToggleLike && (
                <Pressable
                  onPress={onToggleLike}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  style={styles.heartBtn}
                  accessibilityRole="button"
                  accessibilityLabel={lang === 'fa' ? (liked ? 'برداشتن پسند' : 'پسندیدن') : liked ? 'Unlike' : 'Like'}
                >
                  <Ionicons name={liked ? 'heart' : 'heart-outline'} size={24} color={liked ? theme.danger : theme.fg} />
                </Pressable>
              )}
            </View>
          </View>
        )}

        {/* Scrubber + Primary Controls + Bottom Dock */}
        <View style={styles.bottomBlock}>
          <PlaybackProgress
            visible={visible}
            position={position}
            fallbackDurationMs={Math.max(0, (track.duration ?? 0) * 1000)}
            measureKey={`${carMode ? 1 : 0}-${panelMode}`}
            isRTL={isRTL}
            lang={lang}
            m={m}
            num={num}
            sleepMinutes={sleepMinutes}
            stopAfterTrack={stopAfterTrack}
            onSeekTo={onSeekTo}
            styles={styles}
            theme={theme}
          />

          {/* direction is iOS-only: on Android an RTL container lays `row` out
              right-to-left, so the children are mirrored for fa to keep the
              RIGHT button as "next". */}
          <View style={[styles.controlsRow, { flexDirection: 'row' }]}>
            {track.id.startsWith('pod-') ? (
              <Pressable accessibilityLabel="-15s" onPress={() => onSeekTo(Math.max(0, position.getSnapshot().positionMs - 15_000))} style={styles.secondaryIcon}>
                <Ionicons name="play-back-outline" size={20} color={theme.accent} />
                <Text style={[typeStyle(TYPE.micro), { color: theme.accent }]}>-15s</Text>
              </Pressable>
            ) : (
              <Pressable accessibilityLabel={m.shuffleA11y} onPress={() => engine.toggleShuffle()} style={styles.secondaryIcon}>
                <Ionicons name="shuffle" size={22} color={shuffle ? theme.accent : theme.muted} />
              </Pressable>
            )}
            <Pressable accessibilityLabel={isRTL ? m.nextA11y : m.previousA11y} onPress={isRTL ? handleNext : handlePrev} style={styles.transportBtn}>
              <Ionicons name={isRTL ? 'play-skip-forward' : 'play-skip-back'} size={30} color={theme.fg} />
            </Pressable>
            <Pressable
              accessibilityLabel={playing ? m.pauseA11y : m.playA11y}
              onPress={() => {
                if (playing) { engine.pause(); return; }
                if (onResume) { onResume(); return; }
                engine.play();
              }}
              style={styles.playBtn}
            >
              {playing && isBuffering ? (
                <ActivityIndicator size="large" color={theme.onAccent} />
              ) : (
                <Ionicons name={playing ? 'pause' : 'play'} size={32} color={theme.onAccent} />
              )}
            </Pressable>
            <Pressable accessibilityLabel={isRTL ? m.previousA11y : m.nextA11y} onPress={isRTL ? handlePrev : handleNext} style={styles.transportBtn}>
              <Ionicons name={isRTL ? 'play-skip-back' : 'play-skip-forward'} size={30} color={theme.fg} />
            </Pressable>
            {track.id.startsWith('pod-') ? (
              <Pressable accessibilityLabel="+30s" onPress={() => {
                const snap = position.getSnapshot();
                const dur = snap.durationMs > 0 ? snap.durationMs : Math.max(0, (track.duration ?? 0) * 1000);
                onSeekTo(Math.min(dur, snap.positionMs + 30_000));
              }} style={styles.secondaryIcon}>
                <Ionicons name="play-forward-outline" size={20} color={theme.accent} />
                <Text style={[typeStyle(TYPE.micro), { color: theme.accent }]}>+30s</Text>
              </Pressable>
            ) : (
              <Pressable accessibilityLabel={repeatLabel(repeat)} onPress={() => engine.setRepeat(nextRepeatMode(repeat))} style={styles.secondaryIcon}>
                <Ionicons name={repeat === 'one' ? 'repeat-outline' : 'repeat'} size={22} color={repeat !== 'off' ? theme.accent : theme.muted} />
              </Pressable>
            )}
          </View>

          {/* Clean 4-Action Bottom Dock */}
          <View style={[styles.dockRow, { flexDirection: rowDir }]}>
            {isCatalogTrack && (
              <Pressable
                onPress={() => setPanelMode((mMode) => (mMode === 'lyrics' ? 'art' : 'lyrics'))}
                style={styles.dockItem}
              >
                <Ionicons name="musical-notes-outline" size={18} color={showLyrics ? theme.accent : theme.muted} />
                <Text style={[styles.dockLabel, showLyrics && { color: theme.accent }]}>{m.lyricsTab}</Text>
              </Pressable>
            )}
            <Pressable onPress={() => setShowQueueSheet(true)} style={styles.dockItem}>
              <Ionicons name="list-outline" size={18} color={theme.muted} />
              <Text style={styles.dockLabel}>{m.queueTab}</Text>
            </Pressable>
            {canDirectDownload && (
              <Pressable
                disabled={downloadingDirect}
                onPress={() => {
                  setDownloadingDirect(true);
                  void downloadTrackDirect(track, authHeaders())
                    .then((uri) => {
                      setDownloadDone(true);
                      // Name the saved file: a silent "downloaded" was
                      // indistinguishable from "nothing happened".
                      onAnnounce?.(`${m.downloaded} · ${uri.split('/').pop() ?? ''}`);
                    })
                    .catch((e: unknown) => {
                      console.info('[download] failed', String(e));
                      onAnnounce?.(formatAppString(m.downloadFailed, { detail: String((e as Error)?.message ?? e).slice(0, 60) }));
                    })
                    .finally(() => setDownloadingDirect(false));
                }}
                style={styles.dockItem}
              >
                {downloadingDirect ? (
                  <ActivityIndicator size={16} color={theme.accent} />
                ) : (
                  <Ionicons name={downloadDone ? 'checkmark-done' : 'download-outline'} size={18} color={downloadDone ? theme.accent : theme.muted} />
                )}
                <Text style={[styles.dockLabel, downloadDone && { color: theme.accent }]}>
                  {downloadDone ? m.downloaded : m.directDownload}
                </Text>
              </Pressable>
            )}
            <Pressable onPress={() => setShowToolsSheet(true)} style={styles.dockItem}>
              <Ionicons name="options-outline" size={18} color={theme.muted} />
              <Text style={styles.dockLabel}>{m.toolsTab}</Text>
            </Pressable>
          </View>
        </View>
      </LinearGradient>

      {/* Clean Tools Bottom Sheet */}
      <Modal visible={showToolsSheet} animationType="slide" transparent onRequestClose={() => setShowToolsSheet(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setShowToolsSheet(false)}>
          <Pressable onPress={() => {}} style={[styles.toolsSheet, directionStyle(isRTL)]}>
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 16 }}>
            <Text style={styles.toolsTitle}>{m.toolsTitle}</Text>
            <View style={[styles.toolsGrid, { flexDirection: rowDir }]}>
              <Pressable onPress={() => { setCarMode((c) => !c); setShowToolsSheet(false); }} style={styles.toolTile}>
                <Ionicons name="car-sport-outline" size={20} color={carMode ? theme.accent : theme.fg} />
                <Text style={styles.toolText}>{m.carMode}</Text>
              </Pressable>
              {isCatalogTrack && (
                <Pressable onPress={() => { setPanelMode('comments'); setShowToolsSheet(false); }} style={styles.toolTile}>
                  <Ionicons name="chatbubble-ellipses-outline" size={20} color={theme.fg} />
                  <Text style={styles.toolText}>{m.commentsTitle} ({num(comments.length)})</Text>
                </Pressable>
              )}
              <Pressable onPress={cycleSleepTimer} style={styles.toolTile}>
                <Ionicons name="moon-outline" size={20} color={sleepMinutes > 0 ? theme.accent : theme.fg} />
                <Text style={styles.toolText}>{sleepMinutes > 0 ? `${num(sleepMinutes)}m` : m.sleepTimer}</Text>
              </Pressable>
              <Pressable onPress={() => { onToggleStopAfterTrack?.(); setShowToolsSheet(false); }} style={styles.toolTile}>
                <Ionicons name="stop-circle-outline" size={20} color={stopAfterTrack ? theme.accent : theme.fg} />
                <Text style={styles.toolText}>{m.stopAfterTrackTool}</Text>
              </Pressable>
              <Pressable onPress={toggleRate} style={styles.toolTile}>
                <Ionicons name="speedometer-outline" size={20} color={rateIndex > 0 ? theme.accent : theme.fg} />
                <Text style={styles.toolText}>{m.speedLabel} {num(PLAYBACK_RATES[rateIndex])}x</Text>
              </Pressable>
              <Pressable onPress={() => { setShowToolsSheet(false); setShowShareCard(true); }} style={styles.toolTile}>
                <Ionicons name="share-social-outline" size={20} color={theme.accent} />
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
                    await Share.share({ message: `${title}\nkanzhe://track/${track.id}` }).catch(() => {});
                  })();
                }}
                style={styles.toolTile}
              >
                <Ionicons name="link-outline" size={20} color={theme.accent} />
                <Text style={styles.toolText}>{m.shareLink}</Text>
              </Pressable>
              {canDirectDownload && (
                <Pressable
                  disabled={downloadingDirect}
                  onPress={() => {
                    setDownloadingDirect(true);
                    void downloadTrackDirect(track, authHeaders())
                      .then((uri) => {
                      setDownloadDone(true);
                      // Name the saved file: a silent "downloaded" was
                      // indistinguishable from "nothing happened".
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
                  <Ionicons name={downloadDone ? 'checkmark-done' : 'download-outline'} size={20} color={downloadDone ? theme.accent : theme.fg} />
                  <Text style={styles.toolText}>{downloadDone ? m.downloaded : m.directDownload}</Text>
                </Pressable>
              )}
              {isCatalogTrack && playlists.length > 0 && (
                <Pressable onPress={() => { setShowToolsSheet(false); setShowPlaylistPicker(true); }} style={styles.toolTile}>
                  <Ionicons name="add-circle-outline" size={20} color={theme.accent} />
                  <Text style={styles.toolText}>{m.addToPlaylist}</Text>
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
                  <Ionicons name="radio-outline" size={20} color={theme.accent} />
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
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: rowDir, justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={[typeStyle(TYPE.caption), { color: theme.muted }]}>
                  {m.eqProfile}
                </Text>
                <Pressable
                  onPress={() => {
                    const next = !bassBoost;
                    setBassBoost(next);
                    (NativeModules as { KanzheMedia?: { setBassBoost?: (s: number) => void } })
                      .KanzheMedia?.setBassBoost?.(next ? 700 : 0);
                    persistActiveRouteAudio(eqPreset, eqBands, next, reverbPreset);
                  }}
                  style={[styles.miniPill, bassBoost && styles.miniPillOn]}
                >
                  <Ionicons name="pulse-outline" size={13} color={bassBoost ? theme.onAccent : theme.fg} />
                  <Text style={[styles.miniPillText, bassBoost && { color: theme.onAccent }]}>Bass Boost</Text>
                </Pressable>
              </View>
              {!(NativeModules as { KanzheMedia?: { setEqualizerBands?: unknown } }).KanzheMedia?.setEqualizerBands ? (
                <Text style={[typeStyle(TYPE.micro), { color: theme.muted, textAlign: dynAlign }]}>
                  {m.hardwareEqNote}
                </Text>
              ) : null}
              <View style={{ flexDirection: rowDir, justifyContent: 'center', flexWrap: 'wrap', gap: 6 }}>
                {(
                  [
                    { key: 'flat', label: m.eqFlat },
                    { key: 'bass', label: m.eqBass },
                    { key: 'pop', label: m.eqPop },
                    { key: 'vocal', label: m.eqVocal },
                    { key: 'classic', label: m.eqClassic },
                  ] as const
                ).map((eq) => (
                  <Pressable
                    key={eq.key}
                    onPress={() => {
                      const nextBands = EQ_PRESET_BANDS[eq.key];
                      setEqPreset(eq.key);
                      setEqBands(nextBands);
                      (NativeModules as { KanzheMedia?: { setEqualizerPreset?: (p: string) => void } })
                        .KanzheMedia?.setEqualizerPreset?.(eq.key);
                      persistActiveRouteAudio(eq.key, nextBands, bassBoost, reverbPreset);
                    }}
                    style={[styles.miniPill, eqPreset === eq.key && styles.miniPillOn]}
                  >
                    <Text style={[styles.miniPillText, eqPreset === eq.key && { color: theme.onAccent }]}>
                      {eq.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 6, paddingTop: 4 }}>
                {eqBandLabels.map((label, idx) => {
                  const val = eqBands[idx] ?? 0;
                  const stepBand = (delta: number) => {
                    // Pad to the device's band count first: a 5-entry saved profile
                    // on a device with more bands used to leave the extra bands
                    // unreachable from this panel.
                    const base = Array.from({ length: eqBandCount }, (_, i) => eqBands[i] ?? 0);
                    const next = base.map((v, i) => (i === idx ? Math.max(-1, Math.min(1, Number((v + delta).toFixed(2)))) : v));
                    setEqBands(next);
                    (NativeModules as { KanzheMedia?: { setEqualizerBands?: (b: number[]) => void } })
                      .KanzheMedia?.setEqualizerBands?.(next);
                    persistActiveRouteAudio(eqPreset, next, bassBoost, reverbPreset);
                  };
                  return (
                    <View key={label} style={{ flex: 1, alignItems: 'center', gap: 3 }}>
                      <Pressable onPress={() => stepBand(0.25)} style={[styles.miniPill, { paddingHorizontal: 8, paddingVertical: 3 }]}>
                        <Text style={styles.miniPillText}>+</Text>
                      </Pressable>
                      <Text style={[typeStyle(TYPE.micro), { color: theme.accent }]}>
                        {val > 0 ? `+${Math.round(val * 10)}` : Math.round(val * 10)}
                      </Text>
                      <Pressable onPress={() => stepBand(-0.25)} style={[styles.miniPill, { paddingHorizontal: 8, paddingVertical: 3 }]}>
                        <Text style={styles.miniPillText}>-</Text>
                      </Pressable>
                      <Text style={[typeStyle(TYPE.micro), { color: theme.muted }]}>{label}</Text>
                    </View>
                  );
                })}
              </View>
              <View style={{ flexDirection: rowDir, justifyContent: 'center', flexWrap: 'wrap', gap: 6, paddingTop: 2 }}>
                {(
                  [
                    { key: 'none', label: m.reverbNone },
                    { key: 'smallroom', label: m.reverbSmall },
                    { key: 'mediumhall', label: m.reverbMedium },
                    { key: 'largehall', label: m.reverbLarge },
                  ] as const
                ).map((rev) => (
                  <Pressable
                    key={rev.key}
                    onPress={() => {
                      setReverbPreset(rev.key);
                      (NativeModules as { KanzheMedia?: { setReverbPreset?: (p: string) => void } })
                        .KanzheMedia?.setReverbPreset?.(rev.key);
                      persistActiveRouteAudio(eqPreset, eqBands, bassBoost, rev.key);
                    }}
                    style={[styles.miniPill, reverbPreset === rev.key && styles.miniPillOn]}
                  >
                    <Text style={[styles.miniPillText, reverbPreset === rev.key && { color: theme.onAccent }]}>
                      {rev.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
            <View style={{ flexDirection: rowDir, justifyContent: 'space-between', alignItems: 'center' }}>
              <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 5 }}>
                <Ionicons
                  name={audioRoute.route === 'bluetooth' ? 'bluetooth' : audioRoute.route === 'wired' ? 'headset-outline' : 'volume-high-outline'}
                  size={14}
                  color={theme.accent}
                />
                <Text style={[typeStyle(TYPE.micro), { color: theme.muted }]}>{audioRoute.name}</Text>
              </View>
              <Text style={[typeStyle(TYPE.micro), { color: theme.muted }]}>
                {m.quality}: {num(track.qualityBitrate || 128)} kbps
              </Text>
            </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <QueueSheetModal visible={showQueueSheet} engine={engine} trackById={trackById} onClose={() => setShowQueueSheet(false)} />
      <ShareCardLayer
        visible={showShareCard}
        track={track}
        coverUri={coverUri ?? undefined}
        cues={cues}
        position={position}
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
                <Ionicons name="add" size={18} color={theme.accent} />
              </Pressable>
            ))}
          </View>
        </View>
      </Modal>
    </Modal>
  );
}

export const NowPlayingModal = React.memo(NowPlayingModalComponent);

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse', alignStart: 'left' | 'right') => StyleSheet.create({
  // Cinematic Dark: the ambient gradient carries the mood, the type and rhythm
  // come from the shared tokens, and depth is expressed with ELEVATION instead of
  // ad-hoc shadows.
  root: {
    flex: 1,
    paddingHorizontal: SPACE.xl,
    paddingTop: SPACE.xl,
    paddingBottom: SPACE.lg,
    justifyContent: 'space-between',
  },
  header: { flexDirection: rowDir, justifyContent: 'space-between', alignItems: 'center' },
  headerCenter: { flexDirection: rowDir, alignItems: 'center', gap: SPACE.sm, maxWidth: '65%' },
  headerTitle: { ...typeStyle(TYPE.caption), color: theme.muted },
  iconPill: {
    width: TOUCH_TARGET,
    height: TOUCH_TARGET,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  artworkWrap: { alignItems: 'center', gap: SPACE.lg },
  artworkShadow: { ...(ELEVATION.floating as object) },
  statusPillsRow: { flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: SPACE.sm },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.xs,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    minHeight: 32,
  },
  statusChipText: { ...typeStyle(TYPE.micro), color: theme.muted },
  creditRow: { flexDirection: rowDir, flexWrap: 'wrap', alignItems: 'center' },
  metaRow: { width: '100%', flexDirection: rowDir, alignItems: 'center', gap: SPACE.sm },
  trackTitle: { ...typeStyle(TYPE.title), fontSize: 22, lineHeight: 28, color: theme.fg, textAlign: alignStart },
  artistName: { ...typeStyle(TYPE.bodyStrong), color: theme.accent, textAlign: alignStart, marginTop: SPACE.xxs },
  heartBtn: {
    width: 44,
    height: 44,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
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
  lyricsLine: { ...typeStyle(TYPE.body), color: theme.muted, textAlign: 'center', paddingVertical: SPACE.xs },
  // The floating line over the artwork: a dark pill so it stays readable on a
  // bright cover, and pointerEvents="none" so tapping the art still toggles.
  coverLyricWrap: {
    position: 'absolute',
    left: SPACE.md,
    right: SPACE.md,
    bottom: SPACE.md,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    backgroundColor: 'rgba(0,0,0,0.58)',
  },
  coverLyricText: { ...typeStyle(TYPE.bodyStrong), color: theme.onOverlay, textAlign: 'center' },
  lyricsActiveLine: { ...typeStyle(TYPE.heading), color: theme.fg, textAlign: 'center' },
  translatedLine: { ...typeStyle(TYPE.caption), color: theme.accent, textAlign: 'center' },
  emptyText: { ...typeStyle(TYPE.body), color: theme.muted, textAlign: 'center', marginTop: SPACE.xxxl },
  bottomBlock: { gap: SPACE.lg },
  scrubberBlock: { gap: SPACE.xs },
  dragPillWrap: { alignItems: 'center' },
  dragPill: {
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.xxs,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.accentSoft,
    borderWidth: 1,
    borderColor: theme.accent,
  },
  dragPillText: { ...typeStyle(TYPE.micro), color: theme.accent, fontVariant: ['tabular-nums'] },
  scrubberHit: { height: TOUCH_TARGET, justifyContent: 'center' },
  scrubberTrack: {
    height: 6,
    marginHorizontal: SPACE.sm,
    borderRadius: 3,
    backgroundColor: theme.border,
    overflow: 'hidden',
  },
  scrubberFill: { height: 6, borderRadius: 3, backgroundColor: theme.accent },
  scrubberThumbRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
  },
  scrubberThumb: {
    width: 18,
    height: 18,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.fg,
    borderWidth: 3,
    borderColor: theme.accent,
  },
  scrubberThumbActive: { transform: [{ scale: 1.2 }] },
  timeRow: { justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: SPACE.xs },
  timeText: { ...typeStyle(TYPE.mono), color: theme.muted, fontVariant: ['tabular-nums'] },
  sleepBadge: { ...typeStyle(TYPE.micro), color: theme.accent },
  controlsRow: { alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: SPACE.sm },
  secondaryIcon: {
    width: 48,
    height: 48,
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
    width: 74,
    height: 74,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
    ...(ELEVATION.raised as object),
  },
  dockRow: {
    flexDirection: rowDir,
    justifyContent: 'space-around',
    paddingTop: SPACE.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.border,
  },
  dockItem: {
    alignItems: 'center',
    gap: SPACE.xxs,
    minHeight: 48,
    justifyContent: 'center',
    paddingVertical: SPACE.xs,
    paddingHorizontal: SPACE.md,
  },
  dockLabel: { ...typeStyle(TYPE.micro), color: theme.muted },
  sheetBackdrop: { flex: 1, backgroundColor: theme.overlay, justifyContent: 'flex-end' },
  toolsSheet: {
    backgroundColor: theme.card,
    borderTopLeftRadius: RADIUS.xl,
    borderTopRightRadius: RADIUS.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    padding: SPACE.xl,
    maxHeight: '82%',
  },
  toolsTitle: { ...typeStyle(TYPE.heading), color: theme.fg, textAlign: 'center' },
  toolsGrid: { flexDirection: rowDir, flexWrap: 'wrap', gap: SPACE.sm },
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
  carWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: SPACE.lg },
  carTitle: { ...typeStyle(TYPE.display), color: theme.fg, textAlign: 'center' },
  carArtist: { ...typeStyle(TYPE.heading), color: theme.accent, textAlign: 'center' },
  carControls: { flexDirection: rowDir, alignItems: 'center', gap: SPACE.xxl, marginTop: SPACE.lg },
  carBtn: {
    width: 72,
    height: 72,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  carPlayBtn: {
    width: 92,
    height: 92,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
    ...(ELEVATION.raised as object),
  },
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
  commentTime: { ...typeStyle(TYPE.mono), color: theme.accent, minWidth: 42, textAlign: 'center' },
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
  pickerStatus: { ...typeStyle(TYPE.caption), color: theme.accent, textAlign: alignStart },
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

const PlaybackProgress = React.memo(function PlaybackProgress({
  visible,
  position,
  fallbackDurationMs,
  measureKey,
  isRTL,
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
  isRTL: boolean;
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

  /**
   * Maps window `pageX` onto the track in the active reading direction (`isRTL`
   * fills and scrubs right-to-left; LTR left-to-right), previewing locally on
   * drag and committing once on release.
   */
  const seekFromPageX = (pageX: number, locationX: number, commit: boolean) => {
    const { left, width } = barMetricsRef.current;
    const trackPad = 8;
    const trackW = Math.max(1, width - trackPad * 2);
    const rawRatio = left !== null && width > 0
      ? Math.max(0, Math.min(1, (pageX - (left + trackPad)) / trackW))
      : Math.max(0, Math.min(1, (locationX - trackPad) / trackW));
    const ratio = isRTL ? 1 - rawRatio : rawRatio;
    if (totalMs <= 0) return;
    const ms = Math.round(ratio * totalMs);
    if (!commit) {
      setDragMs(ms);
      return;
    }
    setDragMs(ms);
    onSeekTo(ms);
    // Let the engine report the new position before the preview is released.
    if (dragTimerRef.current) clearTimeout(dragTimerRef.current);
    dragTimerRef.current = setTimeout(() => setDragMs(null), 500);
  };

  return (
    <View style={styles.scrubberBlock}>
      {dragMs !== null && (
        <View style={styles.dragPillWrap}>
          <View style={styles.dragPill}>
            <Text style={styles.dragPillText}>{formatDuration(Math.floor(dragMs / 1000), lang)}</Text>
          </View>
        </View>
      )}
      <View
        ref={barRef}
        style={styles.scrubberHit}
        onLayout={({ nativeEvent }) => {
          barMetricsRef.current.width = nativeEvent.layout.width;
          measureBar();
        }}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(event) => {
          measureBar();
          seekFromPageX(event.nativeEvent.pageX, event.nativeEvent.locationX, false);
        }}
        onResponderMove={(event) => seekFromPageX(event.nativeEvent.pageX, event.nativeEvent.locationX, false)}
        onResponderRelease={(event) => seekFromPageX(event.nativeEvent.pageX, event.nativeEvent.locationX, true)}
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
        {/* Pure-flex track and thumb overlay: `row` on forceRTL lays out right-to-left,
            `row-reverse` lays out left-to-right, matching seekFromPageX identically. */}
        <View
          pointerEvents="none"
          style={[styles.scrubberTrack, { flexDirection: isRTL ? 'row' : 'row-reverse' }]}
        >
          <View style={[styles.scrubberFill, { flex: shownProgress }]} />
          <View style={{ flex: Math.max(0, 1 - shownProgress) }} />
        </View>
        <View
          pointerEvents="none"
          style={[styles.scrubberThumbRow, { flexDirection: isRTL ? 'row' : 'row-reverse' }]}
        >
          <View style={{ flex: shownProgress }} />
          <View style={[styles.scrubberThumb, dragMs !== null && styles.scrubberThumbActive]} />
          <View style={{ flex: Math.max(0, 1 - shownProgress) }} />
        </View>
      </View>
      <View style={[styles.timeRow, { flexDirection: isRTL ? 'row' : 'row-reverse' }]}>
        <Text style={[styles.timeText, dragMs !== null && { color: theme.accent, fontFamily: FONT.black }]}>
          {formatDuration(Math.floor(shownMs / 1000), lang)}
        </Text>
        {(sleepMinutes > 0 || stopAfterTrack) && (
          <Text style={styles.sleepBadge}>
            {stopAfterTrack
              ? m.stopAfterTrackShort
              : formatAppString(m.sleepBadge, { n: num(sleepMinutes) })}
          </Text>
        )}
        <Text style={styles.timeText}>{formatDuration(Math.floor(totalMs / 1000), lang)}</Text>
      </View>
    </View>
  );
});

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
  onSeekTo,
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
  const activeIndex = useMemo(() => activeLrcIndex(cues, pos.positionMs / 1000), [cues, pos.positionMs]);
  const flatListRef = useRef<FlatList<LrcLine>>(null);
  useEffect(() => {
    if (visible && activeIndex >= 0 && flatListRef.current && cues.length > activeIndex) {
      try {
        flatListRef.current.scrollToIndex({ index: activeIndex, animated: true, viewPosition: 0.45 });
      } catch { /* ignore */ }
    }
  }, [visible, activeIndex, cues.length]);

  return (
    <View style={styles.glassCard}>
      <View style={styles.cardHeaderRow}>
        <Text style={styles.cardHeading}>{m.lyricsHeading}</Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Pressable
            onPress={onToggleTranslate}
            style={[styles.miniPill, showTranslation && styles.miniPillOn]}
            accessibilityRole="button"
          >
            <Ionicons name="language-outline" size={14} color={showTranslation ? theme.onAccent : theme.accent} />
            <Text style={[styles.miniPillText, showTranslation && { color: theme.onAccent }]}>{m.translateShort}</Text>
          </Pressable>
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
      </View>
      {loading ? (
        <Text style={styles.emptyText}>{m.loadingApp}</Text>
      ) : cues.length > 0 ? (
        <FlatList
          ref={flatListRef}
          data={cues}
          keyExtractor={(_, i) => String(i)}
          getItemLayout={(_, index) => ({ length: 42, offset: 42 * index, index })}
          onScrollToIndexFailed={() => { }}
          renderItem={({ item, index }) => (
            <Pressable onPress={() => onSeekTo(item.at * 1000)} style={{ marginVertical: 4 }}>
              <Text style={[styles.lyricsLine, index === activeIndex && styles.lyricsActiveLine]}>
                {item.text}
              </Text>
              {showTranslation && translatedLines?.[index] ? (
                <Text style={styles.translatedLine}>{translatedLines[index]}</Text>
              ) : null}
            </Pressable>
          )}
        />
      ) : lyricsText ? (
        <FlatList
          data={lyricsText.split('\n')}
          keyExtractor={(_, i) => String(i)}
          renderItem={({ item }) => <Text style={styles.lyricsLine}>{item}</Text>}
        />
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
          style={styles.commentInput}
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
  onClose,
}: {
  visible: boolean;
  track: Track;
  coverUri?: string;
  cues: LrcLine[];
  position: PositionStore;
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
      lyricLine={activeIndex >= 0 ? cues[activeIndex]?.text : undefined}
      onClose={onClose}
    />
  );
});
