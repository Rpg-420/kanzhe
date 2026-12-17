/**
 * Offline action queue for Kanzhe Radio mobile.
 *
 * Persisted actions contain only a user id, the SecureStore key name, and a
 * small allowlist of non-secret headers. A replay reads the *current* token
 * from SecureStore and attaches it only when that session belongs to the same
 * user. Bearer tokens, cookies, and API keys are never written to either JSON
 * file. Legacy rows that captured credentials are dropped and their files are
 * rewritten; legacy rows without credentials become anonymous-owned rows.
 */
import * as FileSystem from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { apiUrl, STORAGE_KEYS } from './src/config';
import { authHeader } from './src/api';

const DOC_DIR = FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? '';
const QUEUE_FILE = `${DOC_DIR}jm-offline-actions.json`;
const CONFLICTS_FILE = `${DOC_DIR}jm-offline-conflicts.json`;
const MAX_CONFLICTS = 50;
const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 5 * 60 * 1000;

/** Serialize queue/conflict file read-modify-write operations to prevent lost writes. */
let storageLock: Promise<void> = Promise.resolve();
function withStorageLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = storageLock.then(fn, fn);
  storageLock = next.then(() => undefined, () => undefined);
  return next;
}

export type QueuedMethod = 'POST' | 'DELETE';
type SessionReference = typeof STORAGE_KEYS.token;

/** Only these harmless request headers may cross the persistence boundary. */
const PERSISTABLE_HEADERS = new Set(['content-type', 'x-profile-id']);
const SECRET_HEADERS = new Set([
  'authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key',
]);

/** Copy an allowlist rather than attempting to enumerate every secret name. */
export function headersForStorage(headers: unknown): Record<string, string> {
  const safe: Record<string, string> = {};
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return safe;
  for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
    const normalized = name.toLowerCase();
    if (PERSISTABLE_HEADERS.has(normalized) && typeof value === 'string') {
      safe[normalized] = value;
    }
  }
  return safe;
}

function hasSecretHeaders(headers: unknown): boolean {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return false;
  return Object.keys(headers).some((name) => SECRET_HEADERS.has(name.toLowerCase()));
}

