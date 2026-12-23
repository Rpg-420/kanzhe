/**
 * Cross-replica room fan-out.
 *
 * The WebSocket hub is per process (sockets cannot be shared between Node
 * workers). Without a bus, a room mutation handled by replica A only reaches
 * sockets attached to A; on B the snapshot is stale until the client acts
 * again. Postgres LISTEN/NOTIFY is already in the stack, needs no new service,
 * and is exactly the "at least once, cheap, ephemeral" primitive this needs.
 *
 * Every published event is handled locally too, so single-replica installs keep
 * working unchanged. Handlers registered by rooms-ws re-broadcast locally with
 * `publish: false` to avoid a NOTIFY loop.
 */
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';

const CHANNEL = 'jm_rooms';

/**
 * Identifies this process on the bus. Postgres delivers a NOTIFY to every
 * listening session, the publisher included, so without a tag the sender
 * replayed its own event: every chat message and room snapshot went out to the
 * same sockets twice.
 */
const ORIGIN = `${process.pid.toString(36)}-${randomBytes(4).toString('hex')}`;

/** The publishing replica's tag, or null for a payload from an older build. */
export function roomEventOrigin(payload: string | undefined | null): string | null {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload) as { origin?: unknown };
    return typeof parsed.origin === 'string' ? parsed.origin : null;
  } catch {
    return null;
  }
}

export type RoomBusEvent =
  | { kind: 'room'; roomId: string }
  | { kind: 'message'; roomId: string; message: unknown }
  | { kind: 'mute'; roomId: string; userId: string; muted: boolean }
  | { kind: 'presence'; roomId: string; userId: string; online: boolean }
  | { kind: 'kick'; userId: string; code?: number; reason?: string }
  | { kind: 'votes'; roomId: string; queueItemId: string; voters: string[] }
  | { kind: 'seek'; roomId: string; position: number; at: number };

export interface RoomBusHandlers {
  onRoom(roomId: string): void;
  onMessage(roomId: string, message: unknown): void;
  onMute(roomId: string, userId: string, muted: boolean): void;
  onPresence(roomId: string, userId: string, online: boolean): void;
  onKick(userId: string, code?: number, reason?: string): void;
  onVotes(roomId: string, queueItemId: string, voters: string[]): void;
  onSeek(roomId: string, position: number, at: number): void;
}

const handlers: RoomBusHandlers = {
  onRoom: () => {},
  onMessage: () => {},
  onMute: () => {},
  onPresence: () => {},
  onKick: () => {},
  onVotes: () => {},
  onSeek: () => {},
};

export function setRoomBusHandlers(next: Partial<RoomBusHandlers>): void {
  Object.assign(handlers, next);
}

/** Parse a NOTIFY payload. Malformed/foreign events are ignored by the caller. */
export function parseRoomEvent(payload: string | undefined | null): RoomBusEvent | null {
  if (!payload) return null;
  try {
    const event = JSON.parse(payload) as Partial<RoomBusEvent> & { kind?: string };
    if (event.kind === 'room' && typeof event.roomId === 'string' && event.roomId) {
      return { kind: 'room', roomId: event.roomId };
    }
    if (event.kind === 'message' && typeof event.roomId === 'string' && event.roomId) {
      return { kind: 'message', roomId: event.roomId, message: event.message };
    }
    if (event.kind === 'mute' && typeof event.roomId === 'string' && typeof event.userId === 'string' && typeof event.muted === 'boolean') {
      return { kind: 'mute', roomId: event.roomId, userId: event.userId, muted: event.muted };
    }
    if (event.kind === 'presence' && typeof event.roomId === 'string' && typeof event.userId === 'string' && typeof event.online === 'boolean') {
      return { kind: 'presence', roomId: event.roomId, userId: event.userId, online: event.online };
    }
    if (event.kind === 'kick' && typeof event.userId === 'string' && event.userId) {
      return { kind: 'kick', userId: event.userId, code: typeof event.code === 'number' ? event.code : undefined, reason: typeof event.reason === 'string' ? event.reason : undefined };
    }
    if (event.kind === 'votes' && typeof event.roomId === 'string' && event.roomId && typeof event.queueItemId === 'string' && event.queueItemId && Array.isArray(event.voters) && event.voters.every((v) => typeof v === 'string')) {
      return { kind: 'votes', roomId: event.roomId, queueItemId: event.queueItemId, voters: event.voters };
    }
    if (event.kind === 'seek' && typeof event.roomId === 'string' && event.roomId && typeof event.position === 'number' && Number.isFinite(event.position) && event.position >= 0 && typeof event.at === 'number') {
      return { kind: 'seek', roomId: event.roomId, position: event.position, at: event.at };
    }
    return null;
  } catch {
    return null;
  }
}

