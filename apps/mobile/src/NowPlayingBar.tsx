/**
 * Compact persistent player, docked above the tab bar.
 *
 * It subscribes to the 1 Hz position store itself, so a ticking position never
 * re-renders the whole app — only this bar repaints.
 *
 * Cinematic Dark: artwork-forward row, an accent hairline seek bar fused to the
 * bottom edge, and its own elevation layer so it reads as a separate surface from
 * the tab bar beneath it. Playback logic (expo-av engine calls, swipe to change
 * track, tap-to-seek) is untouched.
 */
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from './ui/Icon';
import { PlayerEngine, type Track } from '@jamiomusic/core';
import { absoluteUrl } from './config';
import { accessibleSeekSeconds } from './accessible-seek';
import { CoverArt } from './CoverArt';
import { EqualizerBars } from './EqualizerBars';
import { useAppLang } from './i18n';
import { useAppTheme } from './theme';
import { ELEVATION, FONT, RADIUS, SPACE, TYPE, typeStyle } from './ui/tokens';
import type { PositionStore, Store } from './usePlayback';

export interface NowPlayingBarProps {
  track: Track;
  playing: boolean;
  shuffle?: boolean;
  liked?: boolean;
  engine: PlayerEngine;
  position: PositionStore;
  /** expo-av buffering store; true while a cold stream is still being resolved. */
  buffering?: Store<boolean>;
  coverUri?: string | null;
  onSeek?: (seconds: number) => void;
  onNext?: () => void;
  onPrev?: () => void;
  onPressBar?: () => void;
  onToggleLike?: () => void;
  /**
   * Start playback. The bar must not call `engine.play()` alone: a restored
   * now-playing row has no queue, so that call flips the UI and the media session
   * to "playing" while nothing is loaded (silence, forever). App seeds a queue
   * first and passes that here.
   */
  onResume?: () => void;
}

