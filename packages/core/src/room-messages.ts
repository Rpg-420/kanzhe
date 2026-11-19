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
