/** A catalogue row, memoised so position/state ticks skip unchanged rows. */
import { memo, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { type Track } from '@jamiomusic/core';
import { CoverArt } from './CoverArt';
import { EqualizerBars } from './EqualizerBars';
import { useAppLang } from './i18n';
import { normalizePersian } from './persian';
import { MOBILE_STRINGS, tr } from './strings';
import { useAppTheme, type Theme } from './theme';

export interface TrackRowProps {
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

const HIT_SLOP = { top: 8, bottom: 8, left: 8, right: 8 };

export const TrackRow = memo(function TrackRow({
  track, coverUri, isCurrent, liked, pinned,
  onPlay, onLike, onAddToPlaylist, onQueue, onPlayNext, onTogglePin,
}: TrackRowProps) {
  const { theme } = useAppTheme();
  const { rowDir, alignStart } = useAppLang();
  const styles = useMemo(() => createStyles(theme, rowDir), [theme, rowDir]);
  const likeLabel = liked ? MOBILE_STRINGS.unlikeTrack : MOBILE_STRINGS.likeTrack;

  return (
    <View style={[styles.row, isCurrent && styles.rowCurrent]}>
      <Pressable
        onPress={() => onPlay(track)}
        style={({ pressed }) => [styles.mainPress, pressed && styles.pressed]}
      >
        <View style={styles.coverWrap}>
          <CoverArt uri={coverUri || null} size={50} radius={10} />
          {isCurrent ? (
            <View style={styles.playingOverlay}>
              <EqualizerBars playing size={14} color={theme.accent} />
            </View>
          ) : null}
        </View>
        <View style={styles.meta}>
          <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }, isCurrent && styles.titleActive]}>
            {normalizePersian(track.title)}
          </Text>
          <Text numberOfLines={1} style={[styles.artist, { textAlign: alignStart }]}>
            {normalizePersian(track.artistName)}
          </Text>
        </View>
      </Pressable>

      <View style={styles.actions}>
        <Pressable
          accessibilityLabel={likeLabel}
          hitSlop={HIT_SLOP}
          onPress={() => onLike(track)}
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
        >
          <Ionicons
            name={liked ? 'heart' : 'heart-outline'}
            size={19}
            color={liked ? theme.danger : theme.muted}
          />
        </Pressable>
        <Pressable
          accessibilityLabel={MOBILE_STRINGS.addToPlaylist}
          hitSlop={HIT_SLOP}
          onPress={() => onAddToPlaylist(track)}
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
        >
          <Ionicons name="add-circle-outline" size={19} color={theme.muted} />
        </Pressable>
        <Pressable
          accessibilityLabel={MOBILE_STRINGS.playNext}
          hitSlop={HIT_SLOP}
          onPress={() => onPlayNext(track)}
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
        >
          <Ionicons name="play-forward-outline" size={18} color={theme.muted} />
        </Pressable>
        <Pressable
          accessibilityLabel={MOBILE_STRINGS.addToQueue}
          hitSlop={HIT_SLOP}
          onPress={() => onQueue(track)}
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
        >
          <Ionicons name="list-outline" size={19} color={theme.muted} />
        </Pressable>
        <Pressable
          accessibilityLabel={tr('offlineAction')}
          hitSlop={HIT_SLOP}
          onPress={() => onTogglePin(track)}
          style={({ pressed }) => [styles.iconBtn, pinned && styles.iconBtnActive, pressed && styles.pressed]}
        >
          <Ionicons
            name={pinned ? 'cloud-done' : 'cloud-download-outline'}
            size={18}
            color={pinned ? theme.accent : theme.muted}
          />
        </Pressable>
      </View>
    </View>
  );
});

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse') => StyleSheet.create({
  row: {
    flexDirection: rowDir,
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 10,
    marginBottom: 6,
    borderRadius: 14,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
    gap: 8,
  },
  rowCurrent: {
    borderColor: theme.accent,
    backgroundColor: theme.surfaceElevated,
  },
  mainPress: {
    flex: 1,
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 10,
    minWidth: 0,
  },
  coverWrap: {
    position: 'relative',
  },
  playingOverlay: {
    position: 'absolute',
    inset: 0,
    borderRadius: 10,
    backgroundColor: theme.overlay,
    alignItems: 'center',
    justifyContent: 'center',
  },
  meta: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: theme.fg,
    fontSize: 14,
    fontWeight: '700',
  },
  titleActive: {
    color: theme.accent,
  },
  artist: {
    color: theme.muted,
    fontSize: 12,
    marginTop: 3,
  },
  actions: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 4,
  },
  iconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnActive: {
    backgroundColor: theme.accentSoft,
  },
  pressed: {
    opacity: 0.72,
    transform: [{ scale: 0.96 }],
  },
});
