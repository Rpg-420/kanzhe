/**
 * Last.fm scrobbling — opt-in, and silent when the server has no credentials.
 *
 * The shape mirrors the webhook queue (webhooks.ts): a play only *enqueues* a
 * row, the scheduler drains it, and each row carries attempts + a
 * `nextAttemptAt` lease so two replicas cannot send the same scrobble twice.
 * Nothing here may ever fail a play: `enqueueScrobble` is called fire-and-forget.
 *
 * The `sessionKey` is a bearer credential for the user's Last.fm account. It is
 * written once by `/me/lastfm/complete`, used by the worker and never returned.
 */
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasPersonalAccess, hasPersonalWrite } from './acl';
import { backoffFor } from './retry';
import { openSecret, sealSecret } from './lib/secrets';

/** Last.fm links are personal credentials: reads need personal:read. */
async function lastfmUser(req: { headers: Record<string, string | string[] | undefined> }) {
  const authed = await userFromRequest(req);
  return authed && hasPersonalAccess(authed) ? authed : null;
}

/** Mutations need the separate write grant; read keys stay GET-only. */
async function lastfmWriteUser(req: { headers: Record<string, string | string[] | undefined> }) {
  const authed = await userFromRequest(req);
  return authed && hasPersonalWrite(authed) ? authed : null;
}

const API_ROOT = 'https://ws.audioscrobbler.com/2.0/';
const AUTH_PAGE = 'https://www.last.fm/api/auth/';
/** After this many failed sends a scrobble is dead-lettered as `failed`. */
export const MAX_SCROBBLE_ATTEMPTS = 5;
/** How long a row is parked while one replica is sending it. */
const LEASE_MS = 60_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class LastfmNotConfiguredError extends Error {
  constructor() {
    super('last.fm is not configured on this server');
  }
}

/** Both halves are required; half-configured is the same as not configured. */
export function lastfmConfig(): { key: string; secret: string } | null {
  const key = process.env.LASTFM_API_KEY?.trim();
  const secret = process.env.LASTFM_SHARED_SECRET?.trim();
  return key && secret ? { key, secret } : null;
}

export const lastfmConfigured = (): boolean => lastfmConfig() !== null;

/**
 * Last.fm's `api_sig`: md5 of the parameter names+values sorted by name, with
 * the shared secret appended. `format` (and `callback`) are transport-only and
 * must NOT be signed — including them is the classic "Invalid signature" bug.
 */
export function apiSignature(params: Record<string, string>, secret: string): string {
  const signed = Object.keys(params)
    .filter((key) => key !== 'format' && key !== 'callback')
    .sort()
    .map((key) => `${key}${params[key]}`)
    .join('');
  return crypto.createHash('md5').update(signed + secret, 'utf8').digest('hex');
}

export function signParams(params: Record<string, string>, secret: string): Record<string, string> {
  return { ...params, api_sig: apiSignature(params, secret), format: 'json' };
}

/** One signed POST. Throws on a Last.fm error object, a transport failure or a non-2xx. */
async function callApi(params: Record<string, string>, fetchImpl: FetchLike = fetch): Promise<Record<string, unknown>> {
  const config = lastfmConfig();
  if (!config) throw new LastfmNotConfiguredError();
  const body = new URLSearchParams(signParams({ ...params, api_key: config.key }, config.secret)).toString();
  const res = await fetchImpl(API_ROOT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'KanzheRadio/0.1' },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  // A Last.fm error can arrive with HTTP 200 as `{ error, message }`; parse first,
  // so the message is the useful one and not a bare status code.
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (json.error !== undefined && json.error !== null) {
    throw new Error(`last.fm error ${String(json.error)}: ${String(json.message ?? 'request failed')}`);
  }
  if (!res.ok) throw new Error(`last.fm HTTP ${res.status}`);
  return json;
}

export async function authGetToken(fetchImpl: FetchLike = fetch): Promise<string> {
  const json = await callApi({ method: 'auth.getToken' }, fetchImpl);
  if (typeof json.token !== 'string' || !json.token) throw new Error('last.fm returned no token');
  return json.token;
}

/** The page the user must open to authorise this app for their account. */
export function authUrl(token: string): string {
  const config = lastfmConfig();
  const key = encodeURIComponent(config?.key ?? '');
  return `${AUTH_PAGE}?api_key=${key}&token=${encodeURIComponent(token)}`;
}

export async function authGetSession(token: string, fetchImpl: FetchLike = fetch): Promise<{ username: string; sessionKey: string }> {
  const json = await callApi({ method: 'auth.getSession', token }, fetchImpl);
  const session = json.session as { name?: unknown; key?: unknown } | undefined;
  if (!session || typeof session.name !== 'string' || typeof session.key !== 'string' || !session.key) {
    throw new Error('last.fm returned no session');
  }
  return { username: session.name, sessionKey: session.key };
}

export interface ScrobbleTrack {
  id: string;
  title: string;
  artistName: string;
  albumTitle: string | null;
  duration: number;
}

/**
 * Fire-and-forget enqueue. Returns `false` (never throws) when the user has not
 * linked Last.fm or the server has no credentials, so callers may just
 * `void enqueueScrobble(...)`.
 */