function dsn(): string {
  return process.env.DATABASE_URL ?? process.env.DIRECT_URL ?? '';
}

let listenClient: Client | null = null;
let publishClient: Client | null = null;
let publishConnecting: Promise<Client> | null = null;
let started = false;

/** True after startRoomBus() registered the SETUP listener loop. */
export function isRoomBusStarted(): boolean {
  return started;
}
let generation = 0;
let retryTimer: NodeJS.Timeout | null = null;
let retryWake: (() => void) | null = null;
let stopCurrent: (() => void) | null = null;
let supervisor: Promise<void> | null = null;
let wakeListen: (() => void) | null = null;
const pendingEnds: Promise<void>[] = [];

function endInBackground(client: Client | null): void {
  if (!client) return;
  const ending = client.end().catch(() => undefined).finally(() => {
    const index = pendingEnds.indexOf(ending);
    if (index >= 0) pendingEnds.splice(index, 1);
  });
  pendingEnds.push(ending);
}

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
const STABLE_LISTEN_MS = 30_000;

export function roomBusRetryDelay(attempt: number): number {
  if (!Number.isFinite(attempt) || attempt <= 0) return RETRY_MIN_MS;
  return Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(Math.floor(attempt), 20));
}

function dispatch(event: RoomBusEvent): void {
  try {
    if (event.kind === 'room') handlers.onRoom(event.roomId);
    else if (event.kind === 'message') handlers.onMessage(event.roomId, event.message);
    else if (event.kind === 'mute') handlers.onMute(event.roomId, event.userId, event.muted);
    else if (event.kind === 'presence') handlers.onPresence(event.roomId, event.userId, event.online);
    else if (event.kind === 'votes') handlers.onVotes(event.roomId, event.queueItemId, event.voters);
    else if (event.kind === 'seek') handlers.onSeek(event.roomId, event.position, event.at);
    else handlers.onKick(event.userId, event.code, event.reason);
  } catch (err) {
    console.warn('[room-bus] handler failed:', (err as Error)?.message ?? err);
  }
}

/** No-op only when no database is configured. Failures never disable future publishes. */
export async function publishRoomEvent(event: RoomBusEvent): Promise<void> {
  const connection = dsn();
  if (!connection) return;
  try {
    if (!publishClient) {
      if (!publishConnecting) {
        const client = new Client({ connectionString: connection });
        client.on('error', () => {
          if (publishClient === client) publishClient = null;
          void client.end().catch(() => {});
        });
        publishConnecting = client.connect()
          .then(() => client)
          .catch((err) => {
            void client.end().catch(() => {});
            throw err;
          })
          .finally(() => {
            publishConnecting = null;
          });
      }
      const client = await publishConnecting!;
      if (!publishClient) publishClient = client;
    }
    await publishClient.query('SELECT pg_notify($1, $2)', [CHANNEL, JSON.stringify({ ...event, origin: ORIGIN })]);
  } catch (err) {
    // Losing the bus must never break the REST mutation. Keep no poisoned client
    // or permanent unavailable flag: the next publish opens a fresh connection.
    console.warn('[room-bus] publish failed; this replica is local-only for now:', (err as Error)?.message ?? err);
    const failed = publishClient;
    publishClient = null;
    if (failed) endInBackground(failed);
  }
}

