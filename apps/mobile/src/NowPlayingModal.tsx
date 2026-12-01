/**
 * Full-screen Now Playing Player — clean, uncluttered Spotify / Apple Music layout
 * with an expandable Tools Bottom Sheet so primary controls stay calm and spacious.
 */
import React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DeviceEventEmitter,
  FlatList,
  Modal,
  NativeModules,
  Pressable,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import {
  PlayerEngine,
  activeLrcIndex,
  formatDuration,
  parseLrc,
  type LrcLine,
  type RepeatMode,
  type Track,
} from '@jamiomusic/core';
import { apiUrl } from './config';
import {
  getRouteAudioProfile,
  saveRouteAudioProfile,
  type AudioRouteType,
  type EqPresetKey,
  type ReverbPresetKey,
} from './audio-profiles-store';
import { CoverArt } from './CoverArt';
import { downloadTrackDirect } from './direct-downloads';
import { EqualizerBars } from './EqualizerBars';
import { directionStyle, useAppLang } from './i18n';
import { formatPersianTime, normalizePersian, toPersianDigits } from './persian';
import { splitCreditLine } from './credits';
import { QueueSheetModal } from './QueueSheetModal';
import { getAppSettings } from './settings-store';
import { ShareCardModal } from './ShareCardModal';
import { LOCALE, MOBILE_STRINGS, tr } from './strings';
import { useAppTheme, type Theme } from './theme';
import type { PositionStore } from './usePlayback';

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
  coverUri?: string | null;
  onSeekBy: (seconds: number) => void;
  onSeekTo: (positionMs: number) => void;
  onSetRate?: (rate: number) => void;
  onSetVolume?: (vol: number) => void;
  onToggleLike?: () => void;
  onOpenArtist?: (artistName: string, artistId?: string | null) => void;
  onOpenAlbum?: (artistName: string, albumTitle: string) => void;
  trackById?: Map<string, Track>;
  playlists?: Array<{ id: string; name: string }>;
  authHeaders: () => Record<string, string>;
}

interface TimedComment {
  id: string;
  body: string;
  atSeconds: number;
  author?: { displayName?: string };
}

const AMBIENT_PALETTES: Array<[string, string, string]> = [
  ['#12272c', '#0b0e13', '#07090c'],
  ['#2b1628', '#110b14', '#07080b'],
  ['#16223d', '#0b0e17', '#07090c'],
  ['#2b2212', '#120f0a', '#07080a'],
  ['#112e24', '#0a120f', '#07090b'],
];

function ambientPaletteFor(seed: string, theme: Theme): [string, string, string] {
  if (theme.mode === 'light') {
    return [theme.accentSoft, theme.bg, theme.bg];
  }
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AMBIENT_PALETTES[Math.abs(hash) % AMBIENT_PALETTES.length]!;
}