export async function enqueueScrobble(userId: string, track: ScrobbleTrack, playedAt: Date = new Date()): Promise<boolean> {
  if (!lastfmConfigured()) return false;
  try {
    const link = await prisma.lastfmLink.findUnique({ where: { userId }, select: { enabled: true } });
    if (!link?.enabled) return false;
    await prisma.scrobble.create({
      data: { userId, trackId: track.id, playedAt, status: 'pending', nextAttemptAt: new Date() },
    });
    return true;
  } catch {
    return false; // the queue is best-effort; a play must never fail because of it
  }
}

interface ScrobbleRow {
  playedAt: Date;
  track: { title: string; artistName: string; albumTitle: string | null; duration: number };
}

async function sendScrobble(sessionKey: string, row: ScrobbleRow, fetchImpl: FetchLike): Promise<{ ok: true } | { ok: false; error: string; terminal?: boolean }> {
  const { track } = row;
  // Missing metadata cannot be fixed by retrying, so both of these are terminal.
  if (!track.title.trim() || !track.artistName.trim()) return { ok: false, error: 'track has no title/artist to scrobble', terminal: true };
  const params: Record<string, string> = {
    method: 'track.scrobble',
    sk: sessionKey,
    artist: track.artistName,
    track: track.title,
    timestamp: String(Math.floor(row.playedAt.getTime() / 1000)),
  };
  if (track.albumTitle) params.album = track.albumTitle;
  if (track.duration > 0) params.duration = String(track.duration);
  try {
    const json = await callApi(params, fetchImpl);
    const scrobbles = json.scrobbles as { '@attr'?: { accepted?: unknown; ignored?: unknown } } | undefined;
    const attr = scrobbles?.['@attr'];
    const accepted = Number(attr?.accepted ?? 0);
    const ignored = Number(attr?.ignored ?? 0);
    if (accepted > 0) return { ok: true };
    // "ignored" is Last.fm refusing the play (too short, bad metadata); retrying
    // the same payload cannot fix it, so it must not burn five attempts.
    if (ignored > 0) return { ok: false, error: 'ignored by Last.fm', terminal: true };
    return { ok: false, error: 'Last.fm accepted no scrobble' };
  } catch (err) {
    return { ok: false, error: (err as Error)?.message ?? 'last.fm request failed' };
  }
}

/**
 * Drain up to `limit` due scrobbles. Mirrors `retryDueDeliveries`: find due
 * pending rows, lease each with a conditional `updateMany`, then send. Returns
 * how many were accepted by Last.fm. A no-op (0) when unconfigured.
 */
export async function flushScrobbles(limit = 25, fetchImpl: FetchLike = fetch): Promise<number> {
  if (!lastfmConfigured()) return 0;
  let due: Array<ScrobbleRow & { id: string; userId: string; attempts: number; nextAttemptAt: Date | null }>;
  try {
    due = await prisma.scrobble.findMany({
      where: { status: 'pending', attempts: { lt: MAX_SCROBBLE_ATTEMPTS }, nextAttemptAt: { lte: new Date() } },
      select: {
        id: true,
        userId: true,
        attempts: true,
        nextAttemptAt: true,
        playedAt: true,
        track: { select: { title: true, artistName: true, albumTitle: true, duration: true } },
      },
      orderBy: { nextAttemptAt: 'asc' },
      // A finite `0` means "flush none" — never let `||` turn it into the default.
      take: Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 0), 100) : 25,
    });
  } catch {
    return 0;
  }

  let sent = 0;
  for (const row of due) {
    let leased = false;
    try {
      // The lease only claims THIS row: a replica that loses the race gets count 0.
      const lease = await prisma.scrobble.updateMany({
        where: { id: row.id, status: 'pending', nextAttemptAt: row.nextAttemptAt },
        data: { nextAttemptAt: new Date(Date.now() + LEASE_MS) },
      });
      if (lease.count === 0) continue;
      leased = true;

      const link = await prisma.lastfmLink.findUnique({
        where: { userId: row.userId },
        select: { sessionKey: true, enabled: true },
      });
      if (!link?.enabled) {
        // Unlinked/disabled while the row waited: drop it instead of retrying forever.
        await prisma.scrobble
          .update({ where: { id: row.id }, data: { status: 'failed', lastError: 'last.fm account is not linked or is disabled' } })
          .catch(() => {});
        continue;
      }

      // Rows written before sealing existed are plaintext; openSecret passes them through.
      const result = await sendScrobble(openSecret(link.sessionKey), row, fetchImpl);
      const attempts = row.attempts + 1;
      if (result.ok) {
        sent += 1;
        await prisma.scrobble
          .update({ where: { id: row.id }, data: { status: 'sent', attempts, lastError: null, nextAttemptAt: null } })
          .catch(() => {});
        await prisma.lastfmLink.update({ where: { userId: row.userId }, data: { lastError: null } }).catch(() => {});
      } else {
        // A terminal failure (ignored scrobble, unusable metadata) is marked dead
        // immediately: retrying the identical payload burns five API calls.
        const exhausted = result.terminal === true || attempts >= MAX_SCROBBLE_ATTEMPTS;
        await prisma.scrobble
          .update({
            where: { id: row.id },
            data: {
              status: exhausted ? 'failed' : 'pending',
              attempts,
              lastError: result.error.slice(0, 500),
              nextAttemptAt: exhausted ? null : backoffFor(attempts),
            },
          })
          .catch(() => {});
        await prisma.lastfmLink
          .update({ where: { userId: row.userId }, data: { lastError: result.error.slice(0, 500) } })
          .catch(() => {});
      }
    } catch (err) {
      // One unreadable secret or a single bad row must not abort the whole flush.
      if (!leased) continue;
      const message = ((err as Error)?.message ?? 'last.fm flush failed').slice(0, 500);
      await prisma.scrobble
        .update({
          where: { id: row.id },
          data: { status: 'failed', attempts: row.attempts + 1, lastError: message, nextAttemptAt: null },
        })
        .catch(() => {});
      await prisma.lastfmLink
        .update({ where: { userId: row.userId }, data: { lastError: message } })
        .catch(() => {});
    }
  }
  return sent;
}

