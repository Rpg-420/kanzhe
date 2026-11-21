/**
 * Offline action queue for Jamio Music mobile.
 *
 * Actions that mutate server state — liking/unliking a track, adding a track to
 * a playlist, recording a play — are persisted as JSON in the same documents
 * directory as pins and the catalog cache when the device cannot reach the API.
 * They are replayed, in insertion order, once connectivity returns (or the app
 * resumes), using the auth headers captured at enqueue time: a replayed action
 * therefore does not depend on the listener's current login state.
 *
 * No new dependency: expo-file-system and the existing config/apiUrl are enough.
 */
// @ts-ignore installed with `npx expo install expo-file-system`
import * as FileSystem from 'expo-file-system';
import { apiUrl } from './src/config';

const DOC_DIR = FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? '';
const QUEUE_FILE = `${DOC_DIR}jm-offline-actions.json`;

/** Transient (429/5xx) failures are retried this many times, then dropped. */
const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 5 * 60 * 1000;

export type QueuedMethod = 'POST' | 'DELETE';

/** One persisted action. `id` and `createdAt` are stable across save/load. */
export interface QueuedAction {
  id: string;
  /** Dedupe key (e.g. `like:<trackId>`, `playlist:<id>:<trackId>`). */
  key: string;
  method: QueuedMethod;
  path: string;
  /** Auth headers captured when the action was queued. */
  headers: Record<string, string>;
  body?: string;
  createdAt: number;
  attempts: number;
  /** Earliest time (epoch ms) this action may be replayed again. */
  nextAttemptAt: number;
  /**
   * "Local wins" conflict resolution: the action is deliberately held back from
   * automatic replay until the listener releases it for a manual replay. Old
   * persisted entries omit this field, so it must stay optional.
   */
  deferred?: boolean;
}

export type NewQueuedAction = Pick<QueuedAction, 'key' | 'method' | 'path' | 'headers' | 'body'>;

export interface ReplaySummary {
  sent: number;
  dropped: number;
  remaining: number;
  retried: number;
  /** Actions dropped on this run, with the reason — never silently lost. */
  conflicts: ReplayConflict[];
}

/**
 * A queued action that could not be replayed (a permanent non-retriable 4xx,
 * or a transient failure that exhausted its retry budget). It is persisted to
 * its own file so a drop survives restarts until the listener dismisses it.
 */
export interface ReplayConflict {
  /** Stable id of the dropped action (same as the queue entry's id). */
  id: string;
  key: string;
  method: QueuedMethod;
  path: string;
  /** HTTP status that caused the drop. */
  status: number;
  /** Human-readable reason, e.g. `HTTP 403`. */
  error: string;
  createdAt: number;
  droppedAt: number;
  /**
   * The dropped request's captured auth headers / body, persisted so a
   * "retry now" or "local wins" resolution can re-enqueue it faithfully.
   * Optional for conflicts written before resolution controls existed.
   */
  headers?: Record<string, string>;
  body?: string;
}

/** Coarse, UI-facing label for an action, derived from its dedupe key. */
export type ActionKind = 'like' | 'unlike' | 'playlist' | 'play' | 'other';

export function actionKind(action: Pick<QueuedAction, 'key'>): ActionKind {
  if (action.key.startsWith('like:')) return 'like';
  if (action.key.startsWith('unlike:')) return 'unlike';
  if (action.key.startsWith('playlist:')) return 'playlist';
  if (action.key.startsWith('play:')) return 'play';
  return 'other';
}

/** True while an action is in backoff and will not be attempted on this run. */
export function actionIsWaiting(action: QueuedAction, now: number = Date.now()): boolean {
  return action.nextAttemptAt > now;
}

/** One-line summary used by both the pending queue and the conflicts list. */
export function actionSummary(action: Pick<QueuedAction, 'method' | 'path'>): string {
  return `${action.method} ${action.path}`;
}

/**
 * True when an action was kept by "local wins" and is waiting for the listener
 * to release it for a manual replay. Pure so the UI and the replay loop agree.
 */
export function actionIsDeferred(action: Pick<QueuedAction, 'deferred'>): boolean {
  return action.deferred === true;
}

/** The three ways a listener can resolve a persisted replay conflict. */
export type ConflictResolutionChoice = 'retry-now' | 'server-wins' | 'local-wins';
/** Backwards-friendly alias used by callers that think in terms of "resolution". */
export type ConflictResolution = ConflictResolutionChoice;

/** Pure: rebuild a queue entry from a persisted conflict, ready to replay. */
export function conflictToQueuedAction(
  conflict: ReplayConflict,
  options: { deferred?: boolean; now?: number } = {},
): QueuedAction {
  const now = options.now ?? Date.now();
  return {
    id: conflict.id,
    key: conflict.key,
    method: conflict.method,
    path: conflict.path,
    headers: conflict.headers ?? {},
    ...(conflict.body !== undefined ? { body: conflict.body } : {}),
    createdAt: Number.isFinite(conflict.createdAt) ? conflict.createdAt : now,
    attempts: 0,
    nextAttemptAt: 0,
    ...(options.deferred ? { deferred: true } : {}),
  };
}

