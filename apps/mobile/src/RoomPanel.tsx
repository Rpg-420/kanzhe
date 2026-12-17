/**
 * Presentational "listen together" section with vector icons and RTL styling.
 */
import { useMemo, useState, type ComponentProps } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatAppString, useAppLang } from './i18n';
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
const REACTIONS: Array<{
  name: IonName;
  emoji: string;
  labelKey: 'reactionFire' | 'reactionLove' | 'reactionListening' | 'reactionApplause' | 'reactionSparkle';
}> = [
  { name: 'flame', emoji: '🔥', labelKey: 'reactionFire' },
  { name: 'heart', emoji: '❤️', labelKey: 'reactionLove' },
  { name: 'headset', emoji: '🎧', labelKey: 'reactionListening' },
  { name: 'hand-left', emoji: '👏', labelKey: 'reactionApplause' },
  { name: 'sparkles', emoji: '✨', labelKey: 'reactionSparkle' },
];

export function RoomPanel({
  rooms, showRooms, roomCode, activeRoomId, partyQueue, onToggle, onChangeCode, onJoin, onCreate, onLeave, onReact, onVote,
}: RoomPanelProps) {
  const { theme } = useAppTheme();
  const { rowDir, alignStart, m, num, text } = useAppLang();
  const styles = useMemo(() => createStyles(theme, rowDir, alignStart), [theme, rowDir, alignStart]);
  const [lastReaction, setLastReaction] = useState<IonName | null>(null);

  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={() => onToggle(!showRooms)}
        style={styles.toggleRow}
        accessibilityRole="button"
        accessibilityLabel={m.roomsTitle}
        accessibilityState={{ expanded: showRooms }}
      >
        <View style={styles.titleLeft}>
          <Ionicons name="radio-outline" size={18} color={theme.accent} />
          <Text style={styles.heading}>{m.roomsTitle}</Text>
        </View>
        <Ionicons name={showRooms ? 'chevron-up' : 'chevron-down'} size={18} color={theme.muted} />
      </Pressable>

      {showRooms && (
        <View style={styles.body}>
          <Text style={styles.hint}>{m.roomHint}</Text>
          {rooms.slice(0, 10).map((room) => (
            <View key={room.id} style={styles.roomRow}>
              <Ionicons name="headset-outline" size={16} color={theme.accent} />
              <Text style={styles.roomText} numberOfLines={1}>
                {text(room.title)} · {text(room.host)} · {num(room.members)} {m.membersUnit}
              </Text>
            </View>
          ))}

          <View style={styles.joinRow}>
            <TextInput
              accessibilityLabel={m.roomCode}
              style={styles.input}
              placeholder={m.roomCode}
              placeholderTextColor={theme.placeholder}
              autoCapitalize="characters"
              value={roomCode}
              onChangeText={onChangeCode}
            />
            <Pressable onPress={onJoin} accessibilityLabel={m.joinRoom} style={styles.joinBtn}>
              <Text style={styles.joinText}>{m.joinRoom}</Text>
            </Pressable>
          </View>

          {(onCreate || (activeRoomId && onLeave)) && (
            <View style={{ flexDirection: rowDir, gap: 8 }}>
              {onCreate && (
                <Pressable onPress={onCreate} style={[styles.joinBtn, { flex: 1, alignItems: 'center' }]}>
                  <Text style={styles.joinText}>{m.createRoom}</Text>
                </Pressable>
              )}
              {activeRoomId && onLeave && (
                <Pressable onPress={onLeave} style={[styles.joinBtn, { backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.border }]}>
                  <Text style={[styles.joinText, { color: theme.danger }]}>{m.leaveRoom}</Text>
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
                  accessibilityLabel={`${m.reactAction} ${m[reaction.labelKey]}`}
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
                  {m.sentStatus}
                </Text>
              </View>
            )}
          </View>

          {partyQueue && partyQueue.length > 0 && (
            <View style={styles.partyWrap}>
              <View style={styles.partyHeader}>
                <Ionicons name="flame-outline" size={16} color={theme.warning} />
                <Text style={styles.partyHeading}>{m.partyQueueHeading}</Text>
              </View>
              {partyQueue.slice(0, 5).map((item) => (
                <View key={item.id} style={styles.partyRow}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={styles.partyTitle}>{text(item.trackTitle)}</Text>
                    <Text numberOfLines={1} style={styles.partyArtist}>{text(item.artistName)}</Text>
                  </View>
                  <Pressable
                    onPress={() => onVote?.(item.id)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    style={styles.voteBtn}
                    accessibilityRole="button"
                    accessibilityLabel={formatAppString(m.voteFor, { title: item.trackTitle })}
                  >
                    <Ionicons name="thumbs-up-outline" size={15} color={theme.accent} />
                    <Text style={styles.voteCount}>{num(item.votes)}</Text>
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
    minHeight: 48,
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
    minHeight: 44,
    justifyContent: 'center',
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
    justifyContent: 'center',
    gap: SPACE.xxs,
    backgroundColor: theme.accentSoft,
    paddingHorizontal: SPACE.sm,
    minHeight: 44,
    minWidth: 44,
    borderRadius: RADIUS.pill,
  },
  voteCount: { ...typeStyle(TYPE.mono), color: theme.accent },
});