export function NowPlayingModal({
  visible,
  onClose,
  track,
  playing,
  shuffle,
  repeat,
  liked = false,
  engine,
  position,
  coverUri,
  onSeekBy,
  onSeekTo,
  onSetRate,
  onSetVolume,
  onToggleLike,
  onOpenArtist,
  onOpenAlbum,
  trackById,
  playlists = [],
  authHeaders,
}: NowPlayingModalProps) {
  const { lang, isRTL, rowDir, alignStart: dynAlign, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  // One player, one accent: a per-track colour made the same screen look like a
  // different app on every song (and fought the app's own accent elsewhere).
  const trackAccent = theme.accent;
  const styles = useMemo(() => createStyles({ ...theme, accent: trackAccent }, rowDir, dynAlign), [theme, trackAccent, rowDir, dynAlign]);
  const [clock, setClock] = useState(() => position.getSnapshot());
  useEffect(() => position.subscribe(() => setClock(position.getSnapshot())), [position]);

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
  const [stopAfterTrack, setStopAfterTrack] = useState(false);
  const stopAfterTrackIdRef = useRef<string | null>(null);
  const [eqPreset, setEqPreset] = useState<'flat' | 'bass' | 'pop' | 'vocal' | 'classic'>('flat');
  const [eqBands, setEqBands] = useState<number[]>([0, 0, 0, 0, 0]);
  const [bassBoost, setBassBoost] = useState(false);
  const [reverbPreset, setReverbPreset] = useState<'none' | 'smallroom' | 'mediumhall' | 'largehall'>('none');
  const [audioRoute, setAudioRoute] = useState<{ route: 'bluetooth' | 'wired' | 'speaker'; name: string; isCarLikely?: boolean }>({
    route: 'speaker',
    name: 'اسپیکر گوشی',
  });
  const carSwipeXRef = useRef<number | null>(null);

  useEffect(() => {
    const jm = (NativeModules as {
      JamioMedia?: {
        getAudioRoute?: () => Promise<{ route: AudioRouteType; name: string; isCarLikely?: boolean } | null>;
        setEqualizerBands?: (b: number[]) => void;
        setBassBoost?: (s: number) => void;
        setReverbPreset?: (p: string) => void;
        setKeepScreenOn?: (on: boolean) => void;
      };
    }).JamioMedia;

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

    const sub = DeviceEventEmitter.addListener('jamioAudioRoute', (info: { route?: AudioRouteType; name?: string; isCarLikely?: boolean } | null) => {
      if (!info?.route) return;
      setAudioRoute({ route: info.route, name: info.name ?? 'اسپیکر', isCarLikely: info.isCarLikely });
      applyRouteProfile(info.route);
      if (info.isCarLikely && getAppSettings().autoCarMode) setCarMode(true);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const jm = (NativeModules as { JamioMedia?: { setKeepScreenOn?: (on: boolean) => void } }).JamioMedia;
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

  useEffect(() => {
    if (!stopAfterTrack) {
      stopAfterTrackIdRef.current = null;
      return;
    }
    if (stopAfterTrackIdRef.current && stopAfterTrackIdRef.current !== track.id) {
      engine.pause();
      setStopAfterTrack(false);
      stopAfterTrackIdRef.current = null;
      return;
    }
    stopAfterTrackIdRef.current = track.id;
  }, [stopAfterTrack, track.id, engine]);

  useEffect(() => {
    if (sleepMinutes <= 0) {
      onSetVolume?.(1);
      return;
    }
    const totalMs = sleepMinutes * 60 * 1000;
    const fadeStartMs = Math.max(0, totalMs - 15_000);
    const fadeTimers: ReturnType<typeof setTimeout>[] = [];
    const steps = [0.75, 0.5, 0.28, 0.12, 0.04];
    steps.forEach((vol, i) => {
      fadeTimers.push(setTimeout(() => { onSetVolume?.(vol); }, fadeStartMs + i * 3000));
    });
    const endTimer = setTimeout(() => {
      engine.pause();
      onSetVolume?.(1);
      setSleepMinutes(0);
    }, totalMs);
    return () => {
      fadeTimers.forEach(clearTimeout);
      clearTimeout(endTimer);
    };
  }, [sleepMinutes, engine, onSetVolume]);

  useEffect(() => {
    if (!visible || !track.id) return;
    let active = true;
    setLoadingLyrics(true);
    setLyricsText(null);
    setTranslatedLines(null);
    setShowTranslation(false);
    setDownloadDone(false);
    setComments([]);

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
  }, [visible, track.id, authHeaders]);

  const cues = useMemo<LrcLine[]>(() => (lyricsText ? parseLrc(lyricsText) : []), [lyricsText]);
  const activeIndex = useMemo(() => activeLrcIndex(cues, clock.positionMs / 1000), [cues, clock.positionMs]);
  const flatListRef = useRef<FlatList<LrcLine>>(null);

  useEffect(() => {
    if (showLyrics && activeIndex >= 0 && flatListRef.current && cues.length > activeIndex) {
      try {
        flatListRef.current.scrollToIndex({ index: activeIndex, animated: true, viewPosition: 0.45 });
      } catch { /* ignore */ }
    }
  }, [showLyrics, activeIndex, cues.length]);

  const progress = clock.durationMs > 0 ? Math.min(1, clock.positionMs / clock.durationMs) : 0;
  const [barWidth, setBarWidth] = useState(300);
  // While a finger is down the bar follows the finger; the engine is only told on
  // release, otherwise every pixel of travel would be a seek round-trip.
  const [dragMs, setDragMs] = useState<number | null>(null);
  const shownProgress = dragMs !== null && clock.durationMs > 0
    ? Math.min(1, dragMs / clock.durationMs)
    : progress;
  const seekFromX = (x: number, commit: boolean) => {
    const width = barWidth || 1;
    // The bar is laid out LTR on purpose (a media timeline that runs right-to-left
    // reads as broken), and `direction: 'ltr'` is set on both the touch strip and
    // the rail so `locationX` and `left` share one physical origin. No inversion.
    const ratio = Math.max(0, Math.min(1, x / width));
    const totalMs = clock.durationMs > 0 ? clock.durationMs : Math.max(0, (track.duration ?? 0) * 1000);
    if (totalMs <= 0) return;
    const ms = Math.round(ratio * totalMs);
    setDragMs(ms);
    if (commit) {
      onSeekTo(ms);
      // Let the store catch up before releasing the preview.
      setTimeout(() => setDragMs(null), 350);
    }
  };

  const nextRepeatMode = (current: RepeatMode): RepeatMode => {
    if (current === 'off') return 'all';
    if (current === 'all') return 'one';
    return 'off';
  };

  const repeatLabel = (mode: RepeatMode): string => {
    if (mode === 'all') return MOBILE_STRINGS.repeatAll;
    if (mode === 'one') return MOBILE_STRINGS.repeatOne;
    return MOBILE_STRINGS.repeatOff;
  };

  const toggleRate = () => {
    const nextIdx = (rateIndex + 1) % PLAYBACK_RATES.length;
    setRateIndex(nextIdx);
    onSetRate?.(PLAYBACK_RATES[nextIdx]);
  };

  async function postTimedComment() {
    const body = commentInput.trim();
    if (!body) return;
    const atSeconds = Math.max(0, Math.floor(clock.positionMs / 1000));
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
      }
    } catch { /* ignore */ }
  }

  async function toggleTranslateLyrics() {
    if (showTranslation) { setShowTranslation(false); return; }
    if (translatedLines) { setShowTranslation(true); return; }
    try {
      const res = await fetch(apiUrl(`/api/v1/tracks/${encodeURIComponent(track.id)}/lyrics/translate`), {
        headers: authHeaders(),
      });
      if (res.ok) {
        const d = (await res.json()) as { lines?: string[]; translations?: string[] };
        const arr = d.lines ?? d.translations;
        if (Array.isArray(arr)) { setTranslatedLines(arr); setShowTranslation(true); }
      }
    } catch { /* ignore */ }
  }

  async function addCurrentToPlaylist(playlistId: string, playlistName: string) {
    try {
      const res = await fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(playlistId)}/items`), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ trackId: track.id }),
      });
      setPlaylistStatus(res.ok ? `به «${playlistName}» اضافه شد` : 'افزودن ناموفق بود');
      if (res.ok) setTimeout(() => { setShowPlaylistPicker(false); setPlaylistStatus(''); }, 900);
    } catch {
      setPlaylistStatus('خطا در اتصال');
    }
  }

  function cycleSleepTimer() {
    const idx = SLEEP_PRESETS.indexOf(sleepMinutes as (typeof SLEEP_PRESETS)[number]);
    setSleepMinutes(SLEEP_PRESETS[(idx + 1) % SLEEP_PRESETS.length] ?? 0);
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <LinearGradient colors={ambientPaletteFor(track.id + track.artistName, theme)} style={[styles.root, directionStyle(isRTL)]}>
        {/* Minimal Luxury Top Bar */}
        <View style={[styles.header, { flexDirection: rowDir }]}>
          <Pressable
            accessibilityLabel={m.close}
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
            <EqualizerBars playing={playing} bars={5} size={15} color={theme.accent} />
            <Text style={styles.headerTitle} numberOfLines={1}>
              {carMode ? m.carMode : track.albumTitle ? text(track.albumTitle) : m.nowPlaying}
            </Text>
          </Pressable>

          <Pressable
            accessibilityLabel={m.toolsTab}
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
                if (dx < 0) engine.next();
                else engine.prev();
              }
            }}
          >
            <Ionicons name="car-sport" size={44} color={theme.accent} />
            <Text style={styles.carTitle} numberOfLines={2}>{normalizePersian(track.title)}</Text>
            <Text style={styles.carArtist} numberOfLines={1}>{normalizePersian(track.artistName)}</Text>
            <Text style={{ color: theme.muted, fontSize: 12 }}>
              {lang === 'fa' ? 'برای تعویض آهنگ به چپ یا راست بکشید' : 'Swipe left or right to skip'}
            </Text>
            <View style={styles.carControls}>
              <Pressable onPress={() => { engine.prev(); }} style={styles.carBtn}>
                <Ionicons name="play-skip-back" size={38} color={theme.fg} />
              </Pressable>
              <Pressable onPress={() => { if (playing) engine.pause(); else engine.play(); }} style={styles.carPlayBtn}>
                <Ionicons name={playing ? 'pause' : 'play'} size={44} color={theme.onAccent} />
              </Pressable>
              <Pressable onPress={() => { engine.next(); }} style={styles.carBtn}>
                <Ionicons name="play-skip-forward" size={38} color={theme.fg} />
              </Pressable>
            </View>
          </View>
        ) : panelMode === 'comments' ? (
          <View style={styles.glassCard}>
            <View style={styles.cardHeaderRow}>
              <Text style={styles.cardHeading}>نظرات لحظه‌ای ({toPersianDigits(comments.length)})</Text>
              <Pressable onPress={() => setPanelMode('art')}>
                <Ionicons name="close" size={20} color={theme.muted} />
              </Pressable>
            </View>
            <View style={styles.commentInputRow}>
              <TextInput
                style={styles.commentInput}
                placeholder={`نظر روی ${formatPersianTime(clock.positionMs)}...`}
                placeholderTextColor={theme.placeholder}
                value={commentInput}
                onChangeText={setCommentInput}
                onSubmitEditing={() => void postTimedComment()}
              />
              <Pressable onPress={() => void postTimedComment()} style={styles.commentSendBtn}>
                <Ionicons name="send" size={16} color={theme.onAccent} />
              </Pressable>
            </View>
            <FlatList
              data={comments}
              keyExtractor={(c) => c.id}
              ListEmptyComponent={<Text style={styles.emptyText}>هنوز نظری ثبت نشده است</Text>}
              renderItem={({ item }) => (
                <Pressable onPress={() => onSeekTo(item.atSeconds * 1000)} style={styles.commentRow}>
                  <Text style={styles.commentTime}>{formatPersianTime(item.atSeconds * 1000)}</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.commentAuthor}>{item.author?.displayName ?? 'شنونده'}</Text>
                    <Text style={styles.commentBody}>{normalizePersian(item.body)}</Text>
                  </View>
                </Pressable>
              )}
            />
          </View>
        ) : showLyrics ? (
          <View style={styles.glassCard}>
            <View style={styles.cardHeaderRow}>
              <Text style={styles.cardHeading}>متن آهنگ</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Pressable
                  onPress={() => void toggleTranslateLyrics()}
                  style={[styles.miniPill, showTranslation && styles.miniPillOn]}
                >
                  <Ionicons name="language-outline" size={14} color={showTranslation ? theme.onAccent : theme.accent} />
                  <Text style={[styles.miniPillText, showTranslation && { color: theme.onAccent }]}>ترجمه</Text>
                </Pressable>
                <Pressable onPress={() => setPanelMode('art')}>
                  <Ionicons name="close" size={20} color={theme.muted} />
                </Pressable>
              </View>
            </View>
            {loadingLyrics ? (
              <Text style={styles.emptyText}>{tr('loading')}</Text>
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
              <Text style={styles.emptyText}>{MOBILE_STRINGS.lyricsMissing}</Text>
            )}
          </View>
        ) : (
          <View style={styles.artworkWrap}>
            <View style={styles.artworkShadow}>
              <CoverArt uri={coverUri} size={292} radius={22} />
            </View>
            <EqualizerBars playing={playing} bars={5} size={22} color={trackAccent} />
            <View style={styles.metaRow}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.trackTitle, { textAlign: dynAlign }]} numberOfLines={1}>{normalizePersian(track.title)}</Text>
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
                      {index < all.length - 1 ? <Text style={styles.artistName}>، </Text> : null}
                    </React.Fragment>
                  ))}
                </View>
              </View>
              {onToggleLike && (
                <Pressable
                  onPress={onToggleLike}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  style={styles.heartBtn}
                >
                  <Ionicons name={liked ? 'heart' : 'heart-outline'} size={24} color={liked ? theme.danger : theme.fg} />
                </Pressable>
              )}
            </View>
          </View>
        )}

        {/* Scrubber + Primary Controls + Clean 3-Item Dock */}
        <View style={styles.bottomBlock}>
          <View style={styles.scrubberBlock}>
            {/* One rail, a real thumb, and a 32px touch strip: the previous 5px line
                had no grab target, so in practice the timeline could not be moved —
                and a thin green line with invisible ends told nothing about where
                the track starts or finishes. */}
            <View
              style={[styles.scrubberHit, { direction: 'ltr' }]}
              onLayout={({ nativeEvent }) => setBarWidth(nativeEvent.layout.width)}
              onStartShouldSetResponder={() => true}
              onMoveShouldSetResponder={() => true}
              onResponderTerminationRequest={() => false}
              onResponderGrant={(event) => seekFromX(event.nativeEvent.locationX, false)}
              onResponderMove={(event) => seekFromX(event.nativeEvent.locationX, true)}
              onResponderRelease={(event) => seekFromX(event.nativeEvent.locationX, true)}
              accessibilityRole="adjustable"
              accessibilityLabel={lang === 'fa' ? 'نوار پخش' : 'Playback position'}
              accessibilityValue={{
                min: 0,
                max: Math.round(clock.durationMs / 1000),
                now: Math.round((dragMs ?? clock.positionMs) / 1000),
              }}
            >
              <View style={[styles.scrubberTrack, { direction: 'ltr' }]}>
                <View style={[styles.scrubberFill, { width: Math.round(shownProgress * barWidth) }]} />
              </View>
              <View style={[styles.scrubberThumb, { left: Math.round(shownProgress * barWidth) - 7 }]} />
            </View>
            <View style={styles.timeRow}>
              <Text style={styles.timeText}>{formatDuration(Math.floor(clock.positionMs / 1000), LOCALE)}</Text>
              {(sleepMinutes > 0 || stopAfterTrack) && (
                <Text style={styles.sleepBadge}>
                  {stopAfterTrack
                    ? (lang === 'fa' ? 'توقف بعد این ترک' : 'Stop after track')
                    : `${lang === 'fa' ? 'خواب:' : 'Sleep:'} ${toPersianDigits(sleepMinutes)}${lang === 'fa' ? 'د' : 'm'}`}
                </Text>
              )}
              <Text style={styles.timeText}>{formatDuration(Math.floor(clock.durationMs / 1000), LOCALE)}</Text>
            </View>
          </View>

          <View style={styles.controlsRow}>
            {track.id.startsWith('pod-') ? (
              <Pressable accessibilityLabel="-15s" onPress={() => onSeekTo(Math.max(0, clock.positionMs - 15_000))} style={styles.secondaryIcon}>
                <Ionicons name="play-back-outline" size={20} color={theme.accent} />
                <Text style={{ color: theme.accent, fontSize: 10, fontWeight: '700' }}>-15s</Text>
              </Pressable>
            ) : (
              <Pressable accessibilityLabel={tr('shuffle')} onPress={() => engine.toggleShuffle()} style={styles.secondaryIcon}>
                <Ionicons name="shuffle" size={22} color={shuffle ? theme.accent : theme.muted} />
              </Pressable>
            )}
            <Pressable accessibilityLabel={tr('previous')} onPress={() => { engine.prev(); }} style={styles.transportBtn}>
              <Ionicons name="play-skip-back" size={30} color={theme.fg} />
            </Pressable>
            <Pressable
              accessibilityLabel={playing ? tr('pause') : tr('play')}
              onPress={() => { if (playing) engine.pause(); else engine.play(); }}
              style={styles.playBtn}
            >
              <Ionicons name={playing ? 'pause' : 'play'} size={32} color={theme.onAccent} />
            </Pressable>
            <Pressable accessibilityLabel={tr('next')} onPress={() => { engine.next(); }} style={styles.transportBtn}>
              <Ionicons name="play-skip-forward" size={30} color={theme.fg} />
            </Pressable>
            {track.id.startsWith('pod-') ? (
              <Pressable accessibilityLabel="+30s" onPress={() => onSeekTo(Math.min(clock.durationMs, clock.positionMs + 30_000))} style={styles.secondaryIcon}>
                <Ionicons name="play-forward-outline" size={20} color={theme.accent} />
                <Text style={{ color: theme.accent, fontSize: 10, fontWeight: '700' }}>+30s</Text>
              </Pressable>
            ) : (
              <Pressable accessibilityLabel={repeatLabel(repeat)} onPress={() => engine.setRepeat(nextRepeatMode(repeat))} style={styles.secondaryIcon}>
                <Ionicons name={repeat === 'one' ? 'repeat-outline' : 'repeat'} size={22} color={repeat !== 'off' ? theme.accent : theme.muted} />
              </Pressable>
            )}
          </View>

          {/* Clean 3-Action Bottom Dock */}
          <View style={[styles.dockRow, { flexDirection: rowDir }]}>
            <Pressable
              onPress={() => setPanelMode((mMode) => (mMode === 'lyrics' ? 'art' : 'lyrics'))}
              style={styles.dockItem}
            >
              <Ionicons name="musical-notes-outline" size={18} color={showLyrics ? theme.accent : theme.muted} />
              <Text style={[styles.dockLabel, showLyrics && { color: theme.accent }]}>{m.lyricsTab}</Text>
            </Pressable>
            <Pressable onPress={() => setShowQueueSheet(true)} style={styles.dockItem}>
              <Ionicons name="list-outline" size={18} color={theme.muted} />
              <Text style={styles.dockLabel}>{m.queueTab}</Text>
            </Pressable>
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
          <View style={styles.toolsSheet}>
            <Text style={styles.toolsTitle}>{m.toolsTitle}</Text>
            <View style={[styles.toolsGrid, { flexDirection: rowDir }]}>
              <Pressable onPress={() => { setCarMode((c) => !c); setShowToolsSheet(false); }} style={styles.toolTile}>
                <Ionicons name="car-sport-outline" size={20} color={carMode ? theme.accent : theme.fg} />
                <Text style={styles.toolText}>{m.carMode}</Text>
              </Pressable>
              <Pressable onPress={() => { setPanelMode('comments'); setShowToolsSheet(false); }} style={styles.toolTile}>
                <Ionicons name="chatbubble-ellipses-outline" size={20} color={theme.fg} />
                <Text style={styles.toolText}>{m.commentsTitle} ({num(comments.length)})</Text>
              </Pressable>
              <Pressable onPress={cycleSleepTimer} style={styles.toolTile}>
                <Ionicons name="moon-outline" size={20} color={sleepMinutes > 0 ? theme.accent : theme.fg} />
                <Text style={styles.toolText}>{sleepMinutes > 0 ? `${num(sleepMinutes)}m` : m.sleepTimer}</Text>
              </Pressable>
              <Pressable onPress={() => { setStopAfterTrack((v) => !v); setShowToolsSheet(false); }} style={styles.toolTile}>
                <Ionicons name="stop-circle-outline" size={20} color={stopAfterTrack ? theme.accent : theme.fg} />
                <Text style={styles.toolText}>{lang === 'fa' ? 'توقف بعد این ترک' : 'Stop After Track'}</Text>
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
                  void Share.share({
                    message: `🎵 ${normalizePersian(track.title)} — ${normalizePersian(track.artistName)}\njamiomusic://track/${track.id}`,
                  }).catch(() => {});
                }}
                style={styles.toolTile}
              >
                <Ionicons name="link-outline" size={20} color={theme.accent} />
                <Text style={styles.toolText}>{lang === 'fa' ? 'لینک آهنگ' : 'Share Link'}</Text>
              </Pressable>
              <Pressable
                disabled={downloadingDirect}
                onPress={() => {
                  setDownloadingDirect(true);
                  void downloadTrackDirect(track, authHeaders())
                    .then(() => setDownloadDone(true))
                    .catch(() => { })
                    .finally(() => setDownloadingDirect(false));
                }}
                style={styles.toolTile}
              >
                <Ionicons name={downloadDone ? 'checkmark-done' : 'download-outline'} size={20} color={downloadDone ? theme.accent : theme.fg} />
                <Text style={styles.toolText}>{downloadDone ? m.downloaded : m.directDownload}</Text>
              </Pressable>
              {playlists.length > 0 && (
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
              <Pressable
                onPress={() => {
                  setShowToolsSheet(false);
                  void fetch(apiUrl(`/api/v1/tracks/${encodeURIComponent(track.id)}/radio?limit=20`))
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d: { tracks?: Track[] } | null) => {
                      if (d?.tracks?.length) {
                        engine.setQueue([track, ...d.tracks], 0);
                        engine.play();
                      }
                    })
                    .catch(() => { });
                }}
                style={styles.toolTile}
              >
                <Ionicons name="radio-outline" size={20} color={theme.accent} />
                <Text style={styles.toolText}>{lang === 'fa' ? 'رادیو این آهنگ' : 'Track Radio'}</Text>
              </Pressable>
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 16 }}>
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
                <Text style={{ color: theme.muted, fontSize: 12 }}>پروفایل اکولایزر</Text>
                <Pressable
                  onPress={() => {
                    const next = !bassBoost;
                    setBassBoost(next);
                    (NativeModules as { JamioMedia?: { setBassBoost?: (s: number) => void } })
                      .JamioMedia?.setBassBoost?.(next ? 700 : 0);
                    persistActiveRouteAudio(eqPreset, eqBands, next, reverbPreset);
                  }}
                  style={[styles.miniPill, bassBoost && styles.miniPillOn]}
                >
                  <Ionicons name="pulse-outline" size={13} color={bassBoost ? theme.onAccent : theme.fg} />
                  <Text style={[styles.miniPillText, bassBoost && { color: theme.onAccent }]}>Bass Boost</Text>
                </Pressable>
              </View>
              <View style={{ flexDirection: rowDir, justifyContent: 'center', flexWrap: 'wrap', gap: 6 }}>
                {(
                  [
                    { key: 'flat', label: 'عادی' },
                    { key: 'bass', label: 'بیس قوی' },
                    { key: 'pop', label: 'پاپ' },
                    { key: 'vocal', label: 'وکال' },
                    { key: 'classic', label: 'سنتی' },
                  ] as const
                ).map((eq) => (
                  <Pressable
                    key={eq.key}
                    onPress={() => {
                      const nextBands = EQ_PRESET_BANDS[eq.key];
                      setEqPreset(eq.key);
                      setEqBands(nextBands);
                      (NativeModules as { JamioMedia?: { setEqualizerPreset?: (p: string) => void } })
                        .JamioMedia?.setEqualizerPreset?.(eq.key);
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
                {EQ_BAND_LABELS.map((label, idx) => {
                  const val = eqBands[idx] ?? 0;
                  const stepBand = (delta: number) => {
                    const next = eqBands.map((v, i) => (i === idx ? Math.max(-1, Math.min(1, Number((v + delta).toFixed(2)))) : v));
                    setEqBands(next);
                    (NativeModules as { JamioMedia?: { setEqualizerBands?: (b: number[]) => void } })
                      .JamioMedia?.setEqualizerBands?.(next);
                    persistActiveRouteAudio(eqPreset, next, bassBoost, reverbPreset);
                  };
                  return (
                    <View key={label} style={{ flex: 1, alignItems: 'center', gap: 3 }}>
                      <Pressable onPress={() => stepBand(0.25)} style={[styles.miniPill, { paddingHorizontal: 8, paddingVertical: 3 }]}>
                        <Text style={styles.miniPillText}>+</Text>
                      </Pressable>
                      <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '700' }}>
                        {val > 0 ? `+${Math.round(val * 10)}` : Math.round(val * 10)}
                      </Text>
                      <Pressable onPress={() => stepBand(-0.25)} style={[styles.miniPill, { paddingHorizontal: 8, paddingVertical: 3 }]}>
                        <Text style={styles.miniPillText}>-</Text>
                      </Pressable>
                      <Text style={{ color: theme.muted, fontSize: 10 }}>{label}</Text>
                    </View>
                  );
                })}
              </View>
              <View style={{ flexDirection: rowDir, justifyContent: 'center', flexWrap: 'wrap', gap: 6, paddingTop: 2 }}>
                {(
                  [
                    { key: 'none', label: 'فضای عادی' },
                    { key: 'smallroom', label: 'اتاق' },
                    { key: 'mediumhall', label: 'سالن' },
                    { key: 'largehall', label: 'کنسرت' },
                  ] as const
                ).map((rev) => (
                  <Pressable
                    key={rev.key}
                    onPress={() => {
                      setReverbPreset(rev.key);
                      (NativeModules as { JamioMedia?: { setReverbPreset?: (p: string) => void } })
                        .JamioMedia?.setReverbPreset?.(rev.key);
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
              <Text style={{ color: theme.muted, fontSize: 11 }}>
                {audioRoute.route === 'bluetooth' ? '🎧' : audioRoute.route === 'wired' ? '🔌' : '🔊'} {audioRoute.name}
              </Text>
              <Text style={{ color: theme.muted, fontSize: 11 }}>
                {lang === 'fa' ? 'کیفیت' : 'Quality'}: {num(track.qualityBitrate || 128)} kbps
              </Text>
            </View>
          </View>
        </Pressable>
      </Modal>

      <QueueSheetModal visible={showQueueSheet} engine={engine} trackById={trackById} onClose={() => setShowQueueSheet(false)} />
      <ShareCardModal
        visible={showShareCard}
        track={track}
        coverUri={coverUri ?? undefined}
        lyricLine={activeIndex >= 0 ? cues[activeIndex]?.text : undefined}
        onClose={() => setShowShareCard(false)}
      />

      <Modal visible={showPlaylistPicker} animationType="fade" transparent onRequestClose={() => setShowPlaylistPicker(false)}>
        <View style={styles.pickerBackdrop}>
          <View style={styles.pickerCard}>
            <View style={styles.cardHeaderRow}>
              <Text style={styles.cardHeading}>افزودن به پلی‌لیست</Text>
              <Pressable onPress={() => setShowPlaylistPicker(false)}>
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

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse', alignStart: 'left' | 'right') => StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 22, paddingTop: 42, paddingBottom: 24, justifyContent: 'space-between' },
  header: { flexDirection: rowDir, justifyContent: 'space-between', alignItems: 'center' },
  headerCenter: { flexDirection: rowDir, alignItems: 'center', gap: 8, maxWidth: '65%' },
  headerTitle: { color: theme.muted, fontSize: 13, fontWeight: '700' },
  iconPill: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: theme.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  artworkWrap: { alignItems: 'center', gap: 22 },
  artworkShadow: {
    shadowColor: '#000',
    shadowOpacity: 0.6,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 14 },
    elevation: 14,
  },
  creditRow: { flexDirection: rowDir, flexWrap: 'wrap', alignItems: 'center' },
  metaRow: { width: '100%', flexDirection: rowDir, alignItems: 'center', gap: 12 },
  trackTitle: { color: theme.fg, fontSize: 21, fontWeight: '800', textAlign: alignStart },
  artistName: { color: theme.accent, fontSize: 15, fontWeight: '600', textAlign: alignStart, marginTop: 4 },
  heartBtn: { padding: 6 },
  glassCard: {
    flex: 1,
    marginVertical: 14,
    padding: 16,
    borderRadius: 20,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  cardHeaderRow: { flexDirection: rowDir, justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  cardHeading: { color: theme.fg, fontSize: 14, fontWeight: '800' },
  miniPill: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: theme.surfaceElevated,
  },
  miniPillOn: { backgroundColor: theme.accent },
  miniPillText: { color: theme.fg, fontSize: 12, fontWeight: '700' },
  lyricsLine: { color: theme.muted, fontSize: 15, textAlign: 'center', paddingVertical: 4 },
  lyricsActiveLine: { color: theme.fg, fontSize: 17, fontWeight: '800' },
  translatedLine: { color: theme.accent, fontSize: 12, textAlign: 'center' },
  emptyText: { color: theme.muted, textAlign: 'center', marginTop: 32 },
  bottomBlock: { gap: 16 },
  scrubberBlock: { gap: 6 },
  scrubberHit: { height: 32, justifyContent: 'center' },
  scrubberTrack: { height: 6, borderRadius: 3, backgroundColor: theme.border, overflow: 'hidden' },
  // `left` resolves to the node's start edge, so in RTL the fill grows from the
  // right — the same origin the thumb uses. Both agree with the tap mapping above.
  scrubberFill: { position: 'absolute', left: 0, top: 0, height: 6, borderRadius: 3, backgroundColor: theme.accent },
  scrubberThumb: { position: 'absolute', top: 9, width: 14, height: 14, borderRadius: 7, backgroundColor: theme.fg, borderWidth: 3, borderColor: theme.accent },
  timeRow: { flexDirection: rowDir, justifyContent: 'space-between', alignItems: 'center' },
  timeText: { color: theme.muted, fontSize: 12, fontVariant: ['tabular-nums'] },
  sleepBadge: { color: theme.accent, fontSize: 11, fontWeight: '700' },
  controlsRow: { flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 8 },
  secondaryIcon: { padding: 10 },
  transportBtn: { padding: 10 },
  playBtn: {
    width: 70,
    height: 70,
    borderRadius: 35,
    backgroundColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: theme.accent,
    shadowOpacity: 0.45,
    shadowRadius: 16,
    elevation: 10,
  },
  dockRow: {
    flexDirection: rowDir,
    justifyContent: 'space-around',
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: theme.border,
  },
  dockItem: { alignItems: 'center', gap: 4, paddingVertical: 6, paddingHorizontal: 14 },
  dockLabel: { color: theme.muted, fontSize: 11, fontWeight: '700' },
  sheetBackdrop: { flex: 1, backgroundColor: theme.overlay, justifyContent: 'flex-end' },
  toolsSheet: {
    backgroundColor: theme.card,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderColor: theme.border,
    padding: 20,
    gap: 16,
  },
  toolsTitle: { color: theme.fg, fontSize: 15, fontWeight: '800', textAlign: 'center' },
  toolsGrid: { flexDirection: rowDir, flexWrap: 'wrap', gap: 10 },
  toolTile: {
    width: '31%',
    backgroundColor: theme.surfaceElevated,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 8,
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderColor: theme.border,
  },
  toolText: { color: theme.fg, fontSize: 11, fontWeight: '700', textAlign: 'center' },
  carWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 },
  carTitle: { color: theme.fg, fontSize: 28, fontWeight: '800', textAlign: 'center' },
  carArtist: { color: theme.accent, fontSize: 18, fontWeight: '700', textAlign: 'center' },
  carControls: { flexDirection: rowDir, alignItems: 'center', gap: 28, marginTop: 18 },
  carBtn: {
    width: 72, height: 72, borderRadius: 36, backgroundColor: theme.card,
    borderWidth: 1, borderColor: theme.border, alignItems: 'center', justifyContent: 'center',
  },
  carPlayBtn: {
    width: 92, height: 92, borderRadius: 46, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center',
  },
  commentInputRow: { flexDirection: rowDir, gap: 8, marginBottom: 12 },
  commentInput: {
    flex: 1, backgroundColor: theme.bg, borderWidth: 1, borderColor: theme.border, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 8, color: theme.fg, fontSize: 13, textAlign: alignStart,
  },
  commentSendBtn: {
    width: 40, height: 40, borderRadius: 10, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center',
  },
  commentRow: { flexDirection: rowDir, alignItems: 'flex-start', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: theme.border },
  commentTime: { color: theme.accent, fontSize: 12, fontWeight: '800', minWidth: 42, textAlign: 'center' },
  commentAuthor: { color: theme.muted, fontSize: 11, textAlign: alignStart },
  commentBody: { color: theme.fg, fontSize: 13, textAlign: alignStart, marginTop: 2 },
  pickerBackdrop: { flex: 1, backgroundColor: theme.overlay, justifyContent: 'center', padding: 22 },
  pickerCard: { backgroundColor: theme.card, borderRadius: 18, borderWidth: 1, borderColor: theme.border, padding: 16, gap: 10 },
  pickerStatus: { color: theme.accent, fontSize: 12, textAlign: alignStart },
  pickerRow: {
    paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, backgroundColor: theme.surfaceElevated,
    flexDirection: rowDir, justifyContent: 'space-between', alignItems: 'center',
  },
  pickerName: { color: theme.fg, fontSize: 13, fontWeight: '700' },
});
