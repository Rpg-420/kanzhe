/**
 * Compact Spotify-style floating mini player docked above BottomTabs.
 * Observes the 1 Hz position store directly so ticks never re-render App.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { PlayerEngine, type Track } from '@jamiomusic/core';
import { absoluteUrl } from './config';
import { CoverArt } from './CoverArt';
import { EqualizerBars } from './EqualizerBars';
import { useAppLang } from './i18n';
import { useAppTheme, type Theme } from './theme';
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
  track, playing, liked, engine, position, buffering, coverUri, onPressBar, onToggleLike,
}: NowPlayingBarProps) {
  const { isRTL, rowDir, alignStart, m, text } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [clock, setClock] = useState(() => position.getSnapshot());
  useEffect(() => position.subscribe(() => setClock(position.getSnapshot())), [position]);
  // Only this leaf subscribes to buffering, so a cold resolve does not re-render
  // the whole screen — but the listener sees why nothing is audible yet.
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

  return (
    <View style={styles.container} {...swipeResponder.panHandlers}>
      <View style={[styles.card, { flexDirection: rowDir }]}>
        <Pressable onPress={onPressBar} accessibilityRole="button" accessibilityLabel={m.nowPlaying} style={[styles.main, { flexDirection: rowDir }]}>
          <CoverArt uri={src} size={44} radius={8} />
          <View style={styles.meta}>
            <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6 }}>
              <EqualizerBars playing={playing} size={11} color={theme.accent} />
              <Text numberOfLines={1} style={[styles.title, { flexShrink: 1, textAlign: alignStart }]}>{text(track.title)}</Text>
            </View>
            <Text numberOfLines={1} style={[styles.artist, { textAlign: alignStart }]}>
              {playing && isBuffering ? `${text(track.artistName)} — ${m.preparingStream}` : text(track.artistName)}
            </Text>
          </View>
        </Pressable>
        <View style={[styles.actions, { flexDirection: rowDir }]}>
          {onToggleLike && (
            <Pressable
              accessibilityLabel={liked ? 'Unlike' : 'Like'}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={onToggleLike}
              style={styles.nextBtn}
            >
              <Ionicons name={liked ? 'heart' : 'heart-outline'} size={19} color={liked ? theme.danger : theme.muted} />
            </Pressable>
          )}
          <Pressable
            accessibilityLabel={playing && isBuffering ? m.preparingStream : playing ? 'Pause' : 'Play'}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            onPress={() => { if (playing) engine.pause(); else engine.play(); }}
            style={styles.playBtn}
          >
            {playing && isBuffering ? (
              <ActivityIndicator size="small" color={theme.onAccent} />
            ) : (
              <Ionicons name={playing ? 'pause' : 'play'} size={18} color={theme.onAccent} />
            )}
          </Pressable>
          <Pressable
            accessibilityLabel="Next"
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            onPress={() => { engine.next(); }}
            style={styles.nextBtn}
          >
            <Ionicons name="play-skip-forward" size={19} color={theme.fg} />
          </Pressable>
        </View>
      </View>
      <View style={[styles.progressTrack, { flexDirection: rowDir }]}>
        <View style={[styles.progressFill, { width: `${Math.round(progress * 100)}%` }]} />
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  container: {
    marginHorizontal: 10,
    marginBottom: 6,
    borderRadius: 14,
    backgroundColor: theme.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.border,
    overflow: 'hidden',
  },
  card: {
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 10,
  },
  main: {
    flex: 1,
    alignItems: 'center',
    gap: 10,
  },
  meta: {
    flex: 1,
  },
  title: {
    color: theme.fg,
    fontSize: 14,
    fontWeight: '700',
  },
  artist: {
    color: theme.muted,
    fontSize: 12,
    marginTop: 2,
  },
  actions: {
    alignItems: 'center',
    gap: 6,
  },
  playBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nextBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressTrack: {
    height: 2.5,
    backgroundColor: theme.border,
  },
  progressFill: {
    height: 2.5,
    backgroundColor: theme.accent,
  },
});
