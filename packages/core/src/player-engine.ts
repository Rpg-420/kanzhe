/**
 * PlayerEngine — the framework-agnostic playback brain shared by web, mobile and
 * desktop. It owns queue order, shuffle, repeat, position and play state; it does
 * NOT own the <audio> element / expo-av sound — each surface renders from
 * `getState()` and calls the transport methods. One behaviour, every device.
 */

export type RepeatMode = 'off' | 'all' | 'one';

export interface EngineTrack {
  id: string;
  streamUrl: string;
  duration: number;
}

export interface PlayerState {
  queue: EngineTrack[];
  /** Index into `queue` (not the shuffle order). -1 when the queue is empty. */
  index: number;
  playing: boolean;
  /** Playback position in seconds. */
  position: number;
  shuffle: boolean;
  repeat: RepeatMode;
}

/** A DeviceSync snapshot: enough to rebuild the session on another device. */
export interface SyncSnapshot {
  trackId: string | null;
  position: number;
  playing: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  queueIds: string[];
  updatedAt: number;
}

export type PlayerListener = (state: PlayerState) => void;

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

function shuffleOrder(n: number, tracks: readonly { id: string }[] = [], avoid: readonly string[] = []): number[] {
  const order = range(n);
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (avoid.length === 0) return order;
  // "Smart" shuffle: a recently heard track is pushed to the tail of this
  // pass, so re-enabling shuffle does not immediately replay it. When most of
  // the queue is recent, the tail may be large — the partition is stable and
  // still visits every track exactly once.
  const recent = new Set(avoid);
  return [
    ...order.filter((i) => !recent.has(tracks[i]?.id ?? '')),
    ...order.filter((i) => recent.has(tracks[i]?.id ?? '')),
  ];
}

export class PlayerEngine {
  private queue: EngineTrack[] = [];
  private order: number[] = [];
  /** Position within `order` of the current track. */
  private pos = 0;
  private playing = false;
  private position = 0;
  private shuffle = false;
  private repeat: RepeatMode = 'off';
  private recentIds: string[] = [];
  private listeners = new Set<PlayerListener>();

  constructor(initial?: Partial<Pick<PlayerState, 'queue' | 'shuffle' | 'repeat'>>) {
    if (initial?.queue) this.setQueue(initial.queue);
    if (initial?.shuffle) this.setShuffle(true);
    if (initial?.repeat) this.setRepeat(initial.repeat);
  }

  // ── reads ──────────────────────────────────────────────────────────────
  getState(): PlayerState {
    return {
      queue: this.queue,
      index: this.currentIndex(),
      playing: this.playing,
      position: this.position,
      shuffle: this.shuffle,
      repeat: this.repeat,
    };
  }

  current(): EngineTrack | null {
    const i = this.currentIndex();
    return i >= 0 ? this.queue[i] : null;
  }

  private currentIndex(): number {
    if (this.queue.length === 0 || this.order.length === 0) return -1;
    return this.order[this.pos] ?? -1;
  }

  subscribe(listener: PlayerListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const state = this.getState();
    for (const l of this.listeners) l(state);
  }

  private markPlayed(index: number): void {
    const id = this.queue[index]?.id;
    if (!id) return;
    this.recentIds = [id, ...this.recentIds.filter((prev) => prev !== id)].slice(0, 8);
  }

  // ── mutations ──────────────────────────────────────────────────────────
  setQueue(tracks: EngineTrack[], startIndex = 0): void {
    this.queue = [...tracks];
    const clipped = Math.max(0, Math.min(startIndex, this.queue.length - 1));
    this.order = this.shuffle ? shuffleOrder(this.queue.length) : range(this.queue.length);
    // Put the requested track first under shuffle so it plays immediately.
    if (this.shuffle && this.queue.length > 0) {
      this.order = [clipped, ...this.order.filter((i) => i !== clipped)];
    }
    this.pos = this.queue.length === 0 ? 0 : this.order.indexOf(clipped);
    this.position = 0;
    if (this.queue.length === 0) this.playing = false;
    this.emit();
  }

  /** Jump to a track by its index in the queue. */
  select(queueIndex: number): void {
    const p = this.order.indexOf(queueIndex);
    if (p === -1) return;
    this.pos = p;
    this.position = 0;
    this.markPlayed(queueIndex);
    this.emit();
  }

  /** Jump to a queue index and start it in one step (clicking a queue row). */
  playAt(queueIndex: number): void {
    const p = this.order.indexOf(queueIndex);
    if (p === -1) return;
    this.pos = p;
    this.position = 0;
    this.playing = true;
    this.markPlayed(queueIndex);
    this.emit();
  }