/** Old error strings are outside our control, so redact credentials defensively. */
function redactCredentialText(value: string): string {
  return value
    .replace(/(bearer\s+)[^\s,;]+/gi, '$1[redacted]')
    .replace(/((?:access_?token|api[_-]?key)["'\s:=]+)[^\s,;"'}]+/gi, '$1[redacted]');
}

/** One persisted action. `id` and `createdAt` are stable across save/load. */
export interface QueuedAction {
  id: string;
  /** Dedupe key. Play keys also include a per-play nonce. */
  key: string;
  method: QueuedMethod;
  path: string;
  /** Non-secret, allowlisted headers only. */
  headers: Record<string, string>;
  body?: string;
  /** Null means anonymous and deliberately receives no current auth token. */
  userId: string | null;
  /** A key name, never a token value. `jm_token` lives in SecureStore. */
  sessionRef: SessionReference | null;
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  deferred?: boolean;
}

export type NewQueuedAction = Pick<QueuedAction, 'key' | 'method' | 'path' | 'headers' | 'body'> & {
  userId?: string | null;
};

export interface ReplaySummary {
  sent: number;
  dropped: number;
  remaining: number;
  retried: number;
  /** A permanent 401 requires interactive reauthentication. */
  authRequired: boolean;
  conflicts: ReplayConflict[];
}

export interface ReplayOptions {
  /** The id returned by `/auth/me` for the currently selected account. */
  currentUserId?: string | null;
}

export interface ReplayConflict {
  id: string;
  key: string;
  method: QueuedMethod;
  path: string;
  status: number;
  error: string;
  createdAt: number;
  droppedAt: number;
  /** The same secret-free request context as its originating action. */
  headers: Record<string, string>;
  body?: string;
  userId: string | null;
  sessionRef: SessionReference | null;
}

export type ActionKind = 'like' | 'unlike' | 'playlist' | 'play' | 'other';

export function actionKind(action: Pick<QueuedAction, 'key'>): ActionKind {
  if (action.key.startsWith('like:')) return 'like';
  if (action.key.startsWith('unlike:')) return 'unlike';
  if (action.key.startsWith('playlist:')) return 'playlist';
  if (action.key.startsWith('play:')) return 'play';
  return 'other';
}

export function actionIsWaiting(action: QueuedAction, now: number = Date.now()): boolean {
  return action.nextAttemptAt > now;
}

export function actionSummary(action: Pick<QueuedAction, 'method' | 'path'>): string {
  return `${action.method} ${action.path}`;
}

export function actionIsDeferred(action: Pick<QueuedAction, 'deferred'>): boolean {
  return action.deferred === true;
}

/** Unique per playback, unlike the intentionally idempotent like keys. */
export function playActionKey(trackId: string, nonce: string = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`): string {
  return `play:${trackId}:${nonce}`;
}

export type ConflictResolutionChoice = 'retry-now' | 'server-wins' | 'local-wins';
export type ConflictResolution = ConflictResolutionChoice;

export function conflictToQueuedAction(
  conflict: ReplayConflict,
  options: { deferred?: boolean; now?: number } = {},
): QueuedAction {
  const now = options.now ?? Date.now();
  const userId = typeof conflict.userId === 'string' && conflict.userId ? conflict.userId : null;
  return {
    id: conflict.id,
    key: conflict.key,
    method: conflict.method,
    path: conflict.path,
    headers: headersForStorage(conflict.headers),
    ...(conflict.body !== undefined ? { body: conflict.body } : {}),
    userId,
    sessionRef: userId ? STORAGE_KEYS.token : null,
    createdAt: Number.isFinite(conflict.createdAt) ? conflict.createdAt : now,
    attempts: 0,
    nextAttemptAt: 0,
    ...(options.deferred ? { deferred: true } : {}),
  };
}

export interface ConflictResolutionResult {
  queue: QueuedAction[];
  conflicts: ReplayConflict[];
  restored: QueuedAction | null;
}

/** Like and unlike are two states of one idempotent per-user track target. */
function dedupeFamily(key: string): string {
  return key.startsWith('unlike:') ? `like:${key.slice('unlike:'.length)}` : key;
}

function sameTarget(a: Pick<QueuedAction, 'key' | 'userId'>, b: Pick<QueuedAction, 'key' | 'userId'>): boolean {
  return a.userId === b.userId && dedupeFamily(a.key) === dedupeFamily(b.key);
}

export function decideConflictResolution(
  conflict: ReplayConflict,
  choice: ConflictResolutionChoice,
  queue: QueuedAction[],
  conflicts: ReplayConflict[],
  now: number = Date.now(),
): ConflictResolutionResult {
  const nextConflicts = conflicts.filter((c) => c.id !== conflict.id);
  if (choice === 'server-wins') {
    return { queue, conflicts: nextConflicts, restored: null };
  }
  const restored = conflictToQueuedAction(conflict, { deferred: choice === 'local-wins', now });
  return {
    queue: [...queue.filter((a) => a.id !== conflict.id && !sameTarget(a, restored)), restored],
    conflicts: nextConflicts,
    restored,
  };
}

function hasActionShape(value: unknown): value is Partial<QueuedAction> & { headers?: unknown } {
  if (!value || typeof value !== 'object') return false;
  const a = value as Partial<QueuedAction>;
  return typeof a.id === 'string'
    && typeof a.key === 'string'
    && (a.method === 'POST' || a.method === 'DELETE')
    && typeof a.path === 'string'
    && typeof a.createdAt === 'number';
}

type Migration<T> = { value: T | null; changed: boolean };

function migrateAction(value: unknown): Migration<QueuedAction> {
  if (!hasActionShape(value)) return { value: null, changed: true };
  // Reattaching an unknown old bearer token to a potentially different account
  // is unsafe. Drop that row; rows without captured secrets can remain anonymous.
  if (hasSecretHeaders(value.headers)) return { value: null, changed: true };
  const userId = typeof value.userId === 'string' && value.userId ? value.userId : null;
  const action: QueuedAction = {
    id: value.id!,
    key: value.key!,
    method: value.method!,
    path: value.path!,
    headers: headersForStorage(value.headers),
    ...(typeof value.body === 'string' ? { body: value.body } : {}),
    userId,
    sessionRef: userId ? STORAGE_KEYS.token : null,
    createdAt: value.createdAt!,
    attempts: typeof value.attempts === 'number' ? value.attempts : 0,
    nextAttemptAt: typeof value.nextAttemptAt === 'number' ? value.nextAttemptAt : 0,
    ...(value.deferred === true ? { deferred: true } : {}),
  };
  return { value: action, changed: JSON.stringify(value) !== JSON.stringify(action) };
}

function persistableAction(action: QueuedAction): QueuedAction {
  return {
    ...action,
    headers: headersForStorage(action.headers),
    userId: typeof action.userId === 'string' && action.userId ? action.userId : null,
    sessionRef: action.userId ? STORAGE_KEYS.token : null,
  };
}

async function writeQueue(queue: QueuedAction[]): Promise<void> {
  // Deliberately do not swallow disk errors: the UI must not announce a queued
  // action or apply optimistic state when persistence actually failed.
  await FileSystem.writeAsStringAsync(
    QUEUE_FILE,
    JSON.stringify(queue.map(persistableAction)),
  );
}

export async function readQueue(): Promise<QueuedAction[]> {
  try {
    const raw = await FileSystem.readAsStringAsync(QUEUE_FILE);
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      await writeQueue([]).catch(() => undefined);
      return [];
    }
    let changed = false;
    const queue: QueuedAction[] = [];
    for (const row of parsed) {
      const migrated = migrateAction(row);
      changed ||= migrated.changed;
      if (migrated.value) queue.push(migrated.value);
    }
    if (changed) await writeQueue(queue).catch(() => undefined);
    return queue;
  } catch {
    return [];
  }
}

function hasConflictShape(value: unknown): value is Partial<ReplayConflict> & { headers?: unknown } {
  if (!value || typeof value !== 'object') return false;
  const c = value as Partial<ReplayConflict>;
  return typeof c.id === 'string'
    && typeof c.key === 'string'
    && (c.method === 'POST' || c.method === 'DELETE')
    && typeof c.path === 'string'
    && typeof c.status === 'number'
    && typeof c.error === 'string';
}

function migrateConflict(value: unknown): Migration<ReplayConflict> {
  if (!hasConflictShape(value)) return { value: null, changed: true };
  if (hasSecretHeaders(value.headers)) return { value: null, changed: true };
  const userId = typeof value.userId === 'string' && value.userId ? value.userId : null;
  const conflict: ReplayConflict = {
    id: value.id!,
    key: value.key!,
    method: value.method!,
    path: value.path!,
    status: value.status!,
    error: redactCredentialText(value.error!),
    createdAt: typeof value.createdAt === 'number' ? value.createdAt : value.droppedAt ?? 0,
    droppedAt: typeof value.droppedAt === 'number' ? value.droppedAt : 0,
    headers: headersForStorage(value.headers),
    ...(typeof value.body === 'string' ? { body: value.body } : {}),
    userId,
    sessionRef: userId ? STORAGE_KEYS.token : null,
  };
  return { value: conflict, changed: JSON.stringify(value) !== JSON.stringify(conflict) };
}

function persistableConflict(conflict: ReplayConflict): ReplayConflict {
  return {
    ...conflict,
    error: redactCredentialText(conflict.error),
    headers: headersForStorage(conflict.headers),
    userId: typeof conflict.userId === 'string' && conflict.userId ? conflict.userId : null,
    sessionRef: conflict.userId ? STORAGE_KEYS.token : null,
  };
}

async function writeConflicts(list: ReplayConflict[]): Promise<void> {
  await FileSystem.writeAsStringAsync(
    CONFLICTS_FILE,
    JSON.stringify(list.slice(0, MAX_CONFLICTS).map(persistableConflict)),
  );
}

export async function readConflicts(): Promise<ReplayConflict[]> {
  try {
    const raw = await FileSystem.readAsStringAsync(CONFLICTS_FILE);
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      await writeConflicts([]).catch(() => undefined);
      return [];
    }
    let changed = false;
    const conflicts: ReplayConflict[] = [];
    for (const row of parsed.slice(0, MAX_CONFLICTS)) {
      const migrated = migrateConflict(row);
      changed ||= migrated.changed;
      if (migrated.value) conflicts.push(migrated.value);
    }
    changed ||= parsed.length > MAX_CONFLICTS;
    if (changed) await writeConflicts(conflicts).catch(() => undefined);
    return conflicts;
  } catch {
    return [];
  }
}

export async function recordConflicts(newOnes: ReplayConflict[]): Promise<void> {
  if (newOnes.length === 0) return;
  const existing = await readConflicts();
  const byId = new Map(existing.map((c) => [c.id, c]));
  for (const conflict of newOnes) byId.set(conflict.id, conflict);
  await writeConflicts([...byId.values()]);
}

export async function dismissConflict(id: string): Promise<void> {
  const existing = await readConflicts();
  await writeConflicts(existing.filter((c) => c.id !== id));
}

export async function clearConflicts(): Promise<void> {
  await writeConflicts([]);
}

/** Explicit logout/account switching can remove both personal stores together. */
export function clearOfflineActions(): Promise<void> {
  return withStorageLock(() => Promise.all([writeQueue([]), writeConflicts([])]).then(() => undefined));
}

export function applyConflictResolution(
  id: string,
  choice: ConflictResolutionChoice,
): Promise<ConflictResolutionResult | null> {
  return withStorageLock(async () => {
    const [conflicts, queue] = await Promise.all([readConflicts(), readQueue()]);
    const conflict = conflicts.find((c) => c.id === id);
    if (!conflict) return null;
    const decision = decideConflictResolution(conflict, choice, queue, conflicts);
    await Promise.all([writeQueue(decision.queue), writeConflicts(decision.conflicts)]);
    return decision;
  });
}

export function releaseDeferredActions(): Promise<number> {
  return withStorageLock(async () => {
    const queue = await readQueue();
    const released = queue.filter(actionIsDeferred);
    if (released.length === 0) return 0;
    await writeQueue(queue.map((action) => (
      actionIsDeferred(action)
        ? { ...action, deferred: false, attempts: 0, nextAttemptAt: 0 }
        : action
    )));
    return released.length;
  });
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function isDeviceOffline(): boolean {
  return typeof navigator !== 'undefined'
    && 'onLine' in navigator
    && navigator.onLine === false;
}

/**
 * Persist one action or report failure. Same-state likes dedupe; an opposite
 * like/unlike replaces the older intent. Unique play keys never coalesce.
 */
export function enqueueOfflineAction(
  input: NewQueuedAction,
): Promise<'added' | 'duplicate' | 'error'> {
  return withStorageLock(async () => {
    try {
      const queue = await readQueue();
      const userId = typeof input.userId === 'string' && input.userId ? input.userId : null;
      const action: QueuedAction = {
        key: input.key,
        method: input.method,
        path: input.path,
        headers: headersForStorage(input.headers),
        ...(input.body !== undefined ? { body: input.body } : {}),
        userId,
        sessionRef: userId ? STORAGE_KEYS.token : null,
        id: newId(),
        createdAt: Date.now(),
        attempts: 0,
        nextAttemptAt: 0,
      };
      if (queue.some((existing) => existing.key === action.key && existing.userId === userId)) {
        return 'duplicate';
      }
      const next = action.key.startsWith('like:') || action.key.startsWith('unlike:')
        ? queue.filter((existing) => !sameTarget(existing, action))
        : queue;
      await writeQueue([...next, action]);
      return 'added';
    } catch {
      return 'error';
    }
  });
}

export async function pendingOfflineCount(): Promise<number> {
  return (await readQueue()).length;
}

/**
 * Replay due actions in order. The current SecureStore token is looked up on
 * every run, never copied to the queue or conflict files. User-owned actions
 * stay pending when no matching account is active instead of crossing users.
 */
export function replayOfflineActions(options: ReplayOptions = {}): Promise<ReplaySummary> {
  return withStorageLock(async () => {
  const queue = await readQueue();
  const summary: ReplaySummary = {
    sent: 0, dropped: 0, remaining: 0, retried: 0, authRequired: false, conflicts: [],
  };
  if (queue.length === 0) return summary;

  const currentUserId = typeof options.currentUserId === 'string' && options.currentUserId
    ? options.currentUserId
    : null;
  const storedToken = await SecureStore.getItemAsync(STORAGE_KEYS.token)
    .then((value) => value?.trim() || null)
    .catch(() => null);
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
    headers: headersForStorage(action.headers),
    ...(action.body !== undefined ? { body: action.body } : {}),
    userId: action.userId,
    sessionRef: action.userId ? STORAGE_KEYS.token : null,
  });

  for (const action of queue) {
    if (actionIsDeferred(action)) {
      remaining.push(action);
      continue;
    }
    if (action.nextAttemptAt > now) {
      remaining.push(action);
      continue;
    }

    const headers = headersForStorage(action.headers);
    if (action.userId) {
      if (currentUserId !== action.userId || action.sessionRef !== STORAGE_KEYS.token) {
        remaining.push(action);
        continue;
      }
      if (!storedToken) {
        summary.authRequired = true;
        remaining.push(action);
        continue;
      }
      headers.authorization = authHeader(storedToken).authorization ?? '';
    }

    let status: number;
    try {
      const res = await fetch(apiUrl(action.path), {
        method: action.method,
        headers,
        ...(action.body !== undefined ? { body: action.body } : {}),
      });
      status = res.status;
    } catch {
      remaining.push({ ...action, nextAttemptAt: now + RETRY_BASE_MS });
      changed = true;
      continue;
    }

    if (status >= 200 && status < 300) {
      summary.sent += 1;
      changed = true;
      continue;
    }
    // A rejected token is not a semantic rejection: the server never processed
    // the action, so it must NOT be counted as dropped. The missing-token case
    // above already keeps the action; this keeps it too and backs off, so signing
    // in again replays everything. Dropping here used to lose every offline
    // like/play the moment the session expired, into the conflicts bucket only.
    if (status === 401) {
      // Only a user-owned row carries a session that can expire. An anonymous
      // row (userId: null) has no credential to renew, so a 401 is the server
      // rejecting that action — it must never surface as `authRequired` and
      // sign the listener out of their unrelated account.
      if (!action.userId) {
        conflicts.push(conflictFor(action, status));
        summary.dropped += 1;
        changed = true;
        continue;
      }
      summary.authRequired = true;
      remaining.push({ ...action, nextAttemptAt: now + RETRY_BASE_MS });
      changed = true;
      continue;
    }

    if (status === 429 || status >= 500) {
      const attempts = action.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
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

    conflicts.push(conflictFor(action, status));
    summary.dropped += 1;
    changed = true;
  }

  summary.remaining = remaining.length;
  summary.conflicts = conflicts;
  if (changed) await writeQueue(remaining);
  await recordConflicts(conflicts);
  return summary;
  });
}
