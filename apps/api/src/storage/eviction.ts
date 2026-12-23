/**
 * Hot-tier eviction planner (Phase 3, shipped INACTIVE on purpose).
 *
 * The plan's decision #1: Hot is the serving layer, not a mirror. When the archive
 * outgrows the 200 GB host, Hot should keep the working set — tracks with a play
 * in the last N days plus newly archived tracks — and retire the rest to the
 * Master replica (promoted back on demand). Nothing calls this yet: it is a pure
 * planner so an operator can dry-run it against real PlayEvent data before
 * enabling any eviction.
 */
export interface EvictionCandidate {
  key: string;
  sizeBytes: number;
  /** Last play timestamp (ms), or null when never played. */
  lastPlayedAt: number | null;
  /** Number of plays in the measurement window. */
  plays: number;
  /** When the object was archived to Hot (ms), or null/undefined when unknown. */
  uploadedAt?: number | null;
}

export interface EvictionOptions {
  /** Target max bytes on Hot. */
  maxBytes: number;
  /** Working-set window in days (default 90). */
  workingSetDays?: number;
  /** Objects archived within this many days always stay (default 30). */
  freshDays?: number;
  /** Current time (ms), injectable for tests. */
  now?: number;
}

export interface EvictionPlan {
  totalBytes: number;
  /** Bytes after eviction. */
  retainedBytes: number;
  overBudget: boolean;
  keep: string[];
  evict: string[];
  evictedBytes: number;
  /** True when the working set alone exceeds the budget and must be trimmed. */
  workingSetTrimmed: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function planHotEviction(candidates: EvictionCandidate[], opts: EvictionOptions): EvictionPlan {
  const now = opts.now ?? Date.now();
  const workingWindow = (opts.workingSetDays ?? 90) * DAY_MS;
  const freshWindow = (opts.freshDays ?? 30) * DAY_MS;
  const totalBytes = candidates.reduce((sum, c) => sum + c.sizeBytes, 0);

  const isWorkingSet = (c: EvictionCandidate): boolean => {
    if (c.lastPlayedAt !== null && now - c.lastPlayedAt <= workingWindow) return true;
    if (c.uploadedAt !== null && c.uploadedAt !== undefined && now - c.uploadedAt <= freshWindow) return true;
    return false;
  };

  // Order for eviction: non-working-set first, then least valuable working-set
  // items (oldest play, fewest plays); ties broken by key for determinism.
  const valueOf = (c: EvictionCandidate): number => {
    if (c.lastPlayedAt !== null) return c.lastPlayedAt + c.plays * DAY_MS;
    return c.plays > 0 ? c.plays * DAY_MS : 0;
  };
  const ordered = [...candidates].sort((a, b) => {
    const aw = isWorkingSet(a) ? 1 : 0;
    const bw = isWorkingSet(b) ? 1 : 0;
    if (aw !== bw) return aw - bw;
    if (valueOf(a) !== valueOf(b)) return valueOf(a) - valueOf(b);
    return a.key.localeCompare(b.key);
  });

  const keep: string[] = [];
  const evict: string[] = [];
  let retainedBytes = totalBytes;
  let workingSetTrimmed = false;
  for (const c of ordered) {
    if (retainedBytes <= opts.maxBytes) {
      keep.push(c.key);
      continue;
    }
    evict.push(c.key);
    retainedBytes -= c.sizeBytes;
    if (isWorkingSet(c)) workingSetTrimmed = true;
  }
  const evictedBytes = totalBytes - retainedBytes;
  return {
    totalBytes,
    retainedBytes,
    overBudget: totalBytes > opts.maxBytes,
    keep,
    evict,
    evictedBytes,
    workingSetTrimmed,
  };
}

export interface HotObjectStats {
  key: string;
  sizeBytes: number;
  uploadedAt: number | null;
  lastPlayedAt: number | null;
  plays: number;
}

/**
 * Count plays per content-addressed object from PlayEvent rows (inactive helper
 * for the operator script). `playEvents` are `{ trackId, playedAt }` pairs within
 * `since`; `objects` maps trackId -> hot key + size.
 */
export function buildEvictionCandidates(
  objects: Array<{ trackId: string; key: string; sizeBytes: number; uploadedAt?: number | null }>,
  playEvents: Array<{ trackId: string; playedAt: Date | number }>,
): EvictionCandidate[] {
  const stats = new Map<string, { plays: number; last: number | null }>();
  for (const ev of playEvents) {
    const at = typeof ev.playedAt === 'number' ? ev.playedAt : ev.playedAt.getTime();
    const cur = stats.get(ev.trackId) ?? { plays: 0, last: null };
    cur.plays += 1;
    cur.last = cur.last === null ? at : Math.max(cur.last, at);
    stats.set(ev.trackId, cur);
  }
  return objects.map((o) => {
    const s = stats.get(o.trackId);
    return {
      key: o.key,
      sizeBytes: o.sizeBytes,
      lastPlayedAt: s?.last ?? null,
      plays: s?.plays ?? 0,
      uploadedAt: o.uploadedAt ?? null,
    };
  });
}