  /** Move a queue entry. The track that is playing stays the current track. */
  move(fromIndex: number, toIndex: number): void {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 || fromIndex >= this.queue.length ||
      toIndex < 0 || toIndex >= this.queue.length
    ) return;
    // Copy-on-write: UI layers memoise on `state.queue`, so an in-place splice
    // would reorder the rows in memory while every memo kept the old identity
    // and skipped the re-render.
    const queue = [...this.queue];
    const [moved] = queue.splice(fromIndex, 1);
    queue.splice(toIndex, 0, moved);
    this.queue = queue;
    // Order holds queue indices, so only the stored values need re-mapping —
    // `pos` keeps pointing at the same entry of the play order.
    this.order = this.order.map((i) => {
      if (i === fromIndex) return toIndex;
      if (fromIndex < toIndex) return i > fromIndex && i <= toIndex ? i - 1 : i;
      return i >= toIndex && i < fromIndex ? i + 1 : i;
    });
    this.emit();
  }

  /**
   * Remove a queue entry. Removing the current track starts the next entry in
   * play order (or stops when the queue empties).
   */
  removeAt(index: number): void {
    if (index < 0 || index >= this.queue.length) return;
    // `pos` indexes the play ORDER, not the queue, so removing a queue entry
    // that sat earlier in the order (e.g. under shuffle, or any entry before the
    // current one) shifted every later position by one — the engine then played
    // its neighbour. Track where the removed entry was before splicing.
    const orderPos = this.order.indexOf(index);
    const wasCurrent = orderPos === this.pos;
    // Copy-on-write for the same reason as `move`: the UI diffing a queue row
    // list needs a new array identity to notice the removal.
    this.queue = this.queue.filter((_, i) => i !== index);
    this.order = this.order.filter((i) => i !== index).map((i) => (i > index ? i - 1 : i));
    if (this.order.length === 0) {
      this.playing = false;
      this.position = 0;
      this.pos = 0;
      this.emit();
      return;
    }
    if (wasCurrent) {
      // The next entry slid into `pos`; clamping covers removing the last one.
      this.pos = Math.min(this.pos, this.order.length - 1);
      this.position = 0;
    } else if (orderPos >= 0 && orderPos < this.pos) {
      this.pos -= 1;
    } else {
      this.pos = Math.min(this.pos, this.order.length - 1);
    }
    this.emit();
  }

  /** Reorder a queued item while keeping the currently playing track active. */
  moveQueue(fromIndex: number, toIndex: number): void {
    if (
      fromIndex < 0 || fromIndex >= this.queue.length ||
      toIndex < 0 || toIndex >= this.queue.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const nextQueue = [...this.queue];
    const [moved] = nextQueue.splice(fromIndex, 1);
    if (!moved) return;
    nextQueue.splice(toIndex, 0, moved);
    const remap = (idx: number): number => {
      if (idx === fromIndex) return toIndex;
      if (fromIndex < toIndex && idx > fromIndex && idx <= toIndex) return idx - 1;
      if (toIndex < fromIndex && idx >= toIndex && idx < fromIndex) return idx + 1;
      return idx;
    };
    this.queue = nextQueue;
    this.order = this.order.map(remap);
    this.emit();
  }

  /**
   * Play this track right after the current one. The new entry goes at the end of
   * `queue` (that array owns the rows) and its index is spliced into the play
   * order at `pos + 1`, so the current track — and every position the UI holds —
   * keeps playing.
   *
   * A track already in the queue is a no-op: `removeFromQueue`/`moveInQueue` in
   * the UI address rows by id, and a silent duplicate would make them act on the
   * wrong one.
   */
  insertNext(track: EngineTrack): boolean {
    if (this.queue.some((t) => t.id === track.id)) return false;
    this.queue = [...this.queue, track];
    const index = this.queue.length - 1;
    if (this.order.length === 0) {
      this.order = [index];
      this.pos = 0;
      this.position = 0;
    } else {
      const order = [...this.order];
      order.splice(this.pos + 1, 0, index);
      this.order = order;
    }
    this.emit();
    return true;
  }

  /** Append to the end of the queue ("add to queue"); same no-op rule as above. */
  enqueue(track: EngineTrack): boolean {
    if (this.queue.some((t) => t.id === track.id)) return false;
    this.queue = [...this.queue, track];
    this.order = [...this.order, this.queue.length - 1];
    if (this.order.length === 1) {
      this.pos = 0;
      this.position = 0;
    }
    this.emit();
    return true;
  }

  play(): void {
    if (this.queue.length === 0) return;
    this.playing = true;
    this.emit();
  }

  pause(): void {
    this.playing = false;
    this.emit();
  }

  setPosition(seconds: number): void {
    this.position = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
    this.emit();
  }

  /**
   * Take over what a native playback service is already playing, without
   * reloading it: same queue row, the service's position and play state.
   *
   * After a swipe the JS queue is restored from a snapshot that can be older
   * than the service's item (or restored paused), and `select()` would reset the
   * position to 0 and hand a paused state to the loader, which pauses the audio
   * the listener can still hear. This keeps all three in one emit.
   */
  adopt(queueIndex: number, position: number, playing: boolean): void {
    const p = this.order.indexOf(queueIndex);
    if (p === -1) return;
    this.pos = p;
    this.position = Number.isFinite(position) ? Math.max(0, position) : 0;
    this.playing = playing;
    this.markPlayed(queueIndex);
    this.emit();
  }

  setShuffle(on: boolean): void {
    if (this.shuffle === on) return;
    const current = this.currentIndex();
    this.shuffle = on;
    this.order = on ? shuffleOrder(this.queue.length, this.queue, this.recentIds) : range(this.queue.length);
    if (current >= 0) {
      // Keep the track the listener is hearing at the head of the new order.
      // The old code reset `pos` to 0, so turning shuffle off jumped to
      // queue[0] instead of staying on the current song.
      if (on) this.order = [current, ...this.order.filter((i) => i !== current)];
      this.pos = Math.max(0, this.order.indexOf(current));
    } else {
      this.pos = 0;
    }
    this.emit();
  }

  setRepeat(mode: RepeatMode): void {
    this.repeat = mode;
    this.emit();
  }

  toggleShuffle(): void {
    this.setShuffle(!this.shuffle);
  }

  /**
   * Advance to the next track. `fromEnd` (track finished naturally) makes
   * `repeat: 'one'` replay the same track instead of advancing.
   */
  next(fromEnd = false): void {
    if (this.queue.length === 0) return;
    if (fromEnd && this.repeat === 'one') {
      this.position = 0;
      this.emit();
      return;
    }
    if (this.pos + 1 < this.order.length) {
      this.pos += 1;
      this.position = 0;
      this.markPlayed(this.order[this.pos]);
      this.emit();
      return;
    }
    if (this.repeat === 'all') {
      this.pos = 0;
      this.position = 0;
      this.markPlayed(this.order[0]);
      this.emit();
      return;
    }
    // End of queue, no repeat: stop on the last track.
    this.playing = false;
    this.position = 0;
    this.emit();
  }

  prev(): void {
    if (this.queue.length === 0) return;
    if (this.pos > 0) this.pos -= 1;
    else if (this.repeat === 'all') this.pos = this.order.length - 1;
    this.position = 0;
    this.markPlayed(this.order[this.pos]);
    this.emit();
  }

  /**
   * The track `next()` will pick when the current one finishes — decided by the
   * same order `next` walks, without mutating anything. A player that wants to
   * crossfade or preload has to know the upcoming track seconds before it starts.
   *
   * `null` when nothing follows, and also under `repeat: 'one'`: that loop
   * restarts the same source in place instead of handing over to another deck.
   */
  peekNext(fromEnd = true): EngineTrack | null {
    if (this.queue.length === 0 || (fromEnd && this.repeat === 'one')) return null;
    if (this.pos + 1 < this.order.length) return this.queue[this.order[this.pos + 1]] ?? null;
    if (this.repeat === 'all') return this.queue[this.order[0]] ?? null;
    return null;
  }

  // ── DeviceSync ─────────────────────────────────────────────────────────
  snapshot(): SyncSnapshot {
    return {
      trackId: this.current()?.id ?? null,
      position: this.position,
      playing: this.playing,
      shuffle: this.shuffle,
      repeat: this.repeat,
      queueIds: this.queue.map((t) => t.id),
      updatedAt: Date.now(),
    };
  }

  /** Rebuild queue/order/state from a snapshot + the catalogue rows it references. */
  restore(snapshot: SyncSnapshot, tracksById: Map<string, EngineTrack>): void {
    const tracks = snapshot.queueIds.map((id) => tracksById.get(id)).filter((t): t is EngineTrack => Boolean(t));
    this.queue = tracks;
    this.shuffle = snapshot.shuffle;
    this.repeat = snapshot.repeat;
    this.order = snapshot.shuffle ? shuffleOrder(tracks.length) : range(tracks.length);
    const idx = snapshot.trackId ? tracks.findIndex((t) => t.id === snapshot.trackId) : -1;
    if (idx >= 0) {
      if (snapshot.shuffle) this.order = [idx, ...this.order.filter((i) => i !== idx)];
      this.pos = Math.max(0, this.order.indexOf(idx));
      this.position = Number.isFinite(snapshot.position) ? Math.max(0, snapshot.position) : 0;
      this.playing = snapshot.playing;
    } else {
      this.pos = 0;
      this.position = 0;
      this.playing = false;
    }
    this.emit();
  }
}
