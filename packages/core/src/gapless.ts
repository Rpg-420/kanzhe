/**
 * gapless — the pure timing decision behind sample-accurate handovers.
 *
 * The existing two-deck player crosses tracks by overlapping two <audio>
 * elements. That is deliberately not sample-accurate: media events and the
 * element clock have millisecond jitter. Web Audio can do better — an
 * `AudioBufferSourceNode.start(when, offset)` places the first sample of the
 * next track at an exact point on the AudioContext clock. This module decides
 * `when` and `offset`; it has no DOM/audio dependencies so the edge cases can
 * be unit-tested without a browser.
 *
 * The clock here is *relative* to the moment the plan is made ("now" = 0):
 * callers add `ctx.currentTime` to `scheduleAt` to get the absolute `when`.
 */

/** Ceiling on the lookahead so a bogus value cannot push a handover into the distant past. */
export const GAPLESS_MAX_LOOKAHEAD = 30;

export interface GaplessPlan {
  /**
   * Delay from now, in seconds, at which to call `start()` on the next source.
   * Equal to `currentEndAt` when there is enough lead; 0 once we are inside the
   * lookahead window (Web Audio still honours a `when` of "now").
   */
  scheduleAt: number;
  /**
   * Exact offset, in seconds, into the next buffer where playback begins.
   * 0 for a clean handover; the lateness when `currentEndAt` already passed,
   * clamped so a late join never seeks past the end of a short next track.
   */
  offset: number;
}

/**
 * Plan a gapless handover to a fully decoded next source.
 *
 * @param currentEndAt Seconds from now until the current track ends. A negative
 *   value means the end already passed (the caller is running late).
 * @param nextDuration Length of the next buffer in seconds. A non-positive or
 *   non-finite value means "there is no usable next track".
 * @param lookahead Minimum lead time, in seconds, needed to commit a scheduled
 *   start. Clamped to `[0, min(nextDuration, GAPLESS_MAX_LOOKAHEAD)]`; negative
 *   and non-finite values mean no lookahead requirement.
 *
 * @returns The schedule point and offset, or `null` when there is no next track
 *   or the whole track would already be over by the time we could start it.
 */
export function gaplessPlan(
  currentEndAt: number,
  nextDuration: number,
  lookahead: number,
): GaplessPlan | null {
  if (!Number.isFinite(currentEndAt)) return null;
  if (!Number.isFinite(nextDuration) || nextDuration <= 0) return null;

  const lead = Number.isFinite(lookahead) && lookahead > 0
    ? Math.min(lookahead, GAPLESS_MAX_LOOKAHEAD, nextDuration)
    : 0;

  // Enough room to schedule at the exact end: join at the top of the next track.
  if (currentEndAt >= lead) return { scheduleAt: currentEndAt, offset: 0 };

  // Inside the lookahead window or past the end: start immediately. If we are
  // late, skip exactly the audio the listener already should have heard — but
  // never beyond the end of the next buffer (short-track edge case).
  const lateness = Math.max(0, -currentEndAt);
  if (lateness >= nextDuration) return null; // nothing left of the next track
  return { scheduleAt: 0, offset: lateness };
}

/**
 * The decoded buffers the gapless scheduler still needs to keep alive.
 * Anything outside this set is stale once the preload window is full.
 */
export interface GaplessRetention {
  /** Buffer currently audible on the audio clock. */
  active: string | null;
  /** Successor already started at an exact future time. */
  armed: string | null;
  /** Paused voice's buffer, kept so a resume does not re-decode the track. */
  resume: string | null;
  /** Buffer just decoded and waiting to be scheduled. */
  candidate: string | null;
}

/**
 * Pure. Decide which decoded buffers to evict so the cache stays inside a
 * bounded preload window.
 *
 * `cached` is the cache in insertion order (oldest first). Keys named by
 * `retained` are pinned — dropping one would kill a playing voice, a scheduled
 * handover, or the buffer we just decoded. Of the rest, at most
 * `limit - pinnedCount` may stay; the oldest excess keys are returned for the
 * caller to delete from its own Map.
 *
 * The limit is a soft cap: when more than `limit` keys are pinned, every pinned
 * key survives and only stale buffers are evicted. Duplicate keys are counted
 * once, and a key is never returned twice. A non-finite or negative limit means
 * "keep only the pinned buffers".
 */
export function gaplessEviction(
  cached: readonly string[],
  retained: GaplessRetention,
  limit: number,
): string[] {
  const pinned = new Set<string>();
  for (const key of [retained.active, retained.armed, retained.resume, retained.candidate]) {
    if (key) pinned.add(key);
  }

  const seen = new Set<string>();
  const evictable: string[] = [];
  for (const key of cached) {
    if (pinned.has(key) || seen.has(key)) continue;
    seen.add(key);
    evictable.push(key);
  }

  const limitCount = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  const spare = Math.max(0, limitCount - pinned.size);
  const drop = Math.max(0, evictable.length - spare);
  return evictable.slice(0, drop);
}
