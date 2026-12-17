/**
 * Self-service account: TOTP enrolment, a full personal-data export, and
 * session management. Self-contained — register with `registerAccountRoutes`.
 *
 * Reads use `hasPersonalAccess` (session or `personal:read`); mutations use
 * `hasPersonalWrite` (session or `personal:write`), the same split as
 * telegram.ts / rooms.ts. Irreversible changes additionally require step-up
 * (password or current TOTP). Every query is
 * scoped to `user.id`: an export or a session deletion can never reach another
 * account's rows, and neither the export nor the session list ever selects a
 * password hash, a token hash, the TOTP secret or a playlist invite code.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasPersonalAccess, hasPersonalWrite } from './acl';
import { requireStepUp } from './step-up';
import { openSecretSafe, sealSecret } from './lib/secrets';
import {
  TOTP_DIGITS,
  TOTP_PERIOD_SECONDS,
  buildOtpauthUri,
  generateTotpSecret,
  matchTotpStep,
} from './totp';

export const ACCOUNT_EXPORT_VERSION = 1;
const ISSUER = 'Kanzhe Radio';

// Export is a bounded snapshot of one account, not a stream of the whole DB.
const LIMIT = 5000;
const PLAYLIST_LIMIT = 500;
const ITEMS_PER_PLAYLIST = 1000;
const PROFILE_LIMIT = 50;
const FOLLOW_LIMIT = 500;
const COMMENT_LIMIT = 1000;

type DateLike = Date | string;
const iso = (value: DateLike): string => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());

export interface AccountExportInput {
  account: {
    id: string;
    email: string;
    displayName: string;
    role: string;
    showActivity: boolean;
    totpEnabled: boolean;
    createdAt: DateLike;
  };
  profiles: Array<{ name: string; kidMode: boolean; isDefault: boolean; createdAt: DateLike }>;
  playlists: Array<{
    title: string;
    description: string | null;
    isPublic: boolean;
    createdAt: DateLike;
    items: Array<{ track: { title: string; artistName: string; albumTitle: string | null } }>;
  }>;
  likes: Array<{ createdAt: DateLike; track: { title: string; artistName: string } }>;
  playEvents: Array<{ playedAt: DateLike; track: { title: string; artistName: string } }>;
  artistFollows: Array<{ since: DateLike; artist: { name: string } }>;
  userFollows: Array<{ since: DateLike; following: { displayName: string } }>;
  deviceSync: {
    trackId: string | null;
    position: number;
    isPlaying: boolean;
    shuffle: boolean;
    repeat: string;
    queueIds: string[];
    updatedAt: DateLike;
  } | null;
  comments: Array<{ body: string; atSeconds: number; createdAt: DateLike; track: { title: string; artistName: string } }>;
  exportedAt?: DateLike;
}

export interface AccountExportDocument {
  version: number;
  exportedAt: string;
  account: { id: string; email: string; displayName: string; role: string; showActivity: boolean; totpEnabled: boolean; createdAt: string };
  profiles: Array<{ name: string; kidMode: boolean; isDefault: boolean; createdAt: string }>;
  playlists: Array<{
    title: string;
    description: string | null;
    isPublic: boolean;
    createdAt: string;
    items: Array<{ title: string; artistName: string; albumTitle: string | null }>;
  }>;
  likes: Array<{ title: string; artistName: string; likedAt: string }>;
  playEvents: Array<{ title: string; artistName: string; playedAt: string }>;
  follows: { artists: Array<{ name: string; since: string }>; users: Array<{ displayName: string; since: string }> };
  deviceSync: {
    trackId: string | null;
    position: number;
    isPlaying: boolean;
    shuffle: boolean;
    repeat: string;
    queueIds: string[];
    updatedAt: string;
  } | null;
  comments: Array<{ title: string; artistName: string; atSeconds: number; body: string; createdAt: string }>;
}

/**
 * Pure document builder. Fields are copied one by one from a fixed allowlist:
 * nothing the caller did not explicitly put in `AccountExportInput` can reach
 * the output, which is what keeps password hashes / token hashes / TOTP secret
 * / invite codes / stream URLs out of a file the user may email or publish.
 */
