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
}

export type NewQueuedAction = Pick<QueuedAction, 'key' | 'method' | 'path' | 'headers' | 'body'>;

export interface ReplaySummary {
  sent: number;
  dropped: number;
  remaining: number;
  retried: number;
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
  const summary: ReplaySummary = { sent: 0, dropped: 0, remaining: 0, retried: 0 };
  if (queue.length === 0) return summary;

  const now = Date.now();
  const remaining: QueuedAction[] = [];
  let changed = false;

  for (const action of queue) {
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
    summary.dropped += 1;
    changed = true;
  }

  summary.remaining = remaining.length;
  if (changed) await writeQueue(remaining);
  return summary;
}