/**
 * Release the bus connections. A listening replica's stop() already closes both
 * clients; this also covers the publish-only connection that the first REST
 * mutation opens, which used to stay open until the process died — so a
 * graceful shutdown (and any test that touches a room) never settled.
 */
export async function closeRoomBus(): Promise<void> {
  const loop = supervisor;
  if (stopCurrent) {
    stopCurrent();
  } else {
    const client = publishClient;
    publishClient = null;
    endInBackground(client);
  }
  // Wait for the supervisor to finish closing a connection that was still
  // connecting when stop() ran (the old code leaked that client).
  if (loop) await loop.catch(() => undefined);
  // A fire-and-forget publish can still be connecting while shutdown begins.
  // Await and close that client too; otherwise it gets installed after cleanup.
  const connecting = publishConnecting;
  if (connecting) {
    const late = await connecting.catch(() => null);
    if (late) {
      if (publishClient === late) publishClient = null;
      endInBackground(late);
    }
  }
  await Promise.allSettled([...pendingEnds]);
}

async function superviseListen(connection: string, runId: number, isActive: () => boolean): Promise<void> {
  let failures = 0;
  while (isActive()) {
    const client = new Client({ connectionString: connection });
    let connectedAt = 0;
    let loseConnection!: () => void;
    const lost = new Promise<void>((resolve) => { loseConnection = resolve; });
    client.once('error', (err) => {
      console.warn('[room-bus] LISTEN connection lost:', err?.message ?? err);
      loseConnection();
    });
    client.once('end', loseConnection);
    wakeListen = loseConnection;
    try {
      await client.connect();
      // stop() may have run while connect() was in flight; do not leave this
      // connection listening after the bus was stopped.
      if (!isActive()) break;
      await client.query(`LISTEN ${CHANNEL}`);
      if (!isActive()) break;
      listenClient = client;
      connectedAt = Date.now();
      client.on('notification', (message) => {
        if (message.channel !== CHANNEL) return;
        // Our own event: the caller already fanned it out locally.
        if (roomEventOrigin(message.payload) === ORIGIN) return;
        const event = parseRoomEvent(message.payload);
        if (event) dispatch(event);
      });
      await lost;
    } catch (err) {
      if (isActive()) console.warn('[room-bus] LISTEN unavailable; retrying:', (err as Error)?.message ?? err);
      loseConnection();
    } finally {
      if (listenClient === client) listenClient = null;
      if (wakeListen === loseConnection) wakeListen = null;
      await client.end().catch(() => {});
    }
    if (!isActive()) break;
    // Do not hammer Postgres when a connection drops immediately. A connection
    // that stayed healthy earns a fresh backoff sequence on its next failure.
    if (connectedAt && Date.now() - connectedAt >= STABLE_LISTEN_MS) failures = 0;
    const delay = roomBusRetryDelay(failures);
    failures += 1;
    await new Promise<void>((resolve) => {
      retryWake = resolve;
      retryTimer = setTimeout(resolve, delay);
      retryTimer.unref?.();
    });
    if (generation === runId) {
      retryWake = null;
      retryTimer = null;
    }
  }
}

/** Start a supervised LISTEN loop. Returns a stop() for graceful shutdown. */
export async function startRoomBus(): Promise<() => void> {
  const connection = dsn();
  if (!connection) return () => {};
  if (started) return stopCurrent ?? (() => {});
  started = true;
  const runId = ++generation;
  const isActive = () => started && generation === runId;
  const stop = () => {
    if (generation !== runId) return;
    started = false;
    generation += 1;
    stopCurrent = null;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    const wake = retryWake;
    retryWake = null;
    wake?.();
    wakeListen?.();
    wakeListen = null;
    if (listenClient) endInBackground(listenClient);
    if (publishClient) endInBackground(publishClient);
    listenClient = null;
    publishClient = null;
  };
  stopCurrent = stop;
  const run = superviseListen(connection, runId, isActive);
  supervisor = run;
  void run.then(() => {
    if (supervisor === run) supervisor = null;
  });
  return stop;
}