export function NowPlayingBar({
  track, playing, liked, engine, position, buffering, coverUri, onSeek, onNext, onPrev, onPressBar, onToggleLike, onResume,
}: NowPlayingBarProps) {
  const { lang, isRTL, rowDir, alignStart, m, text } = useAppLang();
  const { theme } = useAppTheme();
  const [clock, setClock] = useState(() => position.getSnapshot());
  useEffect(() => position.subscribe(() => setClock(position.getSnapshot())), [position]);
  // Only this leaf subscribes to buffering, so a cold resolve does not re-render
  // the whole screen — but the listener still sees why nothing is audible yet.
  const [isBuffering, setIsBuffering] = useState(() => buffering?.getSnapshot() ?? false);
  useEffect(() => {
    if (!buffering) return;
    setIsBuffering(buffering.getSnapshot());
    return buffering.subscribe(() => setIsBuffering(buffering.getSnapshot()));
  }, [buffering]);

  const handleNext = () => {
    if (onNext) onNext();
    else { engine.next(); engine.play(); }
  };
  const handlePrev = () => {
    if (onPrev) onPrev();
    else { engine.prev(); engine.play(); }
  };

  const isRTLRef = useRef(isRTL);
  const nextRef = useRef(handleNext);
  const prevRef = useRef(handlePrev);
  const pressBarRef = useRef(onPressBar);
  isRTLRef.current = isRTL;
  nextRef.current = handleNext;
  prevRef.current = handlePrev;
  pressBarRef.current = onPressBar;

  const swipeResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        (Math.abs(g.dx) > 18 && Math.abs(g.dx) > Math.abs(g.dy)) || g.dy < -20,
      onPanResponderRelease: (_, g) => {
        if (g.dy < -36 && Math.abs(g.dy) > Math.abs(g.dx)) {
          pressBarRef.current?.();
          return;
        }
        if (Math.abs(g.dx) > 48) {
          const goNext = isRTLRef.current ? g.dx > 0 : g.dx < 0;
          if (goNext) nextRef.current();
          else prevRef.current();
        }
      },
    }),
  ).current;

  const totalMs = clock.durationMs > 0 ? clock.durationMs : Math.max(0, (track.duration ?? 0) * 1000);
  const progress = totalMs > 0 ? Math.max(0, Math.min(1, clock.positionMs / totalMs)) : 0;
  const src = coverUri || absoluteUrl(track.coverUrl);
  const barRef = useRef<View>(null);
  const barMetricsRef = useRef({ left: 0, width: 0 });
  const measureMiniBar = () => {
    barRef.current?.measureInWindow((x, _y, w) => {
      if (w > 0) barMetricsRef.current = { left: x, width: w };
    });
  };

  return (
    <View style={[styles.dock, { marginHorizontal: SPACE.md, marginBottom: SPACE.sm }]} {...swipeResponder.panHandlers}>
      <LinearGradient
        colors={[theme.surfaceElevated, theme.card]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[
          styles.card,
          {
            borderColor: playing ? `${theme.accent}59` : theme.border,
          },
        ]}
      >
        {/* Accent edge at the top: the playing state is visible from across the room. */}
        <View style={[styles.accentEdge, { backgroundColor: playing ? theme.accent : 'transparent' }]} />
        <Pressable
          onPress={onPressBar}
          accessibilityRole="button"
          accessibilityLabel={`${m.nowPlaying}: ${text(track.title)}`}
          style={({ pressed }) => [styles.cardRow, { flexDirection: rowDir }, pressed && { opacity: 0.86 }]}
        >
          <View style={{ flexDirection: rowDir, alignItems: 'center', flex: 1, gap: SPACE.md, minWidth: 0 }}>
            <CoverArt uri={src} size={48} radius={RADIUS.sm} />
            <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-start', gap: SPACE.xxs }}>
              <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6, maxWidth: '100%' }}>
                <EqualizerBars playing={playing && !isBuffering} size={11} color={theme.accent} />
                <Text numberOfLines={1} style={[styles.title, typeStyle(TYPE.bodyStrong), { color: theme.fg, flexShrink: 1, textAlign: alignStart }]}>
                  {text(track.title)}
                </Text>
              </View>
              <Text numberOfLines={1} style={[styles.artist, typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
                {playing && isBuffering ? `${text(track.artistName)} — ${m.preparingStream}` : text(track.artistName)}
              </Text>
            </View>
          </View>

          <View style={[styles.actions, { flexDirection: rowDir }]}>
            {onToggleLike && (
              <Pressable
                accessibilityLabel={lang === 'fa' ? (liked ? 'برداشتن پسند' : 'پسندیدن') : liked ? 'Unlike' : 'Like'}
                accessibilityRole="button"
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                onPress={onToggleLike}
                style={styles.iconBtn}
              >
                <Ionicons name={liked ? 'heart' : 'heart-outline'} size={20} color={liked ? theme.danger : theme.muted} />
              </Pressable>
            )}
            {/* Transport: the RIGHT button is always "next" (the owner's rule).
                `direction` is iOS-only, so on Android an RTL container still lays
                a `row` out right-to-left: the children are mirrored for fa and
                every button keeps the glyph that matches its handler. */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}>
              {isRTL ? (
                <Pressable
                  accessibilityLabel={lang === 'fa' ? 'بعدی' : 'Next'}
                  accessibilityRole="button"
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                  onPress={handleNext}
                  style={styles.iconBtn}
                >
                  <Ionicons name="play-skip-forward" size={20} color={theme.fg} />
                </Pressable>
              ) : (
                <Pressable
                  accessibilityLabel={lang === 'fa' ? 'قبلی' : 'Previous'}
                  accessibilityRole="button"
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                  onPress={handlePrev}
                  style={styles.iconBtn}
                >
                  <Ionicons name="play-skip-back" size={20} color={theme.fg} />
                </Pressable>
              )}
              <Pressable
                accessibilityLabel={playing && isBuffering ? m.preparingStream : lang === 'fa' ? (playing ? 'توقف' : 'پخش') : playing ? 'Pause' : 'Play'}
                accessibilityRole="button"
                accessibilityState={{ selected: playing }}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                onPress={() => {
                if (playing) { engine.pause(); return; }
                if (onResume) { onResume(); return; }
                engine.play();
              }}
                style={[styles.playBtn, { backgroundColor: theme.accent }]}
              >
                {playing && isBuffering ? (
                  <ActivityIndicator size="small" color={theme.onAccent} />
                ) : (
                  <Ionicons name={playing ? 'pause' : 'play'} size={22} color={theme.onAccent} />
                )}
              </Pressable>
              {isRTL ? (
                <Pressable
                  accessibilityLabel={lang === 'fa' ? 'قبلی' : 'Previous'}
                  accessibilityRole="button"
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
                  onPress={handlePrev}
                  style={styles.iconBtn}
                >
                  <Ionicons name="play-skip-back" size={20} color={theme.fg} />
                </Pressable>
              ) : (
                <Pressable
                  accessibilityLabel={lang === 'fa' ? 'بعدی' : 'Next'}
                  accessibilityRole="button"
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
                  onPress={handleNext}
                  style={styles.iconBtn}
                >
                  <Ionicons name="play-skip-forward" size={20} color={theme.fg} />
                </Pressable>
              )}
            </View>
          </View>
        </Pressable>

        {/* Integrated bottom hairline seek bar — the whole width is the target. */}
        <Pressable
          ref={barRef}
          accessibilityRole="adjustable"
          accessibilityLabel={m.nowPlaying}
          accessibilityState={{ disabled: !onSeek || totalMs <= 0 }}
          accessibilityActions={onSeek && totalMs > 0 ? [{ name: 'increment' }, { name: 'decrement' }] : []}
          onAccessibilityAction={({ nativeEvent }) => {
            const seconds = accessibleSeekSeconds(nativeEvent.actionName, clock.positionMs, totalMs);
            if (seconds !== null) onSeek?.(seconds);
          }}
          accessibilityValue={{ min: 0, max: Math.round(totalMs / 1000), now: Math.round(clock.positionMs / 1000) }}
          hitSlop={{ top: 8, bottom: 4 }}
          onLayout={({ nativeEvent }) => {
            barMetricsRef.current.width = nativeEvent.layout.width;
            measureMiniBar();
          }}
          onPress={(event) => {
            if (!onSeek || totalMs <= 0) return;
            const { left, width } = barMetricsRef.current;
            const w = width || 1;
            const rawRatio = width > 0 && left >= 0
              ? Math.max(0, Math.min(1, (event.nativeEvent.pageX - left) / w))
              : Math.max(0, Math.min(1, event.nativeEvent.locationX / w));
            const ratio = isRTL ? 1 - rawRatio : rawRatio;
            onSeek((ratio * totalMs) / 1000);
          }}
          style={styles.progressHit}
        >
          <View
            style={[
              styles.progressTrack,
              { backgroundColor: theme.border, flexDirection: isRTL ? 'row' : 'row-reverse' },
            ]}
          >
            <View style={[styles.progressFill, { backgroundColor: theme.accent, flex: progress }]} />
            <View style={{ flex: Math.max(0, 1 - progress) }} />
          </View>
        </Pressable>
      </LinearGradient>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: {},
  card: {
    borderRadius: RADIUS.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    ...(ELEVATION.floating as object),
  },
  accentEdge: {
    height: 2,
    width: '100%',
  },
  cardRow: {
    alignItems: 'center',
    paddingHorizontal: SPACE.sm,
    paddingTop: SPACE.xs,
    paddingBottom: SPACE.xs,
    gap: SPACE.sm,
  },
  title: {
    fontFamily: FONT.semi,
  },
  artist: {
    fontFamily: FONT.regular,
    marginTop: 1,
  },
  actions: {
    alignItems: 'center',
    // xxs packed prev/play/next into one blob; xs gives each thumb a gap while
    // still fitting four 44px targets beside the title on a 360dp screen.
    gap: SPACE.xs,
  },
  playBtn: {
    width: 48, // compact bar: a 48px accent FAB so the primary control clears the 48px floor
    height: 48,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressHit: { paddingTop: SPACE.xxs },
  progressTrack: {
    height: 3,
    overflow: 'hidden',
  },
  progressFill: {
    height: 3,
  },
});