export interface ConflictResolutionResult {
  /** The queue after resolution (a restored entry may be appended). */
  queue: QueuedAction[];
  /** The conflict list after resolution (the resolved conflict is removed). */
  conflicts: ReplayConflict[];
  /** The entry restored from the conflict, or null for "server wins". */
  restored: QueuedAction | null;
}

/**
 * Pure decision for one conflict. No IO: callers persist the returned arrays.
 *
 * - `retry-now`  → re-enqueue with a fresh retry budget, replay on next run.
 * - `server-wins`→ drop the local action entirely (just clear the conflict).
 * - `local-wins` → keep the action queued but marked `deferred`, so automatic
 *                   replay leaves it alone until it is released for a manual
 *                   replay. The UI shows a visible "deferred" status.
 *
 * Restoring by `key` (not only `id`) prevents a duplicate when a newer pending
 * action with the same dedupe key was queued while the conflict was showing.
 */
export function decideConflictResolution(
  conflict: ReplayConflict,
  choice: ConflictResolutionChoice,
  queue: QueuedAction[],
  conflicts: ReplayConflict[],
  now: number = Date.now(),
): ConflictResolutionResult {
  const nextConflicts = conflicts.filter((c) => c.id !== conflict.id);
  const withoutDuplicates = queue.filter((a) => a.id !== conflict.id && a.key !== conflict.key);

  if (choice === 'server-wins') {
    return { queue, conflicts: nextConflicts, restored: null };
  }

  const restored = conflictToQueuedAction(conflict, {
    deferred: choice === 'local-wins',
    now,
  });
  return {
    queue: [...withoutDuplicates, restored],
    conflicts: nextConflicts,
    restored,
  };
}

function isAction(value: unknown): value is QueuedAction {
  if (!value || typeof value !== 'object') return false;
  const a = value as Partial<QueuedAction>;
  return typeof a.id === 'string'
    && typeof a.key === 'string'
    && (a.method === 'POST' || a.method === 'DELETE')
    && typeof a.path === 'string'
    && typeof a.headers === 'object' && a.headers !== null
    && typeof a.createdAt === 'number';
}

export async function readQueue(): Promise<QueuedAction[]> {
  try {
    const raw = await FileSystem.readAsStringAsync(QUEUE_FILE);
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isAction).map((a) => ({
      ...a,
      attempts: typeof a.attempts === 'number' ? a.attempts : 0,
      nextAttemptAt: typeof a.nextAttemptAt === 'number' ? a.nextAttemptAt : 0,
    }));
  } catch {
    return [];
  }
}

async function writeQueue(queue: QueuedAction[]): Promise<void> {
  try {
    await FileSystem.writeAsStringAsync(QUEUE_FILE, JSON.stringify(queue));
  } catch {
    /* read-only filesystem or full disk — online actions still work */
  }
}

// Dropped actions get their own, bounded list so a permanent failure is never
// a silent loss: it stays on disk until the listener explicitly dismisses it.
const CONFLICTS_FILE = `${DOC_DIR}jm-offline-conflicts.json`;
const MAX_CONFLICTS = 50;

function isConflict(value: unknown): value is ReplayConflict {
  if (!value || typeof value !== 'object') return false;
  const c = value as Partial<ReplayConflict>;
  return typeof c.id === 'string'
    && typeof c.key === 'string'
    && (c.method === 'POST' || c.method === 'DELETE')
    && typeof c.path === 'string'
    && typeof c.status === 'number'
    && typeof c.error === 'string';
}

export async function readConflicts(): Promise<ReplayConflict[]> {
  try {
    const raw = await FileSystem.readAsStringAsync(CONFLICTS_FILE);
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isConflict).slice(0, MAX_CONFLICTS);
  } catch {
    return [];
  }
}

async function writeConflicts(list: ReplayConflict[]): Promise<void> {
  try {
    await FileSystem.writeAsStringAsync(CONFLICTS_FILE, JSON.stringify(list.slice(0, MAX_CONFLICTS)));
  } catch {
    /* read-only filesystem or full disk — keep the in-memory copy for this run */
  }
}

/** Record drops by id (idempotent), newest wins, bounded to the last 50. */
export async function recordConflicts(newOnes: ReplayConflict[]): Promise<void> {
  if (newOnes.length === 0) return;
  const existing = await readConflicts();
  const byId = new Map(existing.map((c) => [c.id, c]));
  for (const c of newOnes) byId.set(c.id, c);
  await writeConflicts([...byId.values()]);
}

export async function dismissConflict(id: string): Promise<void> {
  const existing = await readConflicts();
  await writeConflicts(existing.filter((c) => c.id !== id));
}

export async function clearConflicts(): Promise<void> {
  await writeConflicts([]);
}

/**
 * Persist one conflict resolution. Reads both stores, applies the pure decision,
 * writes both back atomically from the caller's point of view, and returns the
 * decision so the UI can announce what happened. A stale id is a safe no-op.
 */
