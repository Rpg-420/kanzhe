/**
 * Listen-together room chat merging — pure and unit-tested; the WS plumbing
 * that feeds it lives in the web room page.
 *
 * Snapshot frames and live chat frames arrive out of order and overlap, so the
 * client log must dedupe by message id, re-establish chronological order, and
 * keep the tail so an old snapshot cannot bury newer messages.
 */

export interface IdentifiableMessage {
  /** Stable server-generated id used as the dedupe key. */
  id: string;
  /** ISO timestamp the server assigned when the message was created. */
  createdAt: string;
}

/** Default cap: enough history for the panel, bounded against frame floods. */
export const ROOM_MESSAGE_CAP = 100;

/**
 * Canonical room reaction set, shared by web and mobile so both clients show
 * the same buttons in the same order.
 *
 * `emoji` is the WIRE value: `{type:'react', emoji}` is what the API accepts
 * and echoes back to everyone in the room, so it must stay exactly as-is.
 * `id` is the stable lookup key the UIs map to their own vector icon.
 */
export type RoomReactionId = 'fire' | 'heart' | 'listening' | 'applause' | 'sparkle';

export interface RoomReaction {
  id: RoomReactionId;
  /** Wire value broadcast to every client in the room. */
  emoji: string;
  /** Mobile i18n key used for the reaction's accessible label. */
  labelKey: 'reactionFire' | 'reactionLove' | 'reactionListening' | 'reactionApplause' | 'reactionSparkle';
}

export const ROOM_REACTIONS: readonly RoomReaction[] = [
  { id: 'fire', emoji: '🔥', labelKey: 'reactionFire' },
  { id: 'heart', emoji: '❤️', labelKey: 'reactionLove' },
  { id: 'listening', emoji: '🎧', labelKey: 'reactionListening' },
  { id: 'applause', emoji: '👏', labelKey: 'reactionApplause' },
  { id: 'sparkle', emoji: '✨', labelKey: 'reactionSparkle' },
];

/** Look up a reaction by its wire emoji; unknown values come from older clients. */
export function roomReactionByEmoji(emoji: string): RoomReaction | undefined {
  return ROOM_REACTIONS.find((reaction) => reaction.emoji === emoji);
}

/**
 * Merge `incoming` into `prev`: keep first-seen order per id, sort by
 * `createdAt`, and retain the newest `cap` messages. Returns `prev`
 * untouched when there is nothing new, so React state stays referentially
 * stable for unchanged frames.
 */
export function mergeRoomMessages<T extends IdentifiableMessage>(
  prev: T[],
  incoming: T[],
  cap: number = ROOM_MESSAGE_CAP,
): T[] {
  if (incoming.length === 0) return prev;
  const seen = new Set(prev.map((m) => m.id));
  const next = [...prev];
  for (const message of incoming) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    next.push(message);
  }
  next.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return cap > 0 ? next.slice(-cap) : [];
}
