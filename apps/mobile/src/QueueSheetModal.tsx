/**
 * Live Playback Queue Manager Modal — view upcoming tracks and jump to any track.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { FONT } from './ui/tokens';
import { Ionicons } from '@expo/vector-icons';
import type { EngineTrack, PlayerEngine, PlayerState, Track } from '@jamiomusic/core';
import { directionStyle, useAppLang } from './i18n';
import { useAppTheme, type Theme } from './theme';

export function QueueSheetModal({
  visible,
  engine,
  trackById,
  onClose,
}: {
  visible: boolean;
  engine: PlayerEngine;
  trackById?: Map<string, Track>;
  onClose: () => void;
}) {
  const { isRTL, rowDir, alignStart, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [state, setState] = useState<PlayerState>(() => engine.getState());

  useEffect(() => {
    setState(engine.getState());
    return engine.subscribe((next) => {
      setState((prev) => (prev.queue === next.queue && prev.index === next.index ? prev : next));
    });
  }, [engine, visible]);

  const queue = state.queue;
  const currentIdx = state.index;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, directionStyle(isRTL)]}>
          <View style={[styles.topRow, { flexDirection: rowDir }]}>
            <Pressable
              onPress={onClose}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel={m.close}
              style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name="chevron-down" size={22} color={theme.fg} />
            </Pressable>
            <Text style={styles.title}>{m.liveQueueTitle} ({num(queue.length)})</Text>
            {queue.length > 0 ? (
              <Pressable
                onPress={() => {
                  engine.setQueue([], 0);
                  onClose();
                }}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={m.clearQueue}
                style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
              >
                <Ionicons name="trash-outline" size={18} color={theme.danger} />
              </Pressable>
            ) : (
              <View style={{ width: 44 }} />
            )}
          </View>

          <FlatList
            data={queue}
            keyExtractor={(item, i) => `${item.id}-${i}`}
            ListEmptyComponent={<Text style={styles.empty}>{m.emptyQueue}</Text>}
            renderItem={({ item, index }) => {
              const active = index === currentIdx;
              const full = trackById?.get(item.id) ?? (item as EngineTrack & Partial<Track>);
              const title = full.title ?? item.id;
              const artist = full.artistName ?? '';
              return (
                <View style={[styles.row, { flexDirection: rowDir }, active && styles.rowActive]}>
                  <Pressable
                    onPress={() => {
                      engine.playAt(index);
                      onClose();
                    }}
                    style={[styles.rowMain, { flexDirection: rowDir }]}
                  >
                    <Text style={styles.pos}>{num(index + 1)}</Text>
                    <View style={{ flex: 1 }}>
                      <Text numberOfLines={1} style={[styles.trackTitle, { textAlign: alignStart }, active && { color: theme.accent }]}>
                        {text(title)}
                      </Text>
                      {artist ? (
                        <Text numberOfLines={1} style={[styles.trackArtist, { textAlign: alignStart }]}>
                          {text(artist)}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                  <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 2 }}>
                    <Pressable
                      onPress={() => engine.moveQueue(index, index - 1)}
                      disabled={index === 0}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel={m.moveUp}
                      accessibilityState={{ disabled: index === 0 }}
                      style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', opacity: index === 0 ? 0.28 : 1 }}
                    >
                      <Ionicons name="chevron-up" size={17} color={theme.muted} />
                    </Pressable>
                    <Pressable
                      onPress={() => engine.moveQueue(index, index + 1)}
                      disabled={index === queue.length - 1}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel={m.moveDown}
                      accessibilityState={{ disabled: index === queue.length - 1 }}
                      style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', opacity: index === queue.length - 1 ? 0.28 : 1 }}
                    >
                      <Ionicons name="chevron-down" size={17} color={theme.muted} />
                    </Pressable>
                    <Pressable
                      onPress={() => engine.removeAt(index)}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      accessibilityRole="button"
                      accessibilityLabel={m.removeFromQueue}
                      style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
                    >
                      <Ionicons name="close-circle-outline" size={18} color={theme.muted} />
                    </Pressable>
                  </View>
                </View>
              );
            }}
          />
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: theme.overlay,
  },
  sheet: {
    maxHeight: '72%',
    backgroundColor: theme.surfaceElevated,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 28,
    gap: 12,
  },
  topRow: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  title: { color: theme.fg, fontSize: 15, fontFamily: FONT.black },
  empty: { color: theme.muted, textAlign: 'center', paddingVertical: 30 },
  row: {
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  rowActive: {
    backgroundColor: theme.accentSoft,
    borderRadius: 10,
    paddingHorizontal: 8,
  },
  rowMain: { flex: 1, alignItems: 'center', gap: 10 },
  pos: { color: theme.muted, fontSize: 12, width: 24, textAlign: 'center' },
  trackTitle: { color: theme.fg, fontSize: 14, fontFamily: FONT.bold },
  trackArtist: { color: theme.muted, fontSize: 12 },
});
