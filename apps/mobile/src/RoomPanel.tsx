/**
 * Presentational "listen together" section — prototype room-hero / reaction pill
 * / queue-row styling. All actions remain driven by the parent (real room API).
 */
import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { Pressable, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { ROOM_REACTIONS, type RoomReactionId } from '@kanzhe/core';
import { Ionicons } from './ui/Icon';
import { ActionBtn, CardBox, Pill } from './ui/proto';
import { formatAppString, inputTextStyle, useAppLang } from './i18n';
import { useAppTheme } from './theme';
import { FONT } from './ui/tokens';
import type { RoomSummary } from './types';
import type { RoomChatMessage, RoomLiveReaction } from './features/social/rooms-ws';

export interface PartyQueueEntry {
  id: string;
  trackTitle: string;
  artistName: string;
  votes: number;
  addedById?: string;
  voted?: boolean;
}

export interface RoomPanelProps {
  rooms: RoomSummary[];
  showRooms: boolean;
  roomCode: string;
  activeRoomId?: string | null;
  activeRoomCode?: string | null;
  partyQueue?: PartyQueueEntry[];
  /** Live member count pushed over the room WebSocket; falls back to the listed count. */
  liveMembers?: number | null;
  /** Recent room chat messages, oldest first. */
  messages?: RoomChatMessage[];
  /** Ephemeral live reactions pushed by the room hub. */
  liveReactions?: RoomLiveReaction[];
  /** Current listener id, used to align own chat messages. */
  userId?: string | null;
  /** Host, or adder of the front item, may advance the shared queue. */
  canAdvance?: boolean;
  onToggle: (next: boolean) => void;
  onChangeCode: (code: string) => void;
  onJoin: () => void;
  onCreate?: () => void;
  onLeave?: () => void;
  onReact?: (emoji: string) => void;
  onVote?: (itemId: string) => void;
  onSendChat?: (body: string) => void | Promise<boolean>;
  onAdvance?: () => void;
}

type IonName = ComponentProps<typeof Ionicons>['name'];

/**
 * Reaction icons. The reaction catalogue (wire emoji, order, labels) is shared
 * with the web client via `@kanzhe/core`; this maps each reaction id to
 * the vector icon used as the button's glyph.
 */
const REACTION_ICONS: Record<RoomReactionId, IonName> = {
  fire: 'flame',
  heart: 'heart',
  listening: 'headset',
  applause: 'hand-left',
  sparkle: 'sparkles',
};

export function RoomPanel({
  rooms, showRooms, roomCode, activeRoomId, activeRoomCode, partyQueue, liveMembers,
  messages, liveReactions, userId, canAdvance,
  onToggle, onChangeCode, onJoin, onCreate, onLeave, onReact, onVote, onSendChat, onAdvance,
}: RoomPanelProps) {
  const { theme } = useAppTheme();
  const { lang, alignStart, m, num, text } = useAppLang();
  const fa = lang === 'fa';
  const [lastReaction, setLastReaction] = useState<IonName | null>(null);
  const [chatDraft, setChatDraft] = useState('');
  const [sendingChat, setSendingChat] = useState(false);

  // A different room starts with an empty composer; the draft belongs to the
  // room it was typed in.
  useEffect(() => {
    setChatDraft('');
  }, [activeRoomId]);

  const submitChat = async () => {
    const body = chatDraft.trim();
    if (!body || sendingChat || !onSendChat) return;
    setSendingChat(true);
    try {
      const sent = await onSendChat(body);
      if (sent !== false) setChatDraft('');
    } finally {
      setSendingChat(false);
    }
  };

  const styles = useMemo(
    () =>
      StyleSheet.create({
        wrap: { gap: 8 },
        toggleRow: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: 44,
          gap: 8,
        },
        titleLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
        heading: { color: theme.fg, fontFamily: FONT.bold, fontSize: 14, lineHeight: 20 },
        hero: {
          padding: 14,
          borderRadius: 17,
          borderWidth: 1,
          borderColor: theme.border,
          backgroundColor: theme.card,
          gap: 10,
        },
        heroTop: { flexDirection: 'row', alignItems: 'center', gap: 11 },
        heroArt: {
          width: 58,
          height: 58,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.border,
          backgroundColor: theme.accentSoft,
          alignItems: 'center',
          justifyContent: 'center',
        },
        heroBody: { flex: 1, minWidth: 0 },
        livePill: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
          alignSelf: 'flex-start',
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 999,
          backgroundColor: theme.accentSoft,
        },
        liveDot: { width: 5, height: 5, borderRadius: 999, backgroundColor: theme.accent },
        liveText: { color: theme.accentText, fontFamily: FONT.bold, fontSize: 9.5 },
        heroTitle: { color: theme.fg, fontFamily: FONT.black, fontSize: 15, marginTop: 4, textAlign: alignStart },
        heroSub: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10.5, marginTop: 2, textAlign: alignStart },
        codePill: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', paddingHorizontal: 9, paddingVertical: 4, marginTop: 5, borderRadius: 999, backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.border },
        codeText: { color: theme.fg, fontFamily: FONT.semi, fontSize: 10.5, letterSpacing: 1 },
        heroActions: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
        hint: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 16, textAlign: alignStart },
        roomCard: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          minHeight: 56,
          padding: 10,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.border,
          backgroundColor: theme.card,
        },
        roomArt: {
          width: 40,
          height: 40,
          borderRadius: 11,
          backgroundColor: theme.accentSoft,
          alignItems: 'center',
          justifyContent: 'center',
        },
        roomMain: { flex: 1, minWidth: 0 },
        roomTitle: { color: theme.fg, fontFamily: FONT.semi, fontSize: 12.5, textAlign: alignStart },
        roomSub: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10, marginTop: 2, textAlign: alignStart },
        input: {
          flex: 1,
          minHeight: 44,
          backgroundColor: theme.card,
          borderWidth: 1,
          borderColor: theme.border,
          borderRadius: 12,
          paddingHorizontal: 12,
          paddingVertical: 9,
          color: theme.fg,
          fontFamily: FONT.regular,
          fontSize: 12.5,
          ...inputTextStyle(false),
        },
        rowBtns: { flexDirection: 'row', gap: 8, alignItems: 'center' },
        reactionRow: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          paddingTop: 2,
        },
        reactionGroup: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, flexShrink: 1 },
        reactionBtn: {
          width: 44,
          height: 44,
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 999,
          backgroundColor: theme.card,
          borderWidth: 1,
          borderColor: theme.border,
        },
        reactionActive: {
          backgroundColor: theme.accentSoft,
          borderColor: theme.accent,
        },
        sentRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
        sentText: { color: theme.accentText, fontFamily: FONT.bold, fontSize: 10 },
        partyRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          minHeight: 48,
          paddingVertical: 6,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: theme.border,
        },
        partyMain: { flex: 1, minWidth: 0 },
        partyTitle: { color: theme.fg, fontFamily: FONT.semi, fontSize: 12, textAlign: alignStart },
        partyArtist: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10, textAlign: alignStart },
        voteBtn: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          minHeight: 44,
          minWidth: 48,
          paddingHorizontal: 10,
          borderRadius: 999,
          backgroundColor: theme.accentSoft,
        },
        voteCount: { color: theme.accentText, fontFamily: FONT.semi, fontSize: 11 },
        voteBtnOn: { backgroundColor: theme.accent, borderWidth: 1, borderColor: theme.accent },
        voteCountOn: { color: theme.onAccent },
        liveReactionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 2 },
        liveReactionPill: {
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 9,
          paddingVertical: 4,
          borderRadius: 999,
          backgroundColor: theme.accentSoft,
          borderWidth: 1,
          borderColor: theme.accent,
        },
        liveReactionText: { color: theme.accentText, fontFamily: FONT.bold, fontSize: 11 },
        chatWrap: { gap: 8, paddingVertical: 10, paddingHorizontal: 12 },
        chatHeadingRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
        chatHeading: { color: theme.fg, fontFamily: FONT.bold, fontSize: 12.5, textAlign: alignStart },
        chatList: { gap: 6 },
        chatRow: { alignItems: 'flex-start', gap: 2 },
        chatRowMine: { alignItems: 'flex-end' },
        chatAuthor: { color: theme.muted, fontFamily: FONT.semi, fontSize: 10, textAlign: alignStart },
        chatBubble: {
          maxWidth: '88%',
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 12,
          backgroundColor: theme.bg,
          borderWidth: 1,
          borderColor: theme.border,
        },
        chatBubbleMine: { backgroundColor: theme.accentSoft, borderColor: theme.accent },
        chatBody: { color: theme.fg, fontFamily: FONT.regular, fontSize: 12, lineHeight: 18, textAlign: alignStart },
        chatEmpty: { color: theme.muted, fontFamily: FONT.regular, fontSize: 11, textAlign: alignStart },
        chatComposer: { flexDirection: 'row', alignItems: 'center', gap: 8 },
        chatInput: { ...inputTextStyle(fa), maxHeight: 110 },
        queueHint: { color: theme.muted, fontFamily: FONT.regular, fontSize: 11, lineHeight: 18, textAlign: alignStart },
      }),
    [theme, alignStart, fa],
  );

  const activeRoom = activeRoomId ? rooms.find((r) => r.id === activeRoomId) : undefined;

  const shareInvite = async () => {
    if (!activeRoomCode) return;
    const link = `https://kanzhe.ir/room?code=${encodeURIComponent(activeRoomCode)}`;
    await Share.share({
      title: fa ? 'دعوت به اتاق شنیدن کانژه' : 'Join my Kanzhe listening room',
      message: fa ? `بیا با هم موسیقی گوش کنیم: ${link}` : `Let's listen together on Kanzhe: ${link}`,
    }).catch(() => undefined);
  };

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
          <Ionicons name="radio-outline" size={17} color={theme.accentText} />
          <Text style={styles.heading}>{activeRoom ? text(activeRoom.title) : m.roomsTitle}</Text>
        </View>
        <Ionicons name={showRooms ? 'chevron-up' : 'chevron-down'} size={17} color={theme.muted} />
      </Pressable>

      {showRooms && (
        <View style={{ gap: 8 }}>
          {activeRoom ? (
            <View style={styles.hero}>
              <View style={styles.heroTop}>
                <View style={styles.heroArt}>
                  <Ionicons name="headset" size={24} color={theme.accentText} />
                </View>
                <View style={styles.heroBody}>
                  <View style={styles.livePill}>
                    <View style={styles.liveDot} />
                    <Text style={styles.liveText}>{fa ? 'اتاق باز است' : 'Room is live'}</Text>
                  </View>
                  <Text style={styles.heroTitle} numberOfLines={1}>{text(activeRoom.title)}</Text>
                  <Text style={styles.heroSub} numberOfLines={1}>
                    {text(activeRoom.host)} · {num(typeof liveMembers === 'number' && liveMembers > 0 ? liveMembers : activeRoom.members)} {m.membersUnit}
                  </Text>
                  {activeRoomCode ? (
                    <View style={styles.codePill}>
                      <Ionicons name="key-outline" size={11} color={theme.accentText} />
                      <Text style={styles.codeText}>{activeRoomCode}</Text>
                    </View>
                  ) : null}
                </View>
              </View>
              <View style={styles.heroActions}>
                {canAdvance && onAdvance ? (
                  <ActionBtn variant="accent" small icon="play-skip-forward-outline" label={m.roomNext} onPress={onAdvance} />
                ) : null}
                {activeRoomCode ? (
                  <ActionBtn variant="accent" small icon="share-outline" label={fa ? 'دعوت دوستان' : 'Invite friends'} onPress={() => { void shareInvite(); }} />
                ) : null}
                {onLeave ? (
                  <ActionBtn variant="ghost" small icon="log-out-outline" label={m.leaveRoom} onPress={onLeave} />
                ) : null}
              </View>
            </View>
          ) : (
            <Text style={styles.hint}>{m.roomHint}</Text>
          )}

          {!activeRoom && rooms.length > 0
            ? rooms.slice(0, 8).map((room) => (
                <View key={room.id} style={styles.roomCard}>
                  <View style={styles.roomArt}>
                    <Ionicons name="headset-outline" size={18} color={theme.accentText} />
                  </View>
                  <View style={styles.roomMain}>
                    <Text style={styles.roomTitle} numberOfLines={1}>{text(room.title)}</Text>
                    <Text style={styles.roomSub} numberOfLines={1}>
                      {text(room.host)} · {num(room.members)} {m.membersUnit}
                    </Text>
                  </View>
                  <Pill label={fa ? 'باز' : 'Open'} tone="ok" />
                </View>
              ))
            : null}

          <View style={{ gap: 8 }}>
            <View style={styles.rowBtns}>
              <TextInput
                accessibilityLabel={m.roomCode}
                style={styles.input}
                placeholder={m.roomCode}
                placeholderTextColor={theme.placeholder}
                autoCapitalize="characters"
                value={roomCode}
                onChangeText={onChangeCode}
              />
              <ActionBtn variant="accent" label={m.joinRoom} onPress={onJoin} />
            </View>
            {onCreate ? (
              <ActionBtn variant="ghost" icon="add-circle-outline" label={m.createRoom} onPress={onCreate} block />
            ) : null}
          </View>

          <CardBox style={{ gap: 4, paddingVertical: 8, paddingHorizontal: 12 }}>
            <View style={styles.reactionRow}>
              <View style={styles.reactionGroup}>
                {ROOM_REACTIONS.map((reaction) => {
                  const icon = REACTION_ICONS[reaction.id];
                  return (
                    <Pressable
                      key={reaction.id}
                      onPress={() => {
                        setLastReaction(icon);
                        onReact?.(reaction.emoji);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`${m.reactAction} ${m[reaction.labelKey]}`}
                      accessibilityState={{ selected: lastReaction === icon }}
                      style={[styles.reactionBtn, lastReaction === icon && styles.reactionActive]}
                    >
                      <Ionicons name={icon} size={18} color={theme.accentText} />
                    </Pressable>
                  );
                })}
              </View>
              {lastReaction ? (
                <View style={styles.sentRow}>
                  <Ionicons name={lastReaction} size={13} color={theme.accentText} />
                  <Text style={styles.sentText}>{m.sentStatus}</Text>
                </View>
              ) : null}
            </View>
            {liveReactions && liveReactions.length > 0 ? (
              <View style={styles.liveReactionRow} accessibilityLiveRegion="polite" accessibilityLabel={m.roomLiveReactions}>
                {liveReactions.map((reaction) => (
                  <View key={reaction.id} style={styles.liveReactionPill}>
                    <Text style={styles.liveReactionText}>
                      {reaction.userName ? reaction.userName + ' · ' : ''}{reaction.emoji}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </CardBox>

          {activeRoom && (!partyQueue || partyQueue.length === 0) ? (
            <CardBox style={{ paddingVertical: 10, paddingHorizontal: 12 }}>
              <Text style={styles.queueHint}>{m.roomQueueHint}</Text>
            </CardBox>
          ) : null}

          {partyQueue && partyQueue.length > 0 ? (
            <CardBox style={{ gap: 0, paddingVertical: 8, paddingHorizontal: 12 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingBottom: 4 }}>
                <Ionicons name="flame-outline" size={15} color={theme.warning} />
                <Text style={{ color: theme.fg, fontFamily: FONT.bold, fontSize: 12.5, textAlign: alignStart }}>
                  {m.partyQueueHeading}
                </Text>
              </View>
              {partyQueue.slice(0, 5).map((item) => (
                <View key={item.id} style={styles.partyRow}>
                  <View style={styles.partyMain}>
                    <Text numberOfLines={1} style={styles.partyTitle}>{text(item.trackTitle)}</Text>
                    <Text numberOfLines={1} style={styles.partyArtist}>{text(item.artistName)}</Text>
                  </View>
                  <Pressable
                    onPress={() => onVote?.(item.id)}
                    style={[styles.voteBtn, item.voted && styles.voteBtnOn]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: item.voted === true }}
                    accessibilityLabel={formatAppString(item.voted ? m.voteForDone : m.voteFor, { title: item.trackTitle })}
                  >
                    <Ionicons name={item.voted ? 'thumbs-up' : 'thumbs-up-outline'} size={15} color={item.voted ? theme.onAccent : theme.accentText} />
                    <Text style={[styles.voteCount, item.voted && styles.voteCountOn]}>{num(item.votes)}</Text>
                  </Pressable>
                </View>
              ))}
            </CardBox>
          ) : null}

          {activeRoom ? (
            <CardBox style={styles.chatWrap}>
              <View style={styles.chatHeadingRow}>
                <Ionicons name="chatbubbles-outline" size={15} color={theme.accentText} />
                <Text style={styles.chatHeading}>{m.roomChatHeading}</Text>
              </View>
              {messages && messages.length > 0 ? (
                <View style={styles.chatList}>
                  {messages.slice(-30).map((msg) => {
                    const mine = Boolean(userId && msg.userId === userId);
                    return (
                      <View key={msg.id} style={[styles.chatRow, mine && styles.chatRowMine]}>
                        {!mine && msg.displayName ? (
                          <Text style={styles.chatAuthor} numberOfLines={1}>{text(msg.displayName)}</Text>
                        ) : null}
                        <View style={[styles.chatBubble, mine && styles.chatBubbleMine]}>
                          <Text style={styles.chatBody}>{text(msg.body)}</Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
              ) : (
                <Text style={styles.chatEmpty}>{m.roomChatEmpty}</Text>
              )}
              {onSendChat ? (
                <View style={styles.chatComposer}>
                  <TextInput
                    accessibilityLabel={m.roomChatPlaceholder}
                    style={[styles.input, styles.chatInput]}
                    placeholder={m.roomChatPlaceholder}
                    placeholderTextColor={theme.placeholder}
                    value={chatDraft}
                    onChangeText={setChatDraft}
                    maxLength={500}
                    multiline
                    returnKeyType="send"
                    onSubmitEditing={() => { void submitChat(); }}
                  />
                  <ActionBtn
                    variant="accent"
                    icon="send-outline"
                    label={m.roomChatSend}
                    onPress={() => { void submitChat(); }}
                    disabled={!chatDraft.trim() || sendingChat}
                  />
                </View>
              ) : null}
            </CardBox>
          ) : null}
        </View>
      )}
    </View>
  );
}
