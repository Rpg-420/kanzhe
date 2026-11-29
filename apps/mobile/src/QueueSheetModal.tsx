/**
 * Live Playback Queue Manager Modal — view upcoming tracks and jump to any track.
 */
import React, { useMemo } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { PlayerEngine, Track } from '@jamiomusic/core';
import { useAppLang } from './i18n';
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
  const { rowDir, alignStart, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const state = engine.getState();
  const queue = state.queue;
  const currentIdx = state.index;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={[styles.topRow, { flexDirection: rowDir }]}>
            <Pressable onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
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
              >
                <Ionicons name="trash-outline" size={18} color={theme.danger} />
              </Pressable>
            ) : (
              <View style={{ width: 22 }} />
            )}
          </View>

          <FlatList
            data={queue}
            keyExtractor={(item, i) => `${item.id}-${i}`}
            ListEmptyComponent={<Text style={styles.empty}>{m.emptyQueue}</Text>}
            renderItem={({ item, index }) => {
              const active = index === currentIdx;
              const info = trackById?.get(item.id) ?? (item as { title?: string; artistName?: string });
              return (
                <Pressable
                  onPress={() => {
                    engine.playAt(index);
                    onClose();
                  }}
                  style={[styles.row, { flexDirection: rowDir }, active && styles.rowActive]}
                >
                  <Text style={[styles.num, active && { color: theme.accent }]}>
                    {num(index + 1)}
                  </Text>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={[styles.trackTitle, { textAlign: alignStart }, active && { color: theme.accent }]}>
                      {text(info.title ?? item.id)}
                    </Text>
                    <Text numberOfLines={1} style={[styles.artist, { textAlign: alignStart }]}>
                      {text(info.artistName ?? '')}
                    </Text>
                  </View>
                  <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6 }}>
                    {index > 0 && (
                      <Pressable
                        onPress={() => engine.move(index, index - 1)}
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      >
                        <Ionicons name="chevron-up" size={17} color={theme.muted} />
                      </Pressable>
                    )}
                    {index < queue.length - 1 && (
                      <Pressable
                        onPress={() => engine.move(index, index + 1)}
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      >
                        <Ionicons name="chevron-down" size={17} color={theme.muted} />
                      </Pressable>
                    )}
                    <Pressable
                      onPress={() => engine.removeAt(index)}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <Ionicons name="close" size={17} color={theme.danger} />
                    </Pressable>
                  </View>
                </Pressable>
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
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '75%',
    backgroundColor: theme.card,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    borderColor: theme.border,
    padding: 16,
    gap: 12,
  },
  topRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  title: { color: theme.fg, fontSize: 15, fontWeight: '800' },
  empty: { color: theme.muted, textAlign: 'center', paddingVertical: 28 },
  row: {
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  rowActive: { backgroundColor: theme.surfaceElevated },
  num: { color: theme.muted, width: 24, textAlign: 'center', fontSize: 12, fontWeight: '700' },
  trackTitle: { color: theme.fg, fontSize: 14, fontWeight: '700' },
  artist: { color: theme.muted, fontSize: 12, marginTop: 2 },
});
