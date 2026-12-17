import type { FastifyInstance } from 'fastify';
import { prisma } from './db';

/**
 * "What is new" for clients that want to stay current without re-fetching the
 * whole catalogue.
 *
 *   GET /api/v1/whats-new?since=<iso|ms>   one-shot delta (pull)
 *   GET /api/v1/events                     Server-Sent Events (push)
 *
 * The push side polls `Track.createdAt` (there is an index on it) instead of
 * hooking every ingest path: it costs one cheap query per listener per tick,
 * needs no pub/sub, and still notices writes made by another replica or a
 * crawler that ran in a different process.
 */

const DEFAULT_WINDOW_HOURS = 24;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 30;
const POLL_MS = 10_000;
const HEARTBEAT_EVERY_TICKS = 6;
const MAX_LIVE_CLIENTS = 50;
const MAX_WINDOW_DAYS = 90;

/**
 * Mirror of `allowedOrigins()` in server.ts: CORS_ORIGINS is the operator's
 * allowlist, falling back to the two local web ports. Kept local so registering
 * the SSE routes never has to import the server module.
 */
const DEV_ORIGINS = [
  'http://localhost:3000', 'http://localhost:3100',
  'http://127.0.0.1:3000', 'http://127.0.0.1:3100',
];

export function allowedOrigins(): string[] {
  return (process.env.CORS_ORIGINS ?? DEV_ORIGINS.join(','))
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

/**
 * An event stream used to echo any Origin back as `access-control-allow-origin`,
 * handing every site the catalogue feed of this server. Only allowlisted origins
 * get the header; a disallowed (or absent) Origin gets none, so the browser
 * blocks the cross-origin read. Exported for unit tests.
 */
export function sseResponseHeaders(rawOrigin: unknown): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    vary: 'Origin',
  };
  if (typeof rawOrigin === 'string') {
    const origin = rawOrigin.replace(/\/$/, '');
    if (allowedOrigins().includes(origin)) headers['access-control-allow-origin'] = origin;
  }
  return headers;
}

/** Accept an ISO string or epoch milliseconds; null when unusable. */
export function parseSince(raw: unknown, now: Date = new Date()): Date | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  const asNumber = Number(trimmed);
  // A bare year ("2026") is a date string, not epoch milliseconds: only treat
  // numeric strings long enough to be a plausible millisecond timestamp as ms.
  const isEpochMs = Number.isFinite(asNumber) && asNumber >= 1e11 && trimmed.length <= 15;
  const date = isEpochMs ? new Date(asNumber) : new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  // A cursor from the future (clock skew) must not hide everything after it.
  if (date.getTime() > now.getTime()) return now;
  const floor = now.getTime() - MAX_WINDOW_DAYS * 24 * 3600 * 1000;
  return date.getTime() < floor ? new Date(floor) : date;
}

export function clampLimit(raw: unknown): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.floor(parsed));
}

const TRACK_ITEM = {
  type: 'object',
  required: ['id', 'title', 'artistName', 'source', 'createdAt'],
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    artistName: { type: 'string' },
    source: { type: 'string' },
    coverUrl: { type: 'string' },
    duration: { type: 'integer' },
    createdAt: { type: 'string', format: 'date-time' },
  },
} as const;

const WHATS_NEW_RESPONSE = {
  type: 'object',
  required: ['serverTime', 'since', 'total', 'items'],
  properties: {
    serverTime: { type: 'string', format: 'date-time' },
    since: { type: 'string', format: 'date-time' },
    total: { type: 'integer' },
    items: { type: 'array', items: TRACK_ITEM },
  },
} as const;

const SELECT = {
  id: true,
  title: true,
  artistName: true,
  source: true,
  coverUrl: true,
  duration: true,
  createdAt: true,
} as const;

export async function registerCatalogLiveRoutes(app: FastifyInstance) {
  let liveClients = 0;

  app.get('/api/v1/whats-new', {
    schema: { response: { 200: WHATS_NEW_RESPONSE } },
  }, async (req) => {
    const query = (req.query ?? {}) as { since?: string; limit?: string };
    const now = new Date();
    const since = parseSince(query.since, now) ?? new Date(now.getTime() - DEFAULT_WINDOW_HOURS * 3600 * 1000);
    const take = clampLimit(query.limit);
    const [items, total] = await Promise.all([
      prisma.track.findMany({
        where: { createdAt: { gt: since }, hiddenFromPublic: false },
        orderBy: { createdAt: 'desc' },
        take,
        select: SELECT,
      }),
      prisma.track.count({ where: { createdAt: { gt: since }, hiddenFromPublic: false } }),
    ]);
    return { serverTime: now.toISOString(), since: since.toISOString(), total, items };
  });

  /**
   * Server-Sent Events. A client opens this once and gets `tracks` whenever the
   * catalogue grew, so a screen can show "۳ آهنگ جدید" without polling.
   */
  app.get('/api/v1/events', (req, reply) => {
    if (liveClients >= MAX_LIVE_CLIENTS) {
      return reply.code(503).send({ error: 'too many live listeners' });
    }
    liveClients += 1;

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, sseResponseHeaders(req.headers.origin));

    let closed = false;
    let paused = false;
    let cursor: Date | null = null;
    let ticks = 0;

    const initial = res.write('retry: 15000\n\n');
    if (!initial) {
      paused = true;
      res.once('drain', () => { paused = false; });
    }

    const send = (event: string, data: unknown) => {
      if (closed || paused) return;
      try {
        const writable = res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        if (!writable) {
          // The client's socket buffer is full: pause this stream instead of
          // piling an unbounded queue into memory. `drain` resumes it.
          paused = true;
          res.once('drain', () => { paused = false; });
        }
      } catch {
        closed = true;
      }
    };

    const stop = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      liveClients = Math.max(0, liveClients - 1);
      try { res.end(); } catch { /* already gone */ }
    };

    const tick = async () => {
      ticks += 1;
      if (closed || paused) return;
      try {
        const newest = await prisma.track.findFirst({ where: { hiddenFromPublic: false }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
        const at = newest?.createdAt ?? null;
        if (at && cursor === null) {
          // First tick only establishes the cursor; nothing is "new" to a client
          // that just connected, so it is not told about the existing catalogue.
          cursor = at;
          send('ready', { cursor: at.toISOString() });
        } else if (at && cursor && at.getTime() > cursor.getTime()) {
          const previous = cursor;
          cursor = at;
          const added = await prisma.track.count({ where: { createdAt: { gt: previous }, hiddenFromPublic: false } });
          if (added > 0) send('tracks', { added, cursor: at.toISOString() });
        }
        if (ticks % HEARTBEAT_EVERY_TICKS === 0) send('ping', { t: Date.now() });
      } catch {
        // A failing query must not kill the stream; the next tick retries.
      }
    };

    const timer = setInterval(() => { void tick(); }, POLL_MS);
    res.on('close', stop);
    void tick();
  });
}