export function buildAccountExport(input: AccountExportInput): AccountExportDocument {
  return {
    version: ACCOUNT_EXPORT_VERSION,
    exportedAt: iso(input.exportedAt ?? new Date()),
    account: {
      id: input.account.id,
      email: input.account.email,
      displayName: input.account.displayName,
      role: input.account.role,
      showActivity: input.account.showActivity,
      totpEnabled: input.account.totpEnabled,
      createdAt: iso(input.account.createdAt),
    },
    profiles: input.profiles.map((profile) => ({
      name: profile.name,
      kidMode: profile.kidMode,
      isDefault: profile.isDefault,
      createdAt: iso(profile.createdAt),
    })),
    playlists: input.playlists.map((playlist) => ({
      title: playlist.title,
      description: playlist.description,
      isPublic: playlist.isPublic,
      createdAt: iso(playlist.createdAt),
      items: playlist.items.map((item) => ({
        title: item.track.title,
        artistName: item.track.artistName,
        albumTitle: item.track.albumTitle,
      })),
    })),
    likes: input.likes.map((like) => ({
      title: like.track.title,
      artistName: like.track.artistName,
      likedAt: iso(like.createdAt),
    })),
    playEvents: input.playEvents.map((event) => ({
      title: event.track.title,
      artistName: event.track.artistName,
      playedAt: iso(event.playedAt),
    })),
    follows: {
      artists: input.artistFollows.map((follow) => ({ name: follow.artist.name, since: iso(follow.since) })),
      users: input.userFollows.map((follow) => ({ displayName: follow.following.displayName, since: iso(follow.since) })),
    },
    deviceSync: input.deviceSync
      ? {
          trackId: input.deviceSync.trackId,
          position: input.deviceSync.position,
          isPlaying: input.deviceSync.isPlaying,
          shuffle: input.deviceSync.shuffle,
          repeat: input.deviceSync.repeat,
          queueIds: [...input.deviceSync.queueIds],
          updatedAt: iso(input.deviceSync.updatedAt),
        }
      : null,
    comments: input.comments.map((comment) => ({
      title: comment.track.title,
      artistName: comment.track.artistName,
      atSeconds: comment.atSeconds,
      body: comment.body,
      createdAt: iso(comment.createdAt),
    })),
  };
}

export function accountExportFilename(at: Date = new Date()): string {
  return `jamio-account-${at.toISOString().slice(0, 10)}.json`;
}

/**
 * The deletion predicate, factored out so the ownership boundary is unit-testable
 * without a DB. A guessed id belonging to someone else adds `userId` to the
 * WHERE clause and therefore matches zero rows.
 */
export function ownedSessionFilter(userId: string, sessionId: string): { id: string; userId: string } {
  return { id: sessionId, userId };
}

