/**
 * Floating mini player, docked above the tab bar.
 *
 * It subscribes to the 1 Hz position store itself, so a ticking position never
 * re-renders the whole app — only this bar repaints.
 */
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { PlayerEngine, type Track } from '@jamiomusic/core';
import { absoluteUrl } from './config';
import { CoverArt } from './CoverArt';
import { EqualizerBars } from './EqualizerBars';
import { useAppLang } from './i18n';
import { useAppTheme } from './theme';
import { FONT, RADIUS, SPACE, TYPE } from './ui/tokens';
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
  onPressBar?: () => void;
  onToggleLike?: () => void;
}

export function NowPlayingBar({
  track, playing, liked, engine, position, buffering, coverUri, onSeek, onPressBar, onToggleLike,
}: NowPlayingBarProps) {
  const { isRTL, rowDir, alignStart, m, text } = useAppLang();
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

  const swipeResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        (Math.abs(g.dx) > 18 && Math.abs(g.dx) > Math.abs(g.dy)) || g.dy < -20,
      onPanResponderRelease: (_, g) => {
        if (g.dy < -36 && Math.abs(g.dy) > Math.abs(g.dx)) {
          onPressBar?.();
          return;
        }
        if (Math.abs(g.dx) > 48) {
          const goNext = isRTL ? g.dx > 0 : g.dx < 0;
          if (goNext) engine.next();
          else engine.prev();
        }
      },
    }),
  ).current;

  const progress = clock.durationMs > 0 ? Math.min(1, clock.positionMs / clock.durationMs) : 0;
  const src = coverUri || absoluteUrl(track.coverUrl);
  const barWidth = useRef(0);

  return (
    <View style={{ marginHorizontal: SPACE.md, marginBottom: SPACE.sm }} {...swipeResponder.panHandlers}>
      <Pressable
        onPress={onPressBar}
        accessibilityRole="button"
        accessibilityLabel={m.nowPlaying}
        style={[
          styles.card,
          {
            flexDirection: rowDir,
            backgroundColor: theme.glass,
            borderColor: theme.border,
          },
        ]}
      >
        <View style={{ flexDirection: rowDir, alignItems: 'center', flex: 1, gap: SPACE.md, minWidth: 0 }}>
          <CoverArt uri={src} size={46} radius={RADIUS.sm} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6 }}>
              <EqualizerBars playing={playing} size={11} color={theme.accent} />
              <Text numberOfLines={1} style={[styles.title, { color: theme.fg, flexShrink: 1, textAlign: alignStart }]}>
                {text(track.title)}
              </Text>
            </View>
            <Text numberOfLines={1} style={[styles.artist, { color: theme.muted, textAlign: alignStart }]}>
              {playing && isBuffering ? `${text(track.artistName)} — ${m.preparingStream}` : text(track.artistName)}
            </Text>
          </View>
        </View>

        <View style={[styles.actions, { flexDirection: rowDir }]}>
          {onToggleLike && (
            <Pressable
              accessibilityLabel={liked ? 'Unlike' : 'Like'}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={onToggleLike}
              style={styles.iconBtn}
            >
              <Ionicons name={liked ? 'heart' : 'heart-outline'} size={19} color={liked ? theme.danger : theme.muted} />
            </Pressable>
          )}
          <Pressable
            accessibilityLabel={playing && isBuffering ? m.preparingStream : playing ? 'Pause' : 'Play'}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            onPress={() => { if (playing) engine.pause(); else engine.play(); }}
            style={[styles.playBtn, { backgroundColor: theme.accent }]}
          >
            {playing && isBuffering ? (
              <ActivityIndicator size="small" color={theme.onAccent} />
            ) : (
              <Ionicons name={playing ? 'pause' : 'play'} size={19} color={theme.onAccent} />
            )}
          </Pressable>
          <Pressable
            accessibilityLabel="Next"
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            onPress={() => { engine.next(); }}
            style={styles.iconBtn}
          >
            <Ionicons name="play-skip-forward" size={19} color={theme.fg} />
          </Pressable>
          <Pressable
            accessibilityLabel={m.nowPlaying}
            hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
            onPress={onPressBar}
            style={styles.iconBtn}
          >
            <Ionicons name="chevron-up" size={17} color={theme.muted} />
          </Pressable>
        </View>
      </Pressable>

      {/* The hairline is the only seek affordance the mini player has: `onSeek` was
          passed in and never used, so a listener had to open the full player to
          move the playhead. Tapping the bar now seeks. */}
      <Pressable
        accessibilityRole="adjustable"
        accessibilityLabel={m.nowPlaying}
        accessibilityValue={{ min: 0, max: Math.round(clock.durationMs / 1000), now: Math.round(clock.positionMs / 1000) }}
        hitSlop={{ top: 8, bottom: 8 }}
        onLayout={({ nativeEvent }) => { barWidth.current = nativeEvent.layout.width; }}
        onPress={(event) => {
          if (!onSeek || clock.durationMs <= 0) return;
          const width = barWidth.current || 1;
          const raw = Math.max(0, Math.min(1, event.nativeEvent.locationX / width));
          // Same origin as the rail: RTL measures from the right edge.
          const ratio = isRTL ? 1 - raw : raw;
          onSeek((ratio * clock.durationMs) / 1000);
        }}
        style={styles.progressHit}
      >
        <View style={[styles.progressTrack, { backgroundColor: theme.border }]}>
          <View style={[styles.progressFill, { backgroundColor: theme.accent, width: `${Math.round(progress * 100)}%` }]} />
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignItems: 'center',
    paddingHorizontal: SPACE.sm,
    paddingVertical: 8,
    gap: SPACE.sm,
    borderRadius: RADIUS.lg,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.34,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
    elevation: 14,
    overflow: 'hidden',
  },
  title: {
    fontFamily: FONT.semi,
    fontSize: TYPE.bodyStrong.fontSize - 1,
  },
  artist: {
    fontFamily: FONT.regular,
    fontSize: TYPE.caption.fontSize,
    marginTop: 1,
  },
  actions: {
    alignItems: 'center',
    gap: 2,
  },
  playBtn: {
    width: 40,
    height: 40,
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
    width: 34,
    height: 34,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressHit: { paddingVertical: 4 },
  progressTrack: {
    height: 3,
    marginTop: 6,
    marginHorizontal: 4,
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressFill: {
    height: 3,
    borderRadius: 3,
  },
});
