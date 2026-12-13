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
  | { kind: 'kick'; userId: string; code?: number; reason?: string };

export interface RoomBusHandlers {
  onRoom(roomId: string): void;
  onMessage(roomId: string, message: unknown): void;
  onMute(roomId: string, userId: string, muted: boolean): void;
  onPresence(roomId: string, userId: string, online: boolean): void;
  onKick(userId: string, code?: number, reason?: string): void;
}

const handlers: RoomBusHandlers = {
  onRoom: () => {},
  onMessage: () => {},
  onMute: () => {},
  onPresence: () => {},
  onKick: () => {},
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
let started = false;
let generation = 0;
let retryTimer: NodeJS.Timeout | null = null;
let retryWake: (() => void) | null = null;
let stopCurrent: (() => void) | null = null;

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
      const client = new Client({ connectionString: connection });
      publishClient = client;
      client.on('error', () => {
        if (publishClient === client) publishClient = null;
        void client.end().catch(() => {});
      });
      await client.connect();
    }
    await publishClient.query('SELECT pg_notify($1, $2)', [CHANNEL, JSON.stringify({ ...event, origin: ORIGIN })]);
  } catch (err) {
    // Losing the bus must never break the REST mutation. Keep no poisoned client
    // or permanent unavailable flag: the next publish opens a fresh connection.
    console.warn('[room-bus] publish failed; this replica is local-only for now:', (err as Error)?.message ?? err);
    const failed = publishClient;
    publishClient = null;
    if (failed) void failed.end().catch(() => {});
  }
}

/**
 * Release the bus connections. A listening replica's stop() already closes both
 * clients; this also covers the publish-only connection that the first REST
 * mutation opens, which used to stay open until the process died — so a
 * graceful shutdown (and any test that touches a room) never settled.
 */
export async function closeRoomBus(): Promise<void> {
  if (stopCurrent) {
    stopCurrent();
    return;
  }
  const client = publishClient;
  publishClient = null;
  if (client) await client.end().catch(() => {});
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
    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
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
      void client.end().catch(() => {});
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
    if (listenClient) void listenClient.end().catch(() => {});
    if (publishClient) void publishClient.end().catch(() => {});
    listenClient = null;
    publishClient = null;
  };
  stopCurrent = stop;
  void superviseListen(connection, runId, isActive);
  return stop;
}