export async function applyConflictResolution(
  id: string,
  choice: ConflictResolutionChoice,
): Promise<ConflictResolutionResult | null> {
  const [conflicts, queue] = await Promise.all([readConflicts(), readQueue()]);
  const conflict = conflicts.find((c) => c.id === id);
  if (!conflict) return null;
  const decision = decideConflictResolution(conflict, choice, queue, conflicts);
  await Promise.all([writeQueue(decision.queue), writeConflicts(decision.conflicts)]);
  return decision;
}

/**
 * Release every deferred ("local wins") action for a manual replay by clearing
 * the hold and resetting its retry budget. Returns how many were released.
 */
export async function releaseDeferredActions(): Promise<number> {
  const queue = await readQueue();
  const released = queue.filter((a) => actionIsDeferred(a));
  if (released.length === 0) return 0;
  const next = queue.map((a) => (
    actionIsDeferred(a)
      ? { ...a, deferred: false, attempts: 0, nextAttemptAt: 0 }
      : a
  ));
  await writeQueue(next);
  return released.length;
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** `navigator.onLine` is a hint, not a promise; RN polyfills it where available. */
export function isDeviceOffline(): boolean {
  return typeof navigator !== 'undefined'
    && 'onLine' in navigator
    && navigator.onLine === false;
}

/**
 * Append an action unless an equivalent one is already pending. Returns
 * 'added' | 'duplicate' | 'error'.
 */
export async function enqueueOfflineAction(
  input: NewQueuedAction,
): Promise<'added' | 'duplicate' | 'error'> {
  try {
    const queue = await readQueue();
    if (queue.some((a) => a.key === input.key)) return 'duplicate';
    const action: QueuedAction = {
      ...input,
      id: newId(),
      createdAt: Date.now(),
      attempts: 0,
      nextAttemptAt: 0,
    };
    await writeQueue([...queue, action]);
    return 'added';
  } catch {
    return 'error';
  }
}

export async function pendingOfflineCount(): Promise<number> {
  return (await readQueue()).length;
}

/**
 * Replay every due action in insertion order. Successes are removed (deduped),
 * permanent 4xx failures are dropped, 429/5xx are retried with capped backoff,
 * and a still-down network keeps the action without consuming a retry slot.
 */
export async function replayOfflineActions(): Promise<ReplaySummary> {
  const queue = await readQueue();
  const summary: ReplaySummary = { sent: 0, dropped: 0, remaining: 0, retried: 0, conflicts: [] };
  if (queue.length === 0) return summary;

  const now = Date.now();
  const remaining: QueuedAction[] = [];
  const conflicts: ReplayConflict[] = [];
  let changed = false;

  const conflictFor = (action: QueuedAction, status: number): ReplayConflict => ({
    id: action.id,
    key: action.key,
    method: action.method,
    path: action.path,
    status,
    error: `HTTP ${status}`,
    createdAt: action.createdAt,
    droppedAt: now,
    // Keep the original request so the listener can retry or keep it locally.
    headers: action.headers,
    ...(action.body !== undefined ? { body: action.body } : {}),
  });

  for (const action of queue) {
    // "Local wins" holds an action aside for a manual replay. Automatic replay
    // must not touch it — it stays queued and visible until it is released.
    if (actionIsDeferred(action)) {
      remaining.push(action);
      continue;
    }
    // A previously failed action is not due yet — leave it untouched.
    if (action.nextAttemptAt > now) {
      remaining.push(action);
      continue;
    }

    let status: number;
    try {
      const res = await fetch(apiUrl(action.path), {
        method: action.method,
        headers: action.headers,
        ...(action.body !== undefined ? { body: action.body } : {}),
      });
      status = res.status;
    } catch {
      // Network still down: keep it for the next resume. Do not burn an
      // attempt — the cap is for server-side 429/5xx failures.
      remaining.push({ ...action, nextAttemptAt: now + RETRY_BASE_MS });
      changed = true;
      continue;
    }

    if (status >= 200 && status < 300) {
      // A successful replay is deduped: it never re-enters the queue.
      summary.sent += 1;
      changed = true;
      continue;
    }

    if (status === 429 || status >= 500) {
      const attempts = action.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
        // Retries are exhausted: keep a visible record instead of losing it.
        conflicts.push(conflictFor(action, status));
        summary.dropped += 1;
        changed = true;
        continue;
      }
      const delay = Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS);
      remaining.push({ ...action, attempts, nextAttemptAt: now + delay });
      summary.retried += 1;
      changed = true;
      continue;
    }

    // Any other 4xx (400/401/403/404 …) will not become valid by retrying.
    // It is a conflict, surfaced to the UI with the status instead of vanishing.
    conflicts.push(conflictFor(action, status));
    summary.dropped += 1;
    changed = true;
  }

  summary.remaining = remaining.length;
  summary.conflicts = conflicts;
  if (changed) await writeQueue(remaining);
  await recordConflicts(conflicts);
  return summary;
}
