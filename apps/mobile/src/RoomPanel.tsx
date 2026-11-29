/**
 * Presentational "listen together" section with vector icons and RTL styling.
 */
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppLang } from './i18n';
import { normalizePersian, toPersianDigits } from './persian';
import { MOBILE_STRINGS } from './strings';
import { useAppTheme, type Theme } from './theme';
import type { RoomSummary } from './types';

export interface PartyQueueEntry {
  id: string;
  trackTitle: string;
  artistName: string;
  votes: number;
}

export interface RoomPanelProps {
  rooms: RoomSummary[];
  showRooms: boolean;
  roomCode: string;
  partyQueue?: PartyQueueEntry[];
  onToggle: (next: boolean) => void;
  onChangeCode: (code: string) => void;
  onJoin: () => void;
  onVote?: (itemId: string) => void;
}

export function RoomPanel({
  rooms, showRooms, roomCode, partyQueue, onToggle, onChangeCode, onJoin, onVote,
}: RoomPanelProps) {
  const { theme } = useAppTheme();
  const { rowDir, alignStart } = useAppLang();
  const styles = useMemo(() => createStyles(theme, rowDir, alignStart), [theme, rowDir, alignStart]);
  const [lastReaction, setLastReaction] = useState<string | null>(null);

  return (
    <View style={styles.wrap}>
      <Pressable onPress={() => onToggle(!showRooms)} style={styles.toggleRow}>
        <View style={styles.titleLeft}>
          <Ionicons name="radio-outline" size={18} color={theme.accent} />
          <Text style={styles.heading}>{MOBILE_STRINGS.rooms}</Text>
        </View>
        <Ionicons name={showRooms ? 'chevron-up' : 'chevron-down'} size={18} color={theme.muted} />
      </Pressable>

      {showRooms && (
        <View style={styles.body}>
          <Text style={styles.hint}>{MOBILE_STRINGS.roomHint}</Text>
          {rooms.slice(0, 10).map((room) => (
            <View key={room.id} style={styles.roomRow}>
              <Ionicons name="headset-outline" size={16} color={theme.accent} />
              <Text style={styles.roomText} numberOfLines={1}>
                {normalizePersian(room.title)} · {normalizePersian(room.host)} · {toPersianDigits(room.members)} نفر
              </Text>
            </View>
          ))}

          <View style={styles.joinRow}>
            <TextInput
              accessibilityLabel={MOBILE_STRINGS.roomCode}
              style={styles.input}
              placeholder={MOBILE_STRINGS.roomCode}
              placeholderTextColor={theme.placeholder}
              autoCapitalize="characters"
              value={roomCode}
              onChangeText={onChangeCode}
            />
            <Pressable onPress={onJoin} accessibilityLabel={MOBILE_STRINGS.joinRoom} style={styles.joinBtn}>
              <Text style={styles.joinText}>{MOBILE_STRINGS.joinRoom}</Text>
            </Pressable>
          </View>

          <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between', paddingTop: 4 }}>
            <View style={{ flexDirection: rowDir, gap: 6 }}>
              {['🔥', '❤️', '🎧', '👏', '✨'].map((emo) => (
                <Pressable
                  key={emo}
                  onPress={() => setLastReaction(emo)}
                  style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.border }}
                >
                  <Text style={{ fontSize: 15 }}>{emo}</Text>
                </Pressable>
              ))}
            </View>
            {lastReaction && (
              <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }}>
                {lastReaction} ارسال شد
              </Text>
            )}
          </View>

          {partyQueue && partyQueue.length > 0 && (
            <View style={styles.partyWrap}>
              <View style={styles.partyHeader}>
                <Ionicons name="flame-outline" size={16} color={theme.warning} />
                <Text style={styles.partyHeading}>صف رأی‌گیری زنده اتاق</Text>
              </View>
              {partyQueue.slice(0, 5).map((item) => (
                <View key={item.id} style={styles.partyRow}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={styles.partyTitle}>{normalizePersian(item.trackTitle)}</Text>
                    <Text numberOfLines={1} style={styles.partyArtist}>{normalizePersian(item.artistName)}</Text>
                  </View>
                  <Pressable
                    onPress={() => onVote?.(item.id)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    style={styles.voteBtn}
                  >
                    <Ionicons name="thumbs-up-outline" size={15} color={theme.accent} />
                    <Text style={styles.voteCount}>{toPersianDigits(item.votes)}</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse', alignStart: 'left' | 'right') => StyleSheet.create({
  wrap: { gap: 10 },
  toggleRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  titleLeft: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 8,
  },
  heading: { color: theme.fg, fontSize: 15, fontWeight: '800' },
  body: { gap: 10 },
  hint: { color: theme.muted, fontSize: 12, textAlign: alignStart },
  roomRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  roomText: { color: theme.fg, fontSize: 13, flex: 1, textAlign: alignStart },
  joinRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 8,
  },
  input: {
    flex: 1,
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: theme.fg,
    fontSize: 13,
    textAlign: alignStart,
  },
  joinBtn: {
    backgroundColor: theme.accent,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 10,
  },
  joinText: { color: theme.onAccent, fontSize: 13, fontWeight: '800' },
  partyWrap: { gap: 8, marginTop: 6 },
  partyHeader: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 6,
  },
  partyHeading: { color: theme.fg, fontSize: 13, fontWeight: '700' },
  partyRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  partyTitle: { color: theme.fg, fontSize: 13, fontWeight: '700', textAlign: alignStart },
  partyArtist: { color: theme.muted, fontSize: 11, textAlign: alignStart },
  voteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: theme.accentSoft,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  voteCount: { color: theme.accent, fontSize: 12, fontWeight: '800' },
});
