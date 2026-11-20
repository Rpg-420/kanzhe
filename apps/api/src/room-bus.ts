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
import { Client } from 'pg';

const CHANNEL = 'jm_rooms';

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
let unavailable = false;

/** No-op when there is no database (unit tests, local dev without Postgres). */
export async function publishRoomEvent(event: RoomBusEvent): Promise<void> {
  const connection = dsn();
  if (!connection || unavailable) return;
  try {
    if (!publishClient) {
      publishClient = new Client({ connectionString: connection });
      await publishClient.connect();
      publishClient.on('error', () => { publishClient = null; });
    }
    await publishClient.query('SELECT pg_notify($1, $2)', [CHANNEL, JSON.stringify(event)]);
  } catch (err) {
    // Losing the bus must never break the REST mutation that triggered it;
    // the local sockets were already updated before publish was called.
    console.warn('[room-bus] publish failed; this replica is local-only:', (err as Error)?.message ?? err);
    publishClient = null;
  }
}

/** Start LISTEN once. Returns a stop() for graceful shutdown. */
export async function startRoomBus(): Promise<() => void> {
  const connection = dsn();
  if (started || !connection) return () => {};
  started = true;
  try {
    const client = new Client({ connectionString: connection });
    await client.connect();
    await client.query(`LISTEN ${CHANNEL}`);
    client.on('notification', (message) => {
      if (message.channel !== CHANNEL) return;
      const event = parseRoomEvent(message.payload);
      if (!event) return;
      try {
        if (event.kind === 'room') handlers.onRoom(event.roomId);
        else if (event.kind === 'message') handlers.onMessage(event.roomId, event.message);
        else if (event.kind === 'mute') handlers.onMute(event.roomId, event.userId, event.muted);
        else if (event.kind === 'presence') handlers.onPresence(event.roomId, event.userId, event.online);
        else handlers.onKick(event.userId, event.code, event.reason);
      } catch (err) {
        console.warn('[room-bus] handler failed:', (err as Error)?.message ?? err);
      }
    });
    client.on('error', (err) => {
      // A dropped LISTEN socket must not disable REST-side publishes on this
      // replica; the next startRoomBus call can re-establish the subscription.
      listenClient = null;
      started = false;
      console.warn('[room-bus] LISTEN connection lost:', err?.message ?? err);
    });
    listenClient = client;
  } catch (err) {
    unavailable = true;
    console.warn('[room-bus] LISTEN unavailable; rooms are local-only:', (err as Error)?.message ?? err);
  }
  return () => {
    listenClient?.end().catch(() => {});
    publishClient?.end().catch(() => {});
    listenClient = null;
    publishClient = null;
    started = false;
    unavailable = false;
  };
}
