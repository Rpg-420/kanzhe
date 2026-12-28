/**
 * Live Playback Queue Manager Modal — prototype `.queue-row` sheet: drag handle,
 * header with clear action, cover + title rows and move/remove controls.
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
import { Ionicons } from './ui/Icon';
import { CoverArt } from './CoverArt';
import type { EngineTrack, PlayerEngine, PlayerState, Track } from '@kanzhe/core';
import { directionStyle, useAppLang } from './i18n';
import { useAppTheme, type Theme } from './theme';
import { FONT } from './ui/tokens';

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
  const { isRTL, m, num, text, alignStart, lang } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [state, setState] = useState<PlayerState>(() => engine.getState());
  const fa = lang === 'fa';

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
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel={m.close} />
        <View style={[styles.sheet, directionStyle(isRTL)]}>
          <View style={styles.handle} />
          <View style={styles.topRow}>
            <Text style={styles.title}>{fa ? 'صف پخش' : 'Play queue'}</Text>
            <Text style={styles.count}>{num(queue.length)}</Text>
            {queue.length > 0 ? (
              <Pressable
                onPress={() => {
                  engine.setQueue([], 0);
                  onClose();
                }}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={m.clearQueue}
                style={styles.iconBtn}
              >
                <Ionicons name="trash-outline" size={17} color={theme.danger} />
              </Pressable>
            ) : (
              <View style={{ width: 40 }} />
            )}
            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={m.close}
              style={styles.iconBtn}
            >
              <Ionicons name="chevron-down" size={21} color={theme.fg} />
            </Pressable>
          </View>

          <FlatList
            data={queue}
            keyExtractor={(item, i) => `${item.id}-${i}`}
            contentContainerStyle={{ paddingBottom: 8 }}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={9}
            removeClippedSubviews
            ListEmptyComponent={<Text style={styles.empty}>{m.emptyQueue}</Text>}
            renderItem={({ item, index }) => {
              const active = index === currentIdx;
              const full = trackById?.get(item.id) ?? (item as EngineTrack & Partial<Track>);
              const title = full.title ?? item.id;
              const artist = full.artistName ?? '';
              const cover = (full as Partial<Track>).coverUrl ?? undefined;
              return (
                <View style={[styles.row, active && styles.rowActive]}>
                  <Pressable
                    onPress={() => {
                      engine.playAt(index);
                      onClose();
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`${num(index + 1)} ${text(title)}`}
                    style={styles.rowMain}
                  >
                    <CoverArt uri={cover} size={36} radius={8} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text
                        numberOfLines={1}
                        style={[styles.trackTitle, { textAlign: alignStart }, active && { color: theme.accentText }]}
                      >
                        {text(title)}
                      </Text>
                      {artist ? (
                        <Text numberOfLines={1} style={[styles.trackArtist, { textAlign: alignStart }]}>
                          {text(artist)}
                        </Text>
                      ) : null}
                    </View>
                    {active ? (
                      <View style={styles.nowBar}>
                        <Ionicons name="volume-medium" size={13} color={theme.accentText} />
                      </View>
                    ) : null}
                  </Pressable>
                  <View style={styles.controls}>
                    <Pressable
                      onPress={() => engine.moveQueue(index, index - 1)}
                      disabled={index === 0}
                      hitSlop={4}
                      accessibilityRole="button"
                      accessibilityLabel={m.moveUp}
                      accessibilityState={{ disabled: index === 0 }}
                      style={[styles.ctrlBtn, { opacity: index === 0 ? 0.28 : 1 }]}
                    >
                      <Ionicons name="chevron-up" size={16} color={theme.muted} />
                    </Pressable>
                    <Pressable
                      onPress={() => engine.moveQueue(index, index + 1)}
                      disabled={index === queue.length - 1}
                      hitSlop={4}
                      accessibilityRole="button"
                      accessibilityLabel={m.moveDown}
                      accessibilityState={{ disabled: index === queue.length - 1 }}
                      style={[styles.ctrlBtn, { opacity: index === queue.length - 1 ? 0.28 : 1 }]}
                    >
                      <Ionicons name="chevron-down" size={16} color={theme.muted} />
                    </Pressable>
                    <Pressable
                      onPress={() => engine.removeAt(index)}
                      hitSlop={4}
                      accessibilityRole="button"
                      accessibilityLabel={m.removeFromQueue}
                      style={styles.ctrlBtn}
                    >
                      <Ionicons name="close-circle-outline" size={17} color={theme.muted} />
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
    maxHeight: '78%',
    backgroundColor: theme.card,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderColor: theme.border,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 24,
    gap: 6,
  },
  handle: {
    alignSelf: 'center',
    width: 38,
    height: 4,
    borderRadius: 999,
    backgroundColor: theme.border,
    marginBottom: 4,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
  },
  title: { color: theme.fg, fontSize: 15, fontFamily: FONT.black, flex: 1 },
  count: { color: theme.muted, fontSize: 11, fontFamily: FONT.semi, marginEnd: 4 },
  iconBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  empty: { color: theme.muted, fontFamily: FONT.regular, fontSize: 12, textAlign: 'center', paddingVertical: 32 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 5,
    paddingHorizontal: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
  },
  rowActive: {
    backgroundColor: theme.accentSoft,
    borderRadius: 12,
  },
  rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  trackTitle: { color: theme.fg, fontSize: 12, fontFamily: FONT.semi },
  trackArtist: { color: theme.muted, fontSize: 9.5, fontFamily: FONT.regular, marginTop: 1 },
  nowBar: { width: 22, alignItems: 'center', justifyContent: 'center' },
  controls: { flexDirection: 'row', alignItems: 'center' },
  ctrlBtn: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
});