export async function registerAccountRoutes(app: FastifyInstance) {
  async function me(req: { headers: Record<string, string | string[] | undefined> }) {
    const user = await userFromRequest(req);
    return user && hasPersonalAccess(user) ? user : null;
  }

  /** Personal mutations need the separate write grant; read keys stay GET-only. */
  async function meWrite(req: { headers: Record<string, string | string[] | undefined> }) {
    const user = await userFromRequest(req);
    return user && hasPersonalWrite(user) ? user : null;
  }

  // ── TOTP enrolment ────────────────────────────────────────────────────
  app.post('/api/v1/me/totp/setup', async (req, reply) => {
    const user = await meWrite(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });

    const current = await prisma.user.findUnique({
      where: { id: user.id },
      select: { totpEnabled: true },
    });
    if (!current) return reply.code(401).send({ error: 'unauthenticated' });
    // Replacing the seed of an already-enabled 2FA is as sensitive as disabling
    // it: a stolen session could swap the secret and then confirm their own
    // code. Require the password or a current code first in that case.
    if (current.totpEnabled && !(await requireStepUp(user.id, req.body))) {
      return reply.code(403).send({
        error: 'برای تغییر تنظیمات دو مرحله‌ای، رمز عبور یا کد فعلی لازم است.',
        stepUpRequired: true,
      });
    }

    const secret = generateTotpSecret();
    await prisma.user.update({
      where: { id: user.id },
      // Stored sealed, returned in the clear below: the response is the one and
      // only time the user needs the raw secret, the column does not. Never
      // clear totpEnabled here — an existing enrolment stays active until the
      // new secret is confirmed, so a setup call cannot weaken 2FA.
      data: { totpSecret: sealSecret(secret), totpLastStep: null },
    });
    return {
      otpauthUri: buildOtpauthUri(secret, { issuer: ISSUER, accountName: user.email }),
      // Plaintext secret is shown once so it can be typed into an app that
      // cannot scan the URI; it is the user's own newly generated secret.
      secret,
      enabled: current.totpEnabled,
      digits: TOTP_DIGITS,
      period: TOTP_PERIOD_SECONDS,
    };
  });

  app.post('/api/v1/me/totp/confirm', async (req, reply) => {
    const user = await meWrite(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { code } = (req.body ?? {}) as { code?: unknown };
    if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
      return reply.code(400).send({ error: 'کد شش رقمی لازم است' });
    }
    const record = await prisma.user.findUnique({
      where: { id: user.id },
      select: { totpSecret: true, totpLastStep: true },
    });
    if (!record?.totpSecret) {
      return reply.code(400).send({ error: 'ابتدا تنظیم رمز دو مرحله‌ای را آغاز کنید' });
    }
    // A wrong or reused code never mutates state — retries are allowed for
    // clock drift, but one step's code can only be accepted once.
    const matchedStep = matchTotpStep(code, openSecretSafe(record.totpSecret) ?? '', {
      lastStep: record.totpLastStep,
    });
    if (matchedStep === null) return reply.code(400).send({ error: 'کد نامعتبر است' });
    await prisma.user.update({
      where: { id: user.id },
      data: { totpEnabled: true, totpLastStep: matchedStep },
    });
    return { ok: true, enabled: true };
  });

  app.delete('/api/v1/me/totp', async (req, reply) => {
    const user = await meWrite(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    // A stolen session must not be able to defeat 2FA in one request. Bot keys
    // already carry the `personal:write` grant and have no password to re-enter.
    if (user.kind === 'session' && !(await requireStepUp(user.id, req.body))) {
      return reply.code(403).send({
        error: 'برای غیرفعال کردن دو مرحلهای، رمز عبور یا کد فعلی لازم است.',
        stepUpRequired: true,
      });
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { totpSecret: null, totpEnabled: false, totpLastStep: null },
    });
    return { ok: true, enabled: false };
  });

  // ── full personal-data export ─────────────────────────────────────────
  app.get('/api/v1/me/account/export', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });

    // Explicit select lists are the second half of the "no secrets" guarantee:
    // no `include: { user: true }` anywhere, so a hash can never be serialised.
    const account = await prisma.user.findUnique({
      where: { id: user.id },
      select: { id: true, email: true, displayName: true, role: true, showActivity: true, totpEnabled: true, createdAt: true },
    });
    if (!account) return reply.code(401).send({ error: 'unauthenticated' });

    const [profiles, playlists, likes, playEvents, artistFollows, userFollows, deviceSync, comments] = await Promise.all([
      prisma.profile.findMany({
        where: { userId: user.id },
        select: { name: true, kidMode: true, isDefault: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
        take: PROFILE_LIMIT,
      }),
      prisma.playlist.findMany({
        where: { ownerId: user.id },
        select: {
          title: true,
          description: true,
          isPublic: true,
          createdAt: true,
          items: {
            orderBy: { position: 'asc' },
            take: ITEMS_PER_PLAYLIST,
            select: { track: { select: { title: true, artistName: true, albumTitle: true } } },
          },
        },
        orderBy: { createdAt: 'asc' },
        take: PLAYLIST_LIMIT,
      }),
      prisma.like.findMany({
        where: { userId: user.id },
        select: { createdAt: true, track: { select: { title: true, artistName: true } } },
        orderBy: { createdAt: 'desc' },
        take: LIMIT,
      }),
      prisma.playEvent.findMany({
        where: { userId: user.id },
        select: { playedAt: true, track: { select: { title: true, artistName: true } } },
        orderBy: { playedAt: 'desc' },
        take: LIMIT,
      }),
      prisma.artistFollow.findMany({
        where: { userId: user.id },
        select: { since: true, artist: { select: { name: true } } },
        orderBy: { since: 'desc' },
        take: FOLLOW_LIMIT,
      }),
      prisma.userFollow.findMany({
        where: { followerId: user.id },
        select: { since: true, following: { select: { displayName: true } } },
        orderBy: { since: 'desc' },
        take: FOLLOW_LIMIT,
      }),
      prisma.deviceSync.findUnique({
        where: { userId: user.id },
        select: { trackId: true, position: true, isPlaying: true, shuffle: true, repeat: true, queueIds: true, updatedAt: true },
      }),
      prisma.trackComment.findMany({
        where: { userId: user.id },
        select: { body: true, atSeconds: true, createdAt: true, track: { select: { title: true, artistName: true } } },
        orderBy: { createdAt: 'desc' },
        take: COMMENT_LIMIT,
      }),
    ]);

    const document = buildAccountExport({ account, profiles, playlists, likes, playEvents, artistFollows, userFollows, deviceSync, comments });
    return reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${accountExportFilename()}"`)
      .send(JSON.stringify(document, null, 2));
  });

  // ── sessions ──────────────────────────────────────────────────────────
  app.get('/api/v1/me/sessions', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    // tokenHash is deliberately not selected: listing sessions must never hand
    // out material that could be replayed as a login.
    const sessions = await prisma.session.findMany({
      where: { userId: user.id },
      select: { id: true, createdAt: true, expiresAt: true },
      orderBy: { createdAt: 'desc' },
    });
    return { sessions };
  });

  app.delete('/api/v1/me/sessions/:id', async (req, reply) => {
    const user = await meWrite(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id?: string };
    if (typeof id !== 'string' || !id) return reply.code(400).send({ error: 'session id لازم است' });
    const result = await prisma.session.deleteMany({ where: ownedSessionFilter(user.id, id) });
    if (result.count === 0) return reply.code(404).send({ error: 'not found' });
    return { ok: true, removed: result.count };
  });
}
