/**
 * Presentational "listen together" section with vector icons and RTL styling.
 */
import { useMemo, useState, type ComponentProps } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppLang } from './i18n';
import { normalizePersian, toPersianDigits } from './persian';
import { MOBILE_STRINGS } from './strings';
import { useAppTheme, type Theme } from './theme';
import { FONT, SPACE, RADIUS, TYPE, typeStyle } from './ui/tokens';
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
  activeRoomId?: string | null;
  partyQueue?: PartyQueueEntry[];
  onToggle: (next: boolean) => void;
  onChangeCode: (code: string) => void;
  onJoin: () => void;
  onCreate?: () => void;
  onLeave?: () => void;
  onReact?: (emoji: string) => void;
  onVote?: (itemId: string) => void;
}

type IonName = ComponentProps<typeof Ionicons>['name'];

/**
 * Reaction menu. Vector icons replace the old OS emoji: they take the theme
 * colour and render identically on every device.
 *
 * `emoji` is the WIRE value: `{type:'react', emoji}` is what the API accepts and
 * broadcasts back to everyone in the room, and the other clients render it. The
 * icon is only the button's glyph, so sending the icon name instead would put
 * the string "flame" in everyone's reaction feed.
 */
const REACTIONS: Array<{ name: IonName; emoji: string; fa: string; en: string }> = [
  { name: 'flame', emoji: '🔥', fa: 'آتش', en: 'Fire' },
  { name: 'heart', emoji: '❤️', fa: 'قلب', en: 'Love' },
  { name: 'headset', emoji: '🎧', fa: 'گوش‌دادن', en: 'Listening' },
  { name: 'hand-left', emoji: '👏', fa: 'تشویق', en: 'Applause' },
  { name: 'sparkles', emoji: '✨', fa: 'درخشش', en: 'Sparkle' },
];

export function RoomPanel({
  rooms, showRooms, roomCode, activeRoomId, partyQueue, onToggle, onChangeCode, onJoin, onCreate, onLeave, onReact, onVote,
}: RoomPanelProps) {
  const { theme } = useAppTheme();
  const { lang, rowDir, alignStart } = useAppLang();
  const styles = useMemo(() => createStyles(theme, rowDir, alignStart), [theme, rowDir, alignStart]);
  const [lastReaction, setLastReaction] = useState<IonName | null>(null);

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

          {(onCreate || (activeRoomId && onLeave)) && (
            <View style={{ flexDirection: rowDir, gap: 8 }}>
              {onCreate && (
                <Pressable onPress={onCreate} style={[styles.joinBtn, { flex: 1, alignItems: 'center' }]}>
                  <Text style={styles.joinText}>{lang === 'fa' ? 'ساخت اتاق جدید' : 'Create Room'}</Text>
                </Pressable>
              )}
              {activeRoomId && onLeave && (
                <Pressable onPress={onLeave} style={[styles.joinBtn, { backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.border }]}>
                  <Text style={[styles.joinText, { color: theme.danger }]}>{lang === 'fa' ? 'خروج از اتاق' : 'Leave Room'}</Text>
                </Pressable>
              )}
            </View>
          )}

          <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between', paddingTop: 4 }}>
            <View style={{ flexDirection: rowDir, gap: 6 }}>
              {REACTIONS.map((reaction) => (
                <Pressable
                  key={reaction.name}
                  onPress={() => {
                    setLastReaction(reaction.name);
                    onReact?.(reaction.emoji);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`${lang === 'fa' ? 'واکنش' : 'React'} ${lang === 'fa' ? reaction.fa : reaction.en}`}
                  accessibilityState={{ selected: lastReaction === reaction.name }}
                  style={[styles.reactionBtn, lastReaction === reaction.name && styles.reactionActive]}
                >
                  <Ionicons name={reaction.name} size={18} color={theme.accent} />
                </Pressable>
              ))}
            </View>
            {lastReaction && (
              <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 4 }}>
                <Ionicons name={lastReaction} size={14} color={theme.accent} />
                <Text style={[typeStyle(TYPE.caption), { color: theme.accent, fontFamily: FONT.bold }]}>
                  {lang === 'fa' ? 'ارسال شد' : 'Sent'}
                </Text>
              </View>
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
  wrap: { gap: SPACE.sm },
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
  heading: { ...typeStyle(TYPE.bodyStrong), color: theme.fg },
  body: { gap: SPACE.sm },
  hint: { ...typeStyle(TYPE.caption), color: theme.muted, textAlign: alignStart },
  roomRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: SPACE.sm,
    minHeight: 48,
    paddingVertical: SPACE.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
  },
  roomText: { ...typeStyle(TYPE.body), color: theme.fg, flex: 1, textAlign: alignStart },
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
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.sm,
    paddingVertical: SPACE.sm,
    color: theme.fg,
    ...typeStyle(TYPE.body),
    textAlign: alignStart,
  },
  joinBtn: {
    backgroundColor: theme.accent,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    borderRadius: RADIUS.sm,
  },
  joinText: { ...typeStyle(TYPE.bodyStrong), color: theme.onAccent },
  partyWrap: { gap: SPACE.sm, marginTop: SPACE.xs },
  partyHeader: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: SPACE.xs,
  },
  partyHeading: { ...typeStyle(TYPE.bodyStrong), color: theme.fg },
  partyRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: SPACE.sm,
    minHeight: 48,
    paddingVertical: SPACE.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
  },
  partyTitle: { ...typeStyle(TYPE.body), color: theme.fg, textAlign: alignStart },
  partyArtist: { ...typeStyle(TYPE.caption), color: theme.muted, textAlign: alignStart },
  reactionBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACE.sm,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.border,
  },
  reactionActive: {
    backgroundColor: theme.accentSoft,
    borderColor: theme.accent,
  },
  voteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xxs,
    backgroundColor: theme.accentSoft,
    paddingHorizontal: SPACE.sm,
    borderRadius: RADIUS.pill,
  },
  voteCount: { ...typeStyle(TYPE.mono), color: theme.accent },
});