const NOT_CONFIGURED = 'Last.fm scrobbling is not configured on this server.';

export async function registerLastfmRoutes(app: FastifyInstance) {
  /** Link state + queue health. Never the sessionKey. */
  app.get('/api/v1/me/lastfm', async (req, reply) => {
    const user = await lastfmUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const [link, groups] = await Promise.all([
      prisma.lastfmLink.findUnique({
        where: { userId: user.id },
        select: { username: true, enabled: true, lastError: true },
      }),
      prisma.scrobble.groupBy({ by: ['status'], where: { userId: user.id }, _count: true }),
    ]);
    const counts = { pending: 0, sent: 0, failed: 0 };
    for (const group of groups) {
      if (group.status === 'pending' || group.status === 'sent' || group.status === 'failed') counts[group.status] = group._count;
    }
    return {
      configured: lastfmConfigured(),
      linked: Boolean(link),
      ...(link ? { username: link.username, enabled: link.enabled, lastError: link.lastError } : {}),
      counts,
    };
  });

  /** Step 1: ask Last.fm for a request token and hand back the authorise URL. */
  app.post('/api/v1/me/lastfm/start', async (req, reply) => {
    const user = await lastfmWriteUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!lastfmConfigured()) return reply.code(503).send({ error: NOT_CONFIGURED });
    try {
      const token = await authGetToken();
      return { url: authUrl(token), token };
    } catch {
      return reply.code(502).send({ error: 'Last.fm did not return a request token.' });
    }
  });

  /** Step 2: trade the authorised token for a session key and store it. */
  app.post('/api/v1/me/lastfm/complete', async (req, reply) => {
    const user = await lastfmWriteUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!lastfmConfigured()) return reply.code(503).send({ error: NOT_CONFIGURED });
    const body = (req.body ?? {}) as { token?: unknown };
    if (typeof body.token !== 'string' || !body.token.trim()) {
      return reply.code(400).send({ error: 'token is required' });
    }
    let session: { username: string; sessionKey: string };
    try {
      session = await authGetSession(body.token.trim());
    } catch {
      return reply.code(502).send({ error: 'Last.fm rejected the token.' });
    }
    await prisma.lastfmLink.upsert({
      where: { userId: user.id },
      // The session key is a bearer credential for the user's Last.fm account:
      // it gets the same at-rest envelope as TOTP seeds and webhook secrets.
      update: { username: session.username, sessionKey: sealSecret(session.sessionKey), enabled: true, lastError: null },
      create: { userId: user.id, username: session.username, sessionKey: sealSecret(session.sessionKey) },
    });
    return { username: session.username };
  });

  /** Pause/resume scrobbling without unlinking (keeps the session key). */
  app.patch('/api/v1/me/lastfm', async (req, reply) => {
    const user = await lastfmWriteUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const body = (req.body ?? {}) as { enabled?: unknown };
    if (typeof body.enabled !== 'boolean') return reply.code(400).send({ error: 'enabled must be a boolean' });
    const res = await prisma.lastfmLink.updateMany({ where: { userId: user.id }, data: { enabled: body.enabled } });
    if (res.count === 0) return reply.code(404).send({ error: 'Last.fm account is not linked.' });
    return { enabled: body.enabled };
  });

  /** Unlink: forget the credentials AND the queue that can no longer be sent. */
  app.delete('/api/v1/me/lastfm', async (req, reply) => {
    const user = await lastfmWriteUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const link = await prisma.lastfmLink.findUnique({ where: { userId: user.id }, select: { userId: true } });
    if (!link) return reply.code(404).send({ error: 'Last.fm account is not linked.' });
    // `sent` rows are the history of what Last.fm already has; pending/failed
    // rows belong to a link that no longer exists and would only fail forever.
    await prisma.scrobble.deleteMany({ where: { userId: user.id, status: { in: ['pending', 'failed'] } } });
    await prisma.lastfmLink.deleteMany({ where: { userId: user.id } });
    return { ok: true };
  });
}
