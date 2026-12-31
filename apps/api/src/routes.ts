import type { FastifyInstance } from 'fastify';
import type { Prisma, Track } from '@prisma/client';
import crypto from 'node:crypto';
import { prisma } from './db';
import { hotUrlForObject } from './storage/serve';
import { hashPassword, verifyPassword, createSession, userFromRequest, bearerToken, revokeSession, revokeAllSessions, revokeApiKeys, banActive } from './auth';
import { slugify, probeStream, asBool, publicTrack, publicTracks, TRACK_PUBLIC_SELECT, why, pageOffset, MAX_PAGE_OFFSET } from './lib';
import { normalizeFa, buildTrackSearchText, foldConsonants, trackSearchArms, wordFoldArm, rankSearchResults } from './lib/search-core';
import { issueVerificationEmail } from './mail';
import { normalizePersianName } from './persian-identity';
import { SOURCES, recordVariant } from './sourcer';
import { getConfigFlag } from './config';
import { warmDirectAudioCache } from './audio-cache';
import { streamCacheKey } from './stream';
import { enqueueWarm } from './warm-queue';
import { asWaveform, computeWaveform } from './lib/waveform';
import { FfmpegUnavailableError } from './lib/loudness-scan';
import { resolveMeasurableInput } from './lib/media-input';
import { canEditPlaylist, canManagePlaylist, isMemberRole, playlistRole } from './playlist-access';
import { requirePermission, hasPersonalAccess, hasPersonalWrite, ADMIN_MODULES, can } from './acl';
import { enqueueScrobble } from './lastfm';
import { buildM3U, jalaliYearOfTehran, jalaliYearStartUtc } from '@kanzhe/core';
import { consumeTotp } from './step-up';
import { suggestCorrection } from './search-suggest';
import { safeRequestOrigin } from './lib/origin';
import { createTtlCache } from './lib/ttl-cache';
import { auditFromReq } from './audit';

/**
 * Single-flight for waveform cache misses. A public cache miss otherwise downloads
 * up to 512 MB and runs ffmpeg, so concurrent requests for the same track must not
 * each start their own expensive measurement. Bounded by the per-route rate limit
 * and by the fact that an entry is removed as soon as it settles.
 */
const waveformInFlight = new Map<string, Promise<number[]>>();
let lastDiscoverWarmAt = 0;

/**
 * Hot public aggregates: `/tracks` counts 285k rows and `/artists?sort=popular`
 * groups the whole catalogue on every call. Both change slowly, so a short TTL
 * cache keeps the first request paying the cost and every follow-up instant.
 */
type PopularArtist = {
  id: string;
  name: string;
  slug: string;
  avatarUrl: string | null;
  _count: { tracks: number; follows: number };
};
const popularArtistsCache = createTtlCache<{ artists: PopularArtist[]; total: number }>(60_000, 64);
const publicTrackCountCache = createTtlCache<number>(60_000, 8);

interface HandoffEntry {
  trackId: string;
  positionSec: number;
  deviceName: string;
  updatedAt: number;
}
const handoffStateMap = new Map<string, HandoffEntry>();
const HANDOFF_TTL_MS = 24 * 3600 * 1000;

/**
 * Zero-hit searches are anonymous and attacker-controllable: each one used to
 * write a SearchQuery row AND load 500 titles for the suggestion. Both are
 * remembered for a few minutes per query text, so a flood costs one write and
 * one candidate read per distinct query instead of one per request.
 */
const zeroHitSeenAt = new Map<string, number>();
const ZERO_HIT_TTL_MS = 5 * 60_000;

/**
 * Whole-catalogue ranked search for the strict tier, evaluated in Postgres.
 * Matching still uses the trigram-indexed `searchText` column (same arms as
 * trackSearchArms('strict')), but the relevance score and ordering now happen
 * over EVERY matching row instead of only the page-sized candidate pool the
 * TypeScript ranking used to receive. Returns the requested page of ids plus
 * the true total (COUNT(*) OVER()). Null means "no strict hits": callers then
 * fall through to the phonetic/word-fold tiers below.
 */
async function rankedSearchStrict(raw: string, take: number, skip: number): Promise<{ ids: string[]; total: number } | null> {
  const qNorm = normalizeFa(raw);
  // LIKE metacharacters in the user's query must not act as wildcards.
  const esc = (v: string): string => v.replace(/[\\%_]/g, (m) => `\\${m}`);
  const qLike = esc(raw);
  const nLike = esc(qNorm);
  const rows = await prisma.$queryRaw<Array<{ id: string; total: bigint }>>`
    WITH p AS (SELECT ${raw}::text AS qn, ${qLike}::text AS ql, ${nLike}::text AS nl)
    SELECT t.id, COUNT(*) OVER() AS total
    FROM "Track" t, p
    WHERE t."hiddenFromPublic" = false
      AND (
        t."searchText" ILIKE '%' || p.nl || '%' ESCAPE '\\'
        OR lower(t.title) LIKE '%' || lower(p.ql) || '%' ESCAPE '\\'
        OR lower(t."artistName") LIKE '%' || lower(p.ql) || '%' ESCAPE '\\'
      )
    ORDER BY
      (CASE
         WHEN lower(t.title) = lower(p.qn) THEN 100
         WHEN lower(t."artistName") = lower(p.qn) THEN 95
         WHEN lower(t.title) LIKE lower(p.ql) || '%' ESCAPE '\\' THEN 85
         WHEN lower(t."artistName") LIKE lower(p.ql) || '%' ESCAPE '\\' THEN 80
         WHEN lower(t.title) LIKE '%' || lower(p.ql) || '%' ESCAPE '\\' THEN 70
         WHEN lower(t."artistName") LIKE '%' || lower(p.ql) || '%' ESCAPE '\\' THEN 60
         WHEN t."searchText" ILIKE '%' || p.nl || '%' ESCAPE '\\' THEN 55
         ELSE 0
       END
       + GREATEST(similarity(lower(t.title), lower(p.qn)), similarity(lower(t."artistName"), lower(p.qn))) * 30) DESC,
      t."isFeatured" DESC,
      t."createdAt" DESC
    LIMIT ${take} OFFSET ${skip}`;
  if (rows.length === 0) return null;
  return { ids: rows.map((r) => r.id), total: Number(rows[0].total) };
}
let suggestionTitles: { at: number; titles: string[] } = { at: 0, titles: [] };

function computeWaveformOnce(trackId: string, input: string): Promise<number[]> {
  const running = waveformInFlight.get(trackId);
  if (running) return running;
  const task = computeWaveform(input).finally(() => { waveformInFlight.delete(trackId); });
  waveformInFlight.set(trackId, task);
  return task;
}

export async function registerRoutes(app: FastifyInstance) {
  // ── source registry (public) ─────────────────────────────────────────────
  /** Discoverable list of the pluggable source plugins this server ships. */
  app.get('/api/v1/sources', async () => ({
    sources: SOURCES.map((s) => ({ key: s.key, label: s.label, baseUrl: s.baseUrl, strategy: s.strategy })),
  }));

  /** Home discovery shelves: 7-day trending tracks, latest albums, and top genres. */
  app.get('/api/v1/discover/home', async () => {
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    const trendingSelect = { id: true, slug: true, title: true, artistName: true, albumTitle: true, genre: true, releaseYear: true, coverUrl: true, streamUrl: true, duration: true, qualityBitrate: true, source: true } as const;
    const [topPlays, genreGroups, albumTracks, latestRows] = await Promise.all([
      prisma.playEvent.groupBy({
        by: ['trackId'],
        where: { playedAt: { gte: weekAgo }, track: { hiddenFromPublic: false } },
        _count: { trackId: true },
        orderBy: { _count: { trackId: 'desc' } },
        take: 10,
      }),
      // A genre count is a catalogue fact: filtering it by stream health made every
      // genre look empty (Country read "2" while the table held 244) because the
      // bulk import stores rows unmeasured until the patrol confirms them.
      prisma.track.groupBy({
        by: ['genre'],
        where: { genre: { not: null }, hiddenFromPublic: false },
        _count: { id: true },
        orderBy: { _count: { id: 'desc' } },
        take: 10,
      }),
      prisma.track.findMany({
        where: { albumTitle: { not: null }, hiddenFromPublic: false },
        orderBy: { createdAt: 'desc' },
        take: 40,
        select: { id: true, title: true, artistName: true, albumTitle: true, coverUrl: true, streamUrl: true, duration: true },
      }),
      // Freshly added tracks for the home «تازه‌ترین ترک‌ها» rail.
      prisma.track.findMany({
        where: { hasMeasuredStream: true, hiddenFromPublic: false },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: trendingSelect,
      }),
    ]);

    const latestTrending = (take: number, exclude: string[] = []) => prisma.track.findMany({
      where: {
        hasMeasuredStream: true,
        hiddenFromPublic: false,
        ...(exclude.length > 0 ? { id: { notIn: exclude } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take,
      select: trendingSelect,
    });
    const trendingIds = topPlays.map((p) => p.trackId);
    let trendingRows: Awaited<ReturnType<typeof latestTrending>>;
    if (trendingIds.length > 0) {
      const rows = await prisma.track.findMany({
        where: { id: { in: trendingIds }, hasMeasuredStream: true, hiddenFromPublic: false },
        select: trendingSelect,
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      trendingRows = trendingIds
        .map((id) => byId.get(id))
        .filter((row): row is NonNullable<typeof row> => row !== undefined);
      // A hidden/quarantined or unmeasured row drops out of the ranked set;
      // backfill so the rail is never short.
      if (trendingRows.length < 8) {
        const fill = await latestTrending(8 - trendingRows.length, trendingRows.map((row) => row.id));
        trendingRows = [...trendingRows, ...fill];
      }
    } else {
      trendingRows = await latestTrending(8);
    }

    const albumsMap = new Map<string, { albumTitle: string; artistName: string; coverUrl: string | null; trackCount: number }>();
    for (const t of albumTracks) {
      if (!t.albumTitle) continue;
      const key = `${t.artistName}::${t.albumTitle}`;
      const cur = albumsMap.get(key);
      if (cur) {
        cur.trackCount += 1;
        if (!cur.coverUrl && t.coverUrl) cur.coverUrl = t.coverUrl;
      } else {
        albumsMap.set(key, { albumTitle: t.albumTitle, artistName: t.artistName, coverUrl: t.coverUrl, trackCount: 1 });
      }
    }

    // Warm what the rails are about to show. The old version only nudged the
    // relay socket, so the listener still paid the full resolve on tap; the queue
    // persists the resolution AND the file, and is throttled by its own worker.
    const now = Date.now();
    if (now - lastDiscoverWarmAt > 60_000) {
      lastDiscoverWarmAt = now;
      for (const t of trendingRows.slice(0, 3)) enqueueWarm(t.streamUrl);
    }

    return {
      trending: trendingRows.slice(0, 8),
      latest: latestRows.slice(0, 8),
      newAlbums: [...albumsMap.values()].slice(0, 8),
      topGenres: genreGroups
        .filter((g) => g.genre && g.genre.trim().length > 0)
        .map((g) => ({ genre: g.genre as string, count: g._count.id })),
    };
  });

  // ── auth ────────────────────────────────────────────────────────────────
  app.post('/api/v1/auth/register', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['email', 'password', 'displayName'],
        properties: {
          email: { type: 'string', minLength: 3, maxLength: 320 },
          username: { type: 'string', minLength: 3, maxLength: 32 },
          password: { type: 'string', minLength: 8, maxLength: 1024 },
          displayName: { type: 'string', minLength: 1, maxLength: 80 },
        },
      },
    },
  }, async (req, reply) => {
    if (!(await getConfigFlag('registrationEnabled', true))) {
      return reply.code(403).send({ error: 'ثبتنام در حال حاضر غیرفعال است.' });
    }
    const { email, password, displayName, username } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof email !== 'string' || !email.includes('@') || typeof password !== 'string' || password.length < 8 || typeof displayName !== 'string' || !displayName.trim()) {
      return reply.code(400).send({ error: 'ایمیل معتبر، رمز حداقل ۸ کاراکتر و نام نمایشی لازم است.' });
    }
    const normalizedEmail = email.toLowerCase().trim();
    const rawUsername = typeof username === 'string' && username.trim() ? username.trim().toLowerCase() : null;
    if (rawUsername && !/^[a-z0-9._-]{3,32}$/.test(rawUsername)) {
      return reply.code(400).send({ error: 'نام کاربری باید بین ۳ تا ۳۲ کاراکتر انگلیسی، عدد، نقطه یا خط تیره باشد.' });
    }
    const exists = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (exists) return reply.code(409).send({ error: 'این ایمیل قبلا ثبت شده.' });
    if (rawUsername) {
      const uExists = await prisma.user.findUnique({ where: { username: rawUsername } });
      if (uExists) return reply.code(409).send({ error: 'این نام کاربری قبلاً انتخاب شده است.' });
    }
    // Claimed email and first-registration races never confer operator privileges.
    // Provision initial administrators through the local operator seed command.
    const user = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(74291)`;
      const role = 'user';
      return tx.user.create({
        data: {
          email: normalizedEmail,
          username: rawUsername,
          displayName: displayName.trim(),
          passwordHash: await hashPassword(password),
          role,
        },
        select: { id: true, email: true, username: true, displayName: true, role: true },
      });
    });
    const { token } = await createSession(user.id);
    // Verification link goes out in the background when SMTP is configured;
    // registration must not fail because the mail server is down.
    void issueVerificationEmail(user.id, user.email, process.env.PUBLIC_ORIGIN || 'https://kanzhe.ir').catch(() => undefined);
    return { token, user };
  });

  app.post('/api/v1/auth/login', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['password'],
        properties: {
          email: { type: 'string', minLength: 2, maxLength: 320 },
          username: { type: 'string', minLength: 2, maxLength: 80 },
          identifier: { type: 'string', minLength: 2, maxLength: 320 },
          password: { type: 'string', minLength: 1, maxLength: 1024 },
          totpCode: { type: 'string', minLength: 1, maxLength: 12 },
        },
      },
    },
  }, async (req, reply) => {
    const { email, username, identifier, password, totpCode } = (req.body ?? {}) as Record<string, unknown>;
    const rawId = typeof identifier === 'string' ? identifier.trim()
      : typeof email === 'string' ? email.trim()
      : typeof username === 'string' ? username.trim()
      : '';
    if (!rawId || typeof password !== 'string') {
      return reply.code(400).send({ error: 'نام کاربری یا ایمیل و رمز عبور لازم است.' });
    }
    const norm = rawId.toLowerCase();
    const user = norm.includes('@')
      ? await prisma.user.findUnique({ where: { email: norm } })
      : (await prisma.user.findUnique({ where: { username: norm } }))
        ?? (await prisma.user.findUnique({ where: { email: norm } }));
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      return reply.code(401).send({ error: 'نام کاربری/ایمیل یا رمز عبور اشتباه است.' });
    }
    if (banActive(user)) {
      const until = user.banExpiresAt ? ` تا ${user.banExpiresAt.toISOString().slice(0, 10)}` : '';
      return reply.code(403).send({
        error: `این حساب مسدود شده است${until}${user.banReason ? `؛ دلیل: ${user.banReason}` : ''}.`,
        banned: true,
      });
    }
    // 2FA is an authentication factor, not a decoration on destructive routes:
    // when it is enabled the password alone must never mint a session. The
    // challenge is flagged so a client knows to ask for the second step.
    if (user.totpEnabled) {
      const code = typeof totpCode === 'string' ? totpCode.trim() : '';
      if (!code) {
        return reply.code(401).send({ error: 'کد تأیید دو مرحله‌ای لازم است.', totpRequired: true });
      }
      if (!(await consumeTotp(user.id, code, user))) {
        return reply.code(401).send({ error: 'کد تأیید دو مرحله‌ای نادرست است.', totpRequired: true });
      }
    }
    const ua = req.headers['user-agent'];
    const { token } = await createSession(user.id, {
      userAgent: typeof ua === 'string' ? ua : null,
      ip: req.ip,
    });
    return { token, user: { id: user.id, email: user.email, username: user.username, displayName: user.displayName, role: user.role } };
  });

  /** Revoke the bearer session that made this request. */
  app.post('/api/v1/auth/logout', async (req, reply) => {
    const token = bearerToken(req.headers);
    if (!token) return reply.code(401).send({ error: 'unauthenticated' });
    await revokeSession(token);
    return { ok: true };
  });

  app.get('/api/v1/auth/me', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const row = await prisma.user.findUnique({
      where: { id: user.id },
      select: {
        username: true, phone: true, phoneVerifiedAt: true, googleId: true,
        githubId: true, telegramId: true, showActivity: true, createdAt: true,
        avatarUrl: true, birthDate: true, bio: true,
      },
    });
    if (!row) return reply.code(401).send({ error: 'unauthenticated' });
    return {
      user: {
        ...user,
        username: row.username,
        phone: row.phone,
        phoneVerifiedAt: row.phoneVerifiedAt ? row.phoneVerifiedAt.toISOString() : null,
        googleLinked: Boolean(row.googleId),
        githubLinked: Boolean(row.githubId),
        telegramLinked: Boolean(row.telegramId),
        showActivity: row.showActivity,
        createdAt: row.createdAt.toISOString(),
        avatarUrl: row.avatarUrl,
        birthDate: row.birthDate,
        bio: row.bio,
      },
    };
  });

  /** Update the signed-in listener's own identity fields. */
  app.patch('/api/v1/me/profile', async (req, reply) => {
    const principal = await userFromRequest(req);
    if (!principal) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(principal)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const body = (req.body ?? {}) as {
      displayName?: unknown; username?: unknown; showActivity?: unknown;
      avatarUrl?: unknown; birthDate?: unknown; bio?: unknown;
    };
    const data: {
      displayName?: string; username?: string; showActivity?: boolean;
      avatarUrl?: string | null; birthDate?: string | null; bio?: string | null;
    } = {};
    if (body.displayName !== undefined) {
      if (typeof body.displayName !== 'string') return reply.code(400).send({ error: 'نام نمایشی معتبر نیست.' });
      const name = body.displayName.trim().replace(/\s+/g, ' ');
      if (name.length < 1 || name.length > 80) {
        return reply.code(400).send({ error: 'نام نمایشی باید بین ۱ تا ۸۰ نویسه باشد.' });
      }
      data.displayName = name;
    }
    if (body.username !== undefined) {
      if (typeof body.username !== 'string') return reply.code(400).send({ error: 'نام کاربری معتبر نیست.' });
      const username = body.username.trim().toLowerCase();
      if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
        return reply.code(400).send({ error: 'نام کاربری باید ۳ تا ۳۲ نویسهٔ لاتین (حروف کوچک، عدد، نقطه، خط تیره یا زیرخط) باشد.' });
      }
      data.username = username;
    }
    if (body.showActivity !== undefined) {
      if (typeof body.showActivity !== 'boolean') return reply.code(400).send({ error: 'مقدار نمایش فعالیت معتبر نیست.' });
      data.showActivity = body.showActivity;
    }
    if (body.avatarUrl !== undefined) {
      if (body.avatarUrl === null || body.avatarUrl === '') {
        data.avatarUrl = null;
      } else if (typeof body.avatarUrl === 'string') {
        const raw = body.avatarUrl.trim();
        if (raw.length === 0) {
          data.avatarUrl = null;
        } else {
          let parsed: URL | null = null;
          try { parsed = new URL(raw); } catch { parsed = null; }
          if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || raw.length > 2000) {
            return reply.code(400).send({ error: 'نشانی تصویر پروفایل معتبر نیست.' });
          }
          data.avatarUrl = raw;
        }
      } else {
        return reply.code(400).send({ error: 'نشانی تصویر پروفایل معتبر نیست.' });
      }
    }
    if (body.birthDate !== undefined) {
      if (body.birthDate === null || body.birthDate === '') {
        data.birthDate = null;
      } else if (typeof body.birthDate === 'string') {
        const raw = body.birthDate.trim();
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
        if (!match) return reply.code(400).send({ error: 'تاریخ تولد معتبر نیست.' });
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        const probe = new Date(Date.UTC(year, month - 1, day));
        const valid = probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
        const now = new Date();
        const todayIso = now.toISOString().slice(0, 10);
        if (!valid || year < 1900 || raw > todayIso) {
          return reply.code(400).send({ error: 'تاریخ تولد معتبر نیست.' });
        }
        data.birthDate = raw;
      } else {
        return reply.code(400).send({ error: 'تاریخ تولد معتبر نیست.' });
      }
    }
    if (body.bio !== undefined) {
      if (body.bio === null || body.bio === '') {
        data.bio = null;
      } else if (typeof body.bio === 'string') {
        const bio = body.bio.trim();
        if (bio.length > 300) return reply.code(400).send({ error: 'بیوگرافی حداکثر ۳۰۰ نویسه است.' });
        data.bio = bio.length > 0 ? bio : null;
      } else {
        return reply.code(400).send({ error: 'بیوگرافی معتبر نیست.' });
      }
    }
    if (Object.keys(data).length === 0) return reply.code(400).send({ error: 'هیچ تغییری ارسال نشده است.' });
    try {
      const updated = await prisma.user.update({
        where: { id: principal.id },
        data,
        select: {
          id: true, email: true, displayName: true, role: true, username: true, phone: true,
          phoneVerifiedAt: true, googleId: true, githubId: true, telegramId: true,
          showActivity: true, totpEnabled: true, createdAt: true,
          avatarUrl: true, birthDate: true, bio: true,
        },
      });
      await auditFromReq(req, 'user.profile.update', { type: 'user', id: principal.id }, undefined, undefined, {
        fields: Object.keys(data),
      });
      return {
        user: {
          id: updated.id,
          email: updated.email,
          displayName: updated.displayName,
          role: updated.role,
          kind: principal.kind,
          username: updated.username,
          phone: updated.phone,
          phoneVerifiedAt: updated.phoneVerifiedAt ? updated.phoneVerifiedAt.toISOString() : null,
          googleLinked: Boolean(updated.googleId),
          githubLinked: Boolean(updated.githubId),
          telegramLinked: Boolean(updated.telegramId),
          showActivity: updated.showActivity,
          totpEnabled: updated.totpEnabled,
          createdAt: updated.createdAt.toISOString(),
          avatarUrl: updated.avatarUrl,
          birthDate: updated.birthDate,
          bio: updated.bio,
        },
      };
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') {
        return reply.code(409).send({ error: 'این نام کاربری قبلاً ثبت شده است.' });
      }
      throw err;
    }
  });

  // A signed-in viewer's own permissions are not an admin-scope read. Using
  // GET /admin/acl for this returned 403 to normal listeners on every comment
  // panel, and mixed an administrator surface into a public reading page.
  app.get('/api/v1/me/permissions', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    return {
      permissions: Object.fromEntries(ADMIN_MODULES.map((module) => [module, {
        read: can(user.role, module, 'read', user.scopes),
        write: can(user.role, module, 'write', user.scopes),
      }])),
    };
  });

  /**
   * Change the password and drop every OTHER session — the point of rotating a
   * leaked password is that the attacker's session stops working. There was no
   * route for this at all, so a user could never rotate a compromised password.
   */
  app.post('/api/v1/auth/password', {
    schema: {
      body: {
        type: 'object',
        required: ['currentPassword', 'newPassword'],
        properties: {
          currentPassword: { type: 'string', minLength: 1, maxLength: 200 },
          newPassword: { type: 'string', minLength: 8, maxLength: 200 },
        },
      },
    },
  }, async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!bearerToken(req.headers)) return reply.code(400).send({ error: 'این عملیات با کلید API ممکن نیست؛ با رمز وارد شو.' });
    const { currentPassword, newPassword } = (req.body ?? {}) as { currentPassword?: unknown; newPassword?: unknown };
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      return reply.code(400).send({ error: 'رمز فعلی و رمز جدید لازم است.' });
    }
    if (newPassword.length < 8 || newPassword.length > 200) {
      return reply.code(400).send({ error: 'رمز جدید باید حداقل ۸ کاراکتر باشد.' });
    }
    if (newPassword === currentPassword) return reply.code(400).send({ error: 'رمز جدید با رمز فعلی یکی است.' });
    const row = await prisma.user.findUnique({ where: { id: user.id }, select: { passwordHash: true } });
    if (!row || !(await verifyPassword(currentPassword, row.passwordHash))) {
      return reply.code(401).send({ error: 'رمز فعلی درست نیست.' });
    }
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(newPassword) } });
    // Keep the session that asked for the change, kill the rest — and every API key,
    // which is the same credential class as a session for anyone holding one.
    const revoked = await revokeAllSessions(user.id, bearerToken(req.headers));
    const revokedKeys = await revokeApiKeys(user.id);
    return { ok: true, revokedSessions: revoked, revokedKeys };
  });

  /** Sign out on every device (sessions only — API keys are separate, revocable in the panel). */
  app.post('/api/v1/auth/logout-all', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (user.kind !== 'session') return reply.code(403).send({ error: 'interactive_session_required' });
    const revoked = await revokeAllSessions(user.id);
    return { ok: true, revokedSessions: revoked };
  });

  /**
   * Self-service account deletion (GDPR-style "right to erasure"). Every User
   * relation cascades, so the row and its data go in one statement; the password
   * is required so a borrowed session cannot destroy the account.
   */
  app.delete('/api/v1/auth/account', {
    schema: {
      body: {
        type: 'object',
        required: ['password', 'confirm'],
        properties: {
          password: { type: 'string', minLength: 1, maxLength: 200 },
          confirm: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { password, confirm } = (req.body ?? {}) as { password?: unknown; confirm?: unknown };
    if (typeof password !== 'string') return reply.code(400).send({ error: 'رمز عبور لازم است.' });
    if (confirm !== 'DELETE') return reply.code(400).send({ error: 'برای تأیید، عبارت DELETE را بفرست.' });
    const row = await prisma.user.findUnique({ where: { id: user.id }, select: { passwordHash: true, role: true } });
    if (!row || !(await verifyPassword(password, row.passwordHash))) {
      return reply.code(401).send({ error: 'رمز عبور درست نیست.' });
    }
    // Never let the last superadmin erase the only way back in.
    if (row.role === 'superadmin' && (await prisma.user.count({ where: { role: 'superadmin' } })) <= 1) {
      return reply.code(409).send({ error: 'آخرین سوپرادمین را نمی‌توان حذف کرد.' });
    }
    await prisma.user.delete({ where: { id: user.id } });
    return { ok: true };
  });

  // ── tracks ──────────────────────────────────────────────────────────────
  app.get('/api/v1/tracks', {
    // The catalogue list is the app's hot path, but it also feeds the warm
    // resolver queue, so an anonymous loop over it is work amplification.
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    schema: {
      querystring: {
        type: 'object',
        properties: {
          q: { type: 'string', maxLength: 200 },
          ids: { type: 'string', maxLength: 4000 },
          limit: { type: 'integer', minimum: 1, maximum: 200 },
          offset: { type: 'integer', minimum: 0, maximum: MAX_PAGE_OFFSET },
        },
      },
    },
  }, async (req, reply) => {
    const { q, ids, limit, offset } = (req.query ?? {}) as { q?: string; ids?: string; limit?: string | number; offset?: string | number };
    const take = Math.min(Math.max(Number(limit) || 100, 1), 200);
    const skip = pageOffset(offset);
    // One definition of "what a client may see of a Track" (lib.TRACK_PUBLIC_SELECT);
    // this list used to carry its own copy and drift from the other routes.
    const select = TRACK_PUBLIC_SELECT;

    // Queue hydration: DeviceSync stores only track ids, so the player asks for
    // exactly those rows and relies on the response order to rebuild its queue.
    const wanted = ids ? ids.split(',').map((id) => id.trim()).filter(Boolean) : [];
    if (wanted.length > 0) {
      if (wanted.length > 100) return reply.code(400).send({ error: 'حداکثر ۱۰۰ شناسه در هر درخواست.' });
      const uniqueWanted = [...new Set(wanted)];
      // Quarantined rows stay in the table but must never reach a client: this list
      // is what the player hydrates a synced queue from. Duplicates in the queue
      // are kept: the response must preserve one entry per requested id.
      const rows = await prisma.track.findMany({ where: { id: { in: uniqueWanted }, hiddenFromPublic: false }, select });
      const byId = new Map(rows.map((row) => [row.id, row]));
      return { tracks: publicTracks(wanted.map((id) => byId.get(id)).filter((row): row is NonNullable<typeof row> => row !== undefined)) };
    }

    const raw = q?.trim();
    if (!raw) {
      // The catalogue size is identical for every anonymous caller and changes
      // slowly: cache it for a minute instead of counting 285k rows per request.
      const cachedTotal = skip === 0 ? publicTrackCountCache.get('public') : undefined;
      const [tracks, total] = await Promise.all([
        prisma.track.findMany({
          where: { hiddenFromPublic: false },
          select,
          orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
          take,
          skip,
        }),
        cachedTotal !== undefined
          ? Promise.resolve(cachedTotal)
          : prisma.track.count({ where: { hiddenFromPublic: false } }),
      ]);
      if (cachedTotal === undefined && skip === 0) publicTrackCountCache.set('public', total);
      // `total` is the catalogue size, not the page length: every other list route
      // (archive, albums) already answers it and clients were guessing from `length`.
      // Warm the resolver-backed rows of this page in the background: the app
      // renders them as tappable cards, and a 7–15 s cold resolve on tap is what
      // users read as "this track does not play".
      // Take the first resolver-backed rows of the page, not the first rows: the
      // newest imports are usually direct links, so slicing by index warmed
      // nothing at all.
      const resolverRows = skip === 0
        ? tracks
          .map((row) => (row as { streamUrl?: string }).streamUrl)
          .filter((url): url is string => typeof url === 'string' && url.startsWith('/api/v1/discover/'))
          .slice(0, 4)
        : [];
      for (const url of resolverRows) enqueueWarm(url);
      return { tracks: publicTracks(tracks), total, limit: take, offset: skip };
    }

    // Persian skeleton search (came from the kanzhe platform): the folded query and
    // its consonant skeleton match the precomputed, trigram-indexed `searchText`
    // column — matching happens in Postgres, not by walking the whole table. The
    // arms come from lib/search-core so the Telegram bot folds identically.
    const or = trackSearchArms(raw);

    // Postgres decides *whether* a row matches; it cannot say how well, and the
    // skeleton arm matches loosely ("Jack Beats" answers a BTS query). Ranking the
    // bounded page puts an exact artist/title hit first instead of insertion order.
    const pageSize = Math.min(take, 200);
    const orderBy = [{ isFeatured: 'desc' as const }, { createdAt: 'desc' as const }];
    // Pick ONE arm set for the whole query, not just the first page: using the
    // strict arms only when page 1 was empty meant a phonetic (loose) match set
    // vanished from page 2 onward because every later offset stayed strict.
    // Relevance ranking only reorders rows we actually fetched, so the page must
    // be a wider candidate pool than the requested page: DB order (featured /
    // createdAt) says nothing about how well a row matches. First 200 results
    // are ranked as one set; paging beyond that falls back to plain fetch.
    const rankedWindow = skip + pageSize <= 200;
    const poolTake = rankedWindow ? Math.min(200, skip + Math.max(pageSize * 5, 60)) : pageSize;
    const poolSkip = rankedWindow ? 0 : skip;
    // Strict tier: rank the whole catalogue in Postgres (trigram index on
    // searchText + exact/prefix/contains/similarity score) and return the page
    // straight away. Only when that finds nothing do we fall through to the
    // phonetic/word-fold tiers, which still use the padded candidate pool.
    const strictRanked = await rankedSearchStrict(raw, pageSize, skip).catch(() => null);
    if (strictRanked && strictRanked.total > 0) {
      const found = strictRanked.ids.length > 0
        ? await prisma.track.findMany({ where: { id: { in: strictRanked.ids }, hiddenFromPublic: false }, select })
        : [];
      const byId = new Map(found.map((row) => [row.id, row]));
      const ordered = strictRanked.ids.map((id) => byId.get(id)).filter((row): row is NonNullable<typeof row> => row !== undefined);
      return { tracks: publicTracks(ordered), total: strictRanked.total, limit: pageSize, offset: skip };
    }
    let total = 0;
    let rows: Prisma.TrackGetPayload<{ select: typeof TRACK_PUBLIC_SELECT }>[] = [];
    // Only when the literal arms have no hits anywhere do we widen to the
    // phonetic arms. Wide-first was the bug: one skeleton hit dragged in rows
    // that merely rhymed in consonants and pushed real matches down the page.
    if (total === 0) {
      const looseWhere = { hiddenFromPublic: false, OR: or };
      const [looseTotal, looseRows] = await Promise.all([
        prisma.track.count({ where: looseWhere }),
        prisma.track.findMany({ where: looseWhere, select, orderBy, take: poolTake, skip: poolSkip }),
      ]);
      total = looseTotal;
      rows = looseRows;
    }
    // Last-resort tier for Finglish/compound names: whole-query skeleton fails
    // when words are split differently or one vowel/consonant is doubled wrong.
    // Require every word's consonant fold instead of the full query run.
    if (total === 0) {
      const wordArm = wordFoldArm(raw);
      if (wordArm) {
        const wordWhere = { hiddenFromPublic: false, OR: [...or, wordArm] };
        const [wordTotal, wordRows] = await Promise.all([
          prisma.track.count({ where: wordWhere }),
          prisma.track.findMany({ where: wordWhere, select, orderBy, take: poolTake, skip: poolSkip }),
        ]);
        total = wordTotal;
        rows = wordRows;
      }
    }
    if (total === 0) rows = [];
    const ranked = rankSearchResults(rows, raw);
    const tracks = rankedWindow ? ranked.slice(skip, skip + pageSize) : ranked;
    // A zero-hit query is a product signal: group them in the admin panel and
    // decide which source/artist to add next. Never block the response on it.
    // Tested against the total, not the current page, so the logging and
    // suggestion are independent of `skip`.
    if (total === 0) {
      const now = Date.now();
      const lastLogged = zeroHitSeenAt.get(raw) ?? 0;
      if (now - lastLogged > ZERO_HIT_TTL_MS) {
        if (zeroHitSeenAt.size > 2000) zeroHitSeenAt.clear();
        zeroHitSeenAt.set(raw, now);
        void prisma.searchQuery.create({ data: { query: raw.slice(0, 200), resultCount: 0 } }).catch(() => {});
      }
      // Bounded candidate set: a small install has few titles; a large one gets
      // the closest of the most recently added 500 instead of a full scan.
      if (now - suggestionTitles.at > ZERO_HIT_TTL_MS) {
        const candidates = await prisma.track.findMany({
          where: { hiddenFromPublic: false },
          select: { title: true },
          orderBy: { createdAt: 'desc' },
          take: 500,
        });
        suggestionTitles = { at: now, titles: candidates.map((row) => row.title) };
      }
      const suggestion = suggestCorrection(raw, suggestionTitles.titles);
      return { tracks: publicTracks(tracks), ...(suggestion ? { suggestion } : {}) };
    }
    return { tracks: publicTracks(tracks) };
  });

  /** One track — the detail page and share links resolve here. */
  /**
   * Public track by slug — the address the download/SEO pages use. A slug is stable
   * and readable (`/track/<slug>`), where the UUID route is not linkable.
   */
  app.get('/api/v1/tracks/by-slug/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const track = await prisma.track.findFirst({
      where: { slug, hiddenFromPublic: false },
      include: {
        artist: { select: { id: true, name: true, slug: true, avatarUrl: true } },
        mediaObject: {
          select: {
            replicas: {
              where: { status: 'READY', backend: 'ftp-hot' },
              select: { key: true },
              orderBy: { verifiedAt: 'desc' },
              take: 1,
            },
          },
        },
        coverMediaObject: {
          select: {
            replicas: {
              where: { status: 'READY', backend: 'ftp-hot' },
              select: { key: true },
              orderBy: { verifiedAt: 'desc' },
              take: 1,
            },
          },
        },
      },
    });
    if (!track) return reply.code(404).send({ error: 'not found' });
    return { track: publicTrack(track) };
  });

  app.get('/api/v1/tracks/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    // A quarantined row stays reachable by id unless the read itself filters it:
    // the slug route and every list go through publicTracks, this one did not.
    const track = await prisma.track.findFirst({
      where: { id, hiddenFromPublic: false },
      include: {
        artist: { select: { id: true, name: true, slug: true, avatarUrl: true } },
        mediaObject: {
          select: {
            replicas: {
              where: { status: 'READY', backend: 'ftp-hot' },
              select: { key: true },
              orderBy: { verifiedAt: 'desc' },
              take: 1,
            },
          },
        },
        coverMediaObject: {
          select: {
            replicas: {
              where: { status: 'READY', backend: 'ftp-hot' },
              select: { key: true },
              orderBy: { verifiedAt: 'desc' },
              take: 1,
            },
          },
        },
      },
    });
    if (!track) return reply.code(404).send({ error: 'not found' });
    return { track: publicTrack(track) };
  });

  /**
   * Seek-bar profile for one track (public — the read tier every other track
   * endpoint uses: no auth, the baseline limiter).
   *
   * `Track.waveform` is the only source a client ever sees; the public track
   * payload stays unchanged, so a list of 200 tracks never carries 200 numbers
   * each. A cache miss resolves a measurable input the same way the loudness
   * route does, computes once, persists, and returns.
   */
  app.get('/api/v1/tracks/:id/waveform', {
    // A cache miss downloads the whole file and runs ffmpeg. Keep the public
    // surface narrow: 10 misses/minute per client, with single-flight above
    // collapsing concurrent requests for the same track into one measurement.
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const track = await prisma.track.findFirst({
      where: { id, hiddenFromPublic: false },
      select: { id: true, waveform: true, sourceUrl: true, streamUrl: true },
    });
    if (!track) return reply.code(404).send({ error: 'not found' });
    const cached = asWaveform(track.waveform);
    if (cached) return { bins: cached };

    const source = await resolveMeasurableInput(track);
    // `/api/v1/media/...` paths resolve to this server, and a track with no
    // local file and no public stream has nothing to profile — say so instead of
    // inventing a flat line.
    if ('error' in source) return reply.code(404).send({ error: 'no measurable audio source for this track' });

    let bins: number[];
    try {
      bins = await computeWaveformOnce(id, source.input);
    } catch (err) {
      if (err instanceof FfmpegUnavailableError) return reply.code(503).send({ error: err.message });
      // Public route: the raw ffmpeg/stderr reason (paths, command shape) stays in
      // the log; the client only learns that measuring failed.
      console.warn(`[waveform] ${id} measurement failed: ${why(err)}`);
      return reply.code(502).send({ error: 'اندازه‌گیری waveform برای این ترک ممکن نشد' });
    }

    // Cache it so the next read is a plain row fetch. A failed write must not
    // fail the response: the client already has the peaks it asked for.
    await prisma.track.update({ where: { id }, data: { waveform: bins } }).catch(() => null);
    return { bins };
  });

  /** Import by URL — the archive-first gate runs here: probe then store. */
  app.post('/api/v1/tracks/import-url', async (req, reply) => {
    // Route through the ACL matrix (not an inline role list) so it matches every
    // other track write: editors/superadmins pass, and a `tracks:write` API key
    // is honoured too — the old check denied a correctly scoped bot.
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    for (const field of ['title', 'artistName', 'streamUrl', 'coverUrl', 'albumTitle', 'source'] as const) {
      if (rawBody[field] !== undefined && rawBody[field] !== null && typeof rawBody[field] !== 'string') {
        return reply.code(400).send({ error: `فیلد ${field} باید متن باشد.` });
      }
    }
    const title = typeof rawBody.title === 'string' ? rawBody.title.trim() : '';
    const artistName = typeof rawBody.artistName === 'string' ? rawBody.artistName.trim() : '';
    const streamUrl = typeof rawBody.streamUrl === 'string' ? rawBody.streamUrl.trim() : '';
    if (!title || !artistName || !streamUrl) return reply.code(400).send({ error: 'title, artistName, streamUrl لازم است.' });
    const albumTitle = typeof rawBody.albumTitle === 'string' && rawBody.albumTitle.trim()
      ? rawBody.albumTitle.trim()
      : null;
    const source = typeof rawBody.source === 'string' && rawBody.source.trim()
      ? rawBody.source.trim()
      : 'LOCAL';

    const ok = await probeStream(streamUrl);
    if (!ok) return reply.code(422).send({ error: 'استریم پروب نشد (۲xx/۲۰۶ لازم است) — ذخیره نشد.' });

    // Same policy as the admin edit route: only a well-formed http(s) cover URL
    // may be stored. `httpx://…` and schemeless junk used to reach the DB here.
    let coverUrl: string | null = null;
    if (typeof rawBody.coverUrl === 'string' && rawBody.coverUrl.trim()) {
      try {
        const parsed = new URL(rawBody.coverUrl.trim());
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') coverUrl = rawBody.coverUrl.trim();
      } catch { /* ignore a malformed cover URL instead of storing it */ }
    }

    let artist = await prisma.artist.findFirst({ where: { name: artistName } });
    if (!artist) {
      try {
        artist = await prisma.artist.create({ data: { name: artistName, slug: slugify(artistName, 'artist') } });
      } catch {
        artist = await prisma.artist.findFirst({ where: { name: artistName } });
      }
    }
    if (!artist) return reply.code(500).send({ error: 'artist create failed' });

    // Identity is the unique (title, artistName) pair — the same key the
    // sourcer's persist() uses. Upserting by a fabricated sourceId let two
    // spellings of one song create two rows; a slug collision aborted the import.
    const normalizedTitle = title.trim();
    const normalizedArtist = artistName.trim();
    const baseSlug = slugify(`${normalizedArtist}-${normalizedTitle}`, 'rjplay');
    const identity = { title: normalizedTitle, artistName: normalizedArtist };
    const searchText = buildTrackSearchText(normalizedTitle, normalizedArtist);
    const searchFold = foldConsonants(`${normalizedTitle} ${normalizedArtist}`);
    const update = {
      streamUrl,
      coverUrl,
      ...(albumTitle ? { albumTitle } : {}),
      hasMeasuredStream: true,
      searchText,
      searchFold,
    };
    const create = {
      slug: baseSlug,
      title: normalizedTitle,
      artistName: normalizedArtist,
      artistId: artist.id,
      coverUrl,
      streamUrl,
      qualityBitrate: 320,
      source,
      sourceId: `manual-${baseSlug}`,
      hasMeasuredStream: true,
      albumTitle,
      searchText,
      searchFold,
    };
    let track: Track;
    try {
      track = await prisma.track.upsert({ where: { title_artistName: identity }, update, create });
    } catch (err) {
      if ((err as { code?: string })?.code !== 'P2002') throw err;
      // A different row owns the slug/sourceId: keep the identity and retry
      // with fresh unique keys instead of losing the track.
      const slug = `${baseSlug}-${Date.now().toString(36)}`;
      track = await prisma.track.upsert({
        where: { title_artistName: identity },
        update,
        create: { ...create, slug, sourceId: `manual-${slug}` },
      });
    }
    await recordVariant(track.id, streamUrl, track.qualityBitrate, source).catch(() => null);
    return { track: publicTrack(track) };
  });

  app.post('/api/v1/tracks/:id/plays', {
    // Play events are public (a guest listen is real), but an unthrottled
    // endpoint is a one-line analytics-poisoning tool.
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const principal = await userFromRequest(req);
    const user = principal && hasPersonalWrite(principal) ? principal : null;
    const track = await prisma.track.findUnique({
      where: { id },
      select: { id: true, title: true, artistName: true, albumTitle: true, duration: true },
    });
    if (!track) return reply.code(404).send({ error: 'not found' });
    // Family profiles: a play may also be attributed to a profile, when the
    // caller names one it owns. The global PlayEvent keeps analytics whole.
    const profileId = ((req.body ?? {}) as Record<string, unknown>).profileId;
    const ownedProfile = user && typeof profileId === 'string' && profileId
      ? await prisma.profile.findFirst({ where: { id: profileId, userId: user.id }, select: { id: true } })
      : null;
    // Honest counting: a single listen can fire this endpoint more than once (a
    // resume, a re-focused tab, a double-tap). For an identified listener, ignore
    // a re-report of the same track inside a short window. Guests (userId null)
    // are not deduped here — collapsing them would undercount real listeners; the
    // per-IP rate limit is their ceiling. Genuine repeat plays past the window
    // still count, so the window stays well under a song's length.
    const PLAY_DEDUPE_MS = 30_000;
    if (user) {
      const since = new Date(Date.now() - PLAY_DEDUPE_MS);
      const recent = await prisma.playEvent.findFirst({
        where: { userId: user.id, trackId: id, playedAt: { gte: since } },
        select: { id: true },
      });
      if (recent) return { ok: true, deduped: true };
    }
    await prisma.$transaction(async (tx) => {
      await tx.playEvent.create({ data: { trackId: id, userId: user?.id ?? null } });
      if (ownedProfile) await tx.profilePlay.create({ data: { profileId: ownedProfile.id, trackId: id } });
    });
    // Last.fm is opt-in and best-effort: the enqueue runs after the play is
    // recorded, and `enqueueScrobble` swallows its own failures, so a slow or
    // broken Last.fm can never affect the play response.
    if (user) void enqueueScrobble(user.id, track);
    return { ok: true };
  });

  /**
   * Today's featured picks, chosen from the newest playable tracks.
   *
   * Deterministic for the whole day (every visitor sees the same shelf) and
   * different tomorrow. Only rows with artwork and a measured stream are eligible:
   * a cover-less pick is what put an empty square at the top of the home page.
   */
  const rotatingFeatured = async (): Promise<Array<Record<string, unknown>>> => {
    const pool = await prisma.track.findMany({
      where: { coverUrl: { not: null }, hasMeasuredStream: true, hiddenFromPublic: false },
      orderBy: { createdAt: 'desc' },
      take: 400,
      select: TRACK_PUBLIC_SELECT,
    });
    if (pool.length === 0) return [];
    // Seeded shuffle: same seed for the whole day, no random() so two pods agree.
    let seed = Math.floor(Date.now() / 86_400_000) % 2147483647;
    const picks: Array<Record<string, unknown>> = [];
    const remaining = [...pool];
    while (picks.length < Math.min(12, pool.length) && remaining.length > 0) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const picked = remaining.splice(seed % remaining.length, 1)[0];
      if (picked) picks.push(picked as Record<string, unknown>);
    }
    return picks;
  };

  // ── platform rails (measured only: counts from real tables) ──────────────
  app.get('/api/v1/rails', async (req) => {
    const user = await userFromRequest(req);

    // Weekly top: real play events in the last 7 days
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    // The three rails begin from independent reads, so run them concurrently
    // instead of three sequential round-trips to Postgres.
    const [topRows, recent, featured] = await Promise.all([
      prisma.playEvent.groupBy({
        by: ['trackId'],
        where: { playedAt: { gte: weekAgo }, track: { hiddenFromPublic: false } },
        _count: true,
        orderBy: { _count: { trackId: 'desc' } },
        take: 10,
      }),
      user
        ? prisma.playEvent.findMany({
            where: { userId: user.id, track: { hiddenFromPublic: false } },
            orderBy: { playedAt: 'desc' },
            take: 30,
            include: { track: { select: { artistName: true } } },
          })
        : Promise.resolve([] as never[]),
      prisma.track.findMany({ where: { isFeatured: true, hiddenFromPublic: false }, take: 12, orderBy: { createdAt: 'asc' } }),
    ]);

    // Round 2: hydrate the two rails that depend on round-1 ids, again in parallel.
    const topIds = topRows.map((r) => r.trackId);
    const artists = [...new Set(recent.map((e) => e.track.artistName))].slice(0, 5);
    const [weeklyRows, dailyMix] = await Promise.all([
      topIds.length ? prisma.track.findMany({ where: { id: { in: topIds }, hiddenFromPublic: false } }) : Promise.resolve([]),
      artists.length
        ? prisma.track.findMany({
            where: { artistName: { in: artists }, hiddenFromPublic: false, NOT: { id: { in: recent.map((e) => e.trackId) } } },
            take: 12,
          })
        : Promise.resolve([]),
    ]);
    // `findMany({ in })` does not preserve the groupBy ranking; rebuild it so
    // "weekly top" is actually ordered by plays.
    const weeklyById = new Map(weeklyRows.map((row) => [row.id, row]));
    const weeklyTracks = topIds.flatMap((id) => {
      const row = weeklyById.get(id);
      return row ? [row] : [];
    });

    // An explicit pin wins; with nothing pinned the rail rotates once a day.
    // `findMany({ isFeatured: true })` alone meant one flagged row — including a
    // row a test flagged — stayed at the top of the app forever, looking stuck.
    // Check visibility again after filtering so an all-hidden pin set still
    // falls back to the rotating rail instead of an empty shelf.
    const visibleFeatured = featured.filter((track) => (track as { hiddenFromPublic?: boolean }).hiddenFromPublic !== true);
    const featuredRows = visibleFeatured.length > 0 ? visibleFeatured : await rotatingFeatured();

    return {
      weeklyTop: publicTracks(weeklyTracks),
      dailyMix: publicTracks(dailyMix),
      featured: publicTracks(featuredRows),
      meta: { weeklyTopMeasured: topIds.length > 0 },
    };
  });

  /** Artist autocomplete & listing — the search box and admin panel browse artists. */
  app.get('/api/v1/artists', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          q: { type: 'string', maxLength: 200 },
          limit: { type: 'integer', minimum: 1, maximum: 100 },
          offset: { type: 'integer', minimum: 0, maximum: MAX_PAGE_OFFSET },
          // 'popular' ranks by follows, then catalogue size: the home shelf used
          // the alphabetical default and showed the same twelve artists forever.
          sort: { type: 'string', enum: ['name', 'popular'] },
        },
      },
    },
  }, async (req) => {
    const { q, limit, offset, sort } = (req.query ?? {}) as { q?: string; limit?: string | number; offset?: string | number; sort?: string };
    const take = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const skip = pageOffset(offset);
    const raw = q?.trim();
    // Only artists that actually have something to play. Importing a source's
    // artist directory created ~950 rows with no track behind them, and a shelf
    // of empty profiles is worse than a shorter list — enrichment turns them up
    // here automatically once a track lands.
    const where = {
      tracks: { some: { hiddenFromPublic: false } },
      ...(raw
        ? {
            OR: [
              { name: { contains: raw, mode: 'insensitive' as const } },
              { name: { contains: normalizeFa(raw) } },
              // Persian alias (ArtistAlias) so «محسن چاوشی» finds "Mohsen Chavoshi".
              { aliases: { some: { normalized: { contains: normalizePersianName(raw) } } } },
            ],
          }
        : {}),
    };
    // Popular sort over 285k tracks: Prisma's orderBy _count makes Postgres
    // evaluate correlated subqueries per artist (6.7 s measured on production).
    // Two grouped subqueries joined once answer the same ranking in ~0.4 s, and
    // the first result is cached for a minute because the catalogue is static
    // between imports. Search queries and name sort keep the Prisma path (the
    // raw query does not express the alias/name search arms).
    if (sort === 'popular' && !raw) {
      const cacheKey = `${take}:${skip}`;
      const cached = popularArtistsCache.get(cacheKey);
      if (cached) return { ...cached, limit: take, offset: skip };
      type RawRow = {
        id: string;
        name: string;
        slug: string;
        avatarUrl: string | null;
        trackCount: number;
        followCount: number;
      };
      const [rows, totalRows] = await Promise.all([
        prisma.$queryRaw<RawRow[]>`
          SELECT a.id, a.name, a.slug, a."avatarUrl",
                 t.track_count AS "trackCount",
                 COALESCE(f.follow_count, 0) AS "followCount"
          FROM "Artist" a
          JOIN (
            SELECT "artistId", count(*)::int AS track_count
            FROM "Track"
            WHERE "hiddenFromPublic" = false AND "artistId" IS NOT NULL
            GROUP BY "artistId"
          ) t ON t."artistId" = a.id
          LEFT JOIN (
            SELECT "artistId", count(*)::int AS follow_count
            FROM "ArtistFollow"
            GROUP BY "artistId"
          ) f ON f."artistId" = a.id
          ORDER BY "followCount" DESC, "trackCount" DESC, a.name ASC
          LIMIT ${take} OFFSET ${skip}
        `,
        prisma.$queryRaw<Array<{ total: number }>>`
          SELECT count(DISTINCT "artistId")::int AS total
          FROM "Track"
          WHERE "hiddenFromPublic" = false AND "artistId" IS NOT NULL
        `,
      ]);
      const artists: PopularArtist[] = rows.map((row) => ({
        id: row.id,
        name: row.name,
        slug: row.slug,
        avatarUrl: row.avatarUrl,
        _count: { tracks: Number(row.trackCount) || 0, follows: Number(row.followCount) || 0 },
      }));
      const total = Number(totalRows[0]?.total) || 0;
      const payload = { artists, total };
      popularArtistsCache.set(cacheKey, payload);
      return { ...payload, limit: take, offset: skip };
    }
    const [artists, total] = await Promise.all([
      prisma.artist.findMany({
        where,
        select: {
          id: true,
          name: true,
          slug: true,
          avatarUrl: true,
          _count: { select: { tracks: { where: { hiddenFromPublic: false } }, follows: true } },
        },
        orderBy: sort === 'popular'
          ? [{ follows: { _count: 'desc' } }, { tracks: { _count: 'desc' } }, { name: 'asc' }]
          : { name: 'asc' },
        take,
        skip,
      }),
      prisma.artist.count({ where }),
    ]);
    return { artists, total, limit: take, offset: skip };
  });

  async function loadSimilarArtists(artistId: string, tracks: Array<{ genre?: string | null }>) {
    const genres = Array.from(new Set(tracks.map((t) => t.genre).filter((g): g is string => Boolean(g))));
    if (genres.length > 0) {
      const matched = await prisma.artist.findMany({
        where: {
          id: { not: artistId },
          tracks: { some: { genre: { in: genres }, hiddenFromPublic: false } },
        },
        select: { id: true, name: true, slug: true, avatarUrl: true, verified: true, _count: { select: { tracks: { where: { hiddenFromPublic: false } } } } },
        take: 6,
      });
      if (matched.length > 0) return matched;
    }
    return prisma.artist.findMany({
      where: { id: { not: artistId }, tracks: { some: { hiddenFromPublic: false } } },
      select: { id: true, name: true, slug: true, avatarUrl: true, verified: true, _count: { select: { tracks: { where: { hiddenFromPublic: false } } } } },
      take: 6,
    });
  }


/**
 * An artist's tracks are the ones they are credited on — as the primary artist or
 * as a feature. Reading only `Track.artistId` hid every collaboration from the
 * featured artist's own page.
 */
async function artistCreditTracks(
  artistId: string,
  orderBy: { title: 'asc' } | { createdAt: 'desc' },
  take: number,
  skip: number,
) {
  const where = { OR: [{ artistId }, { credits: { some: { artistId } } }], hiddenFromPublic: false };
  const [tracks, total] = await Promise.all([
    prisma.track.findMany({ where, orderBy, take, skip }),
    prisma.track.count({ where }),
  ]);
  return { tracks, total };
}

/**
 * The albums behind an artist's tracks.
 *
 * An artist page that lists 92 tracks and no albums reads as an artist with no
 * albums, even when every track carries its `albumTitle`. Grouping happens here so
 * the client does not have to load the whole discography to draw a shelf.
 */
async function artistAlbums(artistId: string) {
  const rows = await prisma.track.findMany({
    where: {
      OR: [{ artistId }, { credits: { some: { artistId } } }],
      albumTitle: { not: null },
      hiddenFromPublic: false,
    },
    select: { albumTitle: true, coverUrl: true, releaseYear: true, artistName: true },
  });

  const groups = new Map<
    string,
    { title: string; trackCount: number; coverUrl: string | null; releaseYear: number | null; artistName: string }
  >();
  for (const row of rows) {
    const title = (row.albumTitle ?? '').trim();
    if (!title) continue;
    const group = groups.get(title) ?? {
      title,
      trackCount: 0,
      coverUrl: null,
      releaseYear: null,
      artistName: row.artistName,
    };
    group.trackCount += 1;
    if (!group.coverUrl && row.coverUrl) group.coverUrl = row.coverUrl;
    if (!group.releaseYear && row.releaseYear) group.releaseYear = row.releaseYear;
    groups.set(title, group);
  }
  return [...groups.values()]
    .filter((album) => album.trackCount > 0)
    .sort((a, b) => b.trackCount - a.trackCount || a.title.localeCompare(b.title));
}

  app.get('/api/v1/artists/by-slug/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const { limit, offset, sort } = (req.query ?? {}) as { limit?: string | number; offset?: string | number; sort?: string };
    const take = Math.min(Math.max(Number(limit) || 60, 1), 100);
    const skip = pageOffset(offset);
    const orderBy = sort === 'title' ? { title: 'asc' as const } : { createdAt: 'desc' as const };
    const artist = await prisma.artist.findFirst({
      where: { OR: [{ slug }, { name: { equals: slug, mode: 'insensitive' } }] },
      select: { id: true, name: true, slug: true, avatarUrl: true, bio: true, bannerUrl: true, verified: true },
    });
    if (!artist) return reply.code(404).send({ error: 'not found' });
    const { tracks, total } = await artistCreditTracks(artist.id, orderBy, take, skip);
    const [similarArtists, albums] = await Promise.all([
      loadSimilarArtists(artist.id, tracks),
      artistAlbums(artist.id),
    ]);
    return {
      artist: {
        id: artist.id,
        name: artist.name,
        slug: artist.slug,
        avatarUrl: artist.avatarUrl,
        bio: artist.bio,
        bannerUrl: artist.bannerUrl,
        verified: artist.verified,
        totalTracks: total,
      },
      albums,
      tracks: publicTracks(tracks),
      similarArtists,
      total,
      limit: take,
      offset: skip,
    };
  });

  app.get('/api/v1/artists/by-id/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { limit, offset, sort } = (req.query ?? {}) as { limit?: string | number; offset?: string | number; sort?: string };
    const take = Math.min(Math.max(Number(limit) || 60, 1), 100);
    const skip = pageOffset(offset);
    const orderBy = sort === 'title' ? { title: 'asc' as const } : { createdAt: 'desc' as const };
    const artist = await prisma.artist.findUnique({
      where: { id },
      select: { id: true, name: true, slug: true, avatarUrl: true, bio: true, bannerUrl: true, verified: true },
    });
    if (!artist) return reply.code(404).send({ error: 'not found' });

    // Credits, not the single artistId: an artist's page has to show the tracks
    // they were *on*, including features, and a collaboration row must never be
    // the page for the people on it.
    const { tracks, total } = await artistCreditTracks(artist.id, orderBy, take, skip);
    const [similarArtists, albums] = await Promise.all([
      loadSimilarArtists(artist.id, tracks),
      artistAlbums(artist.id),
    ]);
    return {
      artist: {
        id: artist.id,
        name: artist.name,
        slug: artist.slug,
        avatarUrl: artist.avatarUrl,
        bio: artist.bio,
        bannerUrl: artist.bannerUrl,
        verified: artist.verified,
        totalTracks: total,
      },
      albums,
      tracks: publicTracks(tracks),
      similarArtists,
      total,
      limit: take,
      offset: skip,
    };
  });

  /**
   * Personal listening dashboard.
   *
   * `PlayEvent` already carries one row per play with a timestamp, but nothing
   * reads it back to the person who made the rows — the profile showed three
   * counters and a share card. This aggregates the window so the app can draw it.
   */
  app.get('/api/v1/me/stats', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalAccess(user)) return reply.code(403).send({ error: 'personal:read scope required for API keys' });

    const days = Math.min(Math.max(Number((req.query as { days?: string })?.days) || 30, 1), 365);
    const since = new Date(Date.now() - days * 24 * 3600 * 1000);
    const where = { userId: user.id, playedAt: { gte: since } };

    const [plays, events, hourRows, dayRows] = await Promise.all([
      prisma.playEvent.count({ where }),
      prisma.playEvent.findMany({
        where,
        select: { trackId: true, track: { select: { id: true, title: true, artistName: true, coverUrl: true, duration: true } } },
        orderBy: { playedAt: 'desc' },
      }),
      prisma.$queryRaw<Array<{ hour: number; n: bigint }>>`
        SELECT EXTRACT(HOUR FROM ("playedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tehran'))::int AS hour, count(*)::bigint AS n
        FROM "PlayEvent" WHERE "userId" = ${user.id} AND "playedAt" >= ${since}
        GROUP BY 1 ORDER BY 1
      `,
      prisma.$queryRaw<Array<{ day: Date; n: bigint }>>`
        SELECT date_trunc('day', "playedAt") AS day, count(*)::bigint AS n
        FROM "PlayEvent" WHERE "userId" = ${user.id} AND "playedAt" >= ${since}
        GROUP BY 1 ORDER BY 1
      `,
    ]);

    const byArtist = new Map<string, { name: string; plays: number; seconds: number }>();
    const byTrack = new Map<string, { id: string; title: string; artistName: string; coverUrl: string | null; plays: number }>();
    let seconds = 0;
    for (const event of events) {
      const track = event.track;
      seconds += track.duration || 0;
      const artist = byArtist.get(track.artistName) ?? { name: track.artistName, plays: 0, seconds: 0 };
      artist.plays += 1;
      artist.seconds += track.duration || 0;
      byArtist.set(track.artistName, artist);

      const row = byTrack.get(track.id) ?? {
        id: track.id,
        title: track.title,
        artistName: track.artistName,
        coverUrl: track.coverUrl,
        plays: 0,
      };
      row.plays += 1;
      byTrack.set(track.id, row);
    }

    const byHour = Array.from({ length: 24 }, () => 0);
    for (const row of hourRows) byHour[row.hour] = Number(row.n);

    return {
      windowDays: days,
      plays,
      minutes: Math.round(seconds / 60),
      uniqueTracks: byTrack.size,
      uniqueArtists: byArtist.size,
      topArtists: [...byArtist.values()]
        .sort((a, b) => b.plays - a.plays)
        .slice(0, 8)
        .map((row) => ({ name: row.name, plays: row.plays, minutes: Math.round(row.seconds / 60) })),
      topTracks: [...byTrack.values()].sort((a, b) => b.plays - a.plays).slice(0, 8),
      byHour,
      // Every day in the window, including the quiet ones: a chart that only draws
      // the days with plays collapses into one wide bar when the week is uneven.
      byDay: (() => {
        const counts = new Map(dayRows.map((row) => [row.day.toISOString().slice(0, 10), Number(row.n)]));
        const span = Math.min(days, 30);
        return Array.from({ length: span }, (_, index) => {
          const date = new Date(Date.now() - (span - 1 - index) * 24 * 3600 * 1000).toISOString().slice(0, 10);
          return { date, plays: counts.get(date) ?? 0 };
        });
      })(),
    };
  });

  /**
   * Personal rails for the home screen.
   *
   * "Continue" is the tail of the listener's own history; "for you" leans on the
   * artists they actually play and offers tracks they have not played yet. Both
   * come from PlayEvent, which until now was only written to.
   */
  app.get('/api/v1/me/rails', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalAccess(user)) return reply.code(403).send({ error: 'personal:read scope required for API keys' });

    const recent = await prisma.playEvent.findMany({
      where: { userId: user.id },
      orderBy: { playedAt: 'desc' },
      take: 40,
      select: { trackId: true, playedAt: true },
    });

    const seen: string[] = [];
    const playedIds = new Set<string>();
    for (const event of recent) {
      playedIds.add(event.trackId);
      if (!seen.includes(event.trackId)) seen.push(event.trackId);
    }

    const continueIds = seen.slice(0, 10);
    const continueRows = continueIds.length > 0
      ? await prisma.track.findMany({
          where: { id: { in: continueIds }, hiddenFromPublic: false },
          take: 10,
        })
      : [];
    // `findMany({ in })` loses the play order; restore the most-recent-first
    // order the Continue rail is supposed to show.
    const continueById = new Map(continueRows.map((track) => [track.id, track]));
    const continueTracks = continueIds
      .map((id) => continueById.get(id))
      .filter((track): track is NonNullable<typeof track> => track !== undefined);

    // The artists behind those plays, in the order they were played.
    const creditRows = continueTracks.length > 0
      ? await prisma.trackArtist.findMany({
          where: { trackId: { in: continueTracks.map((track) => track.id) } },
          select: { artistId: true, position: true },
        })
      : [];
    const topArtists = [...new Set(creditRows.filter((row) => row.position === 0).map((row) => row.artistId))].slice(0, 4);

    const forYou = topArtists.length > 0
      ? await prisma.track.findMany({
          where: {
            hiddenFromPublic: false,
            id: { notIn: [...playedIds] },
            OR: [{ artistId: { in: topArtists } }, { credits: { some: { artistId: { in: topArtists } } } }],
          },
          orderBy: { createdAt: 'desc' },
          take: 12,
        })
      : await prisma.track.findMany({
          where: { hiddenFromPublic: false },
          orderBy: { createdAt: 'desc' },
          take: 12,
        });

    return {
      continue: publicTracks(continueTracks),
      forYou: publicTracks(forYou),
    };
  });

  // ── likes ───────────────────────────────────────────────────────────────
  app.post('/api/v1/tracks/:id/like', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id } = req.params as { id: string };
    // Without this check the insert violates the FK and Fastify answers 500.
    const track = await prisma.track.findUnique({ where: { id }, select: { id: true } });
    if (!track) return reply.code(404).send({ error: 'track not found' });
    await prisma.like.upsert({ where: { userId_trackId: { userId: user.id, trackId: id } }, update: {}, create: { userId: user.id, trackId: id } });
    return { ok: true };
  });

  app.delete('/api/v1/tracks/:id/like', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id } = req.params as { id: string };
    await prisma.like.deleteMany({ where: { userId: user.id, trackId: id } });
    return { ok: true };
  });

  app.get('/api/v1/likes', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalAccess(user)) return reply.code(403).send({ error: 'personal:read scope required for API keys' });
    const likes = await prisma.like.findMany({ where: { userId: user.id }, include: { track: true }, orderBy: { createdAt: 'desc' } });
    return { tracks: publicTracks(likes.map((l) => l.track)) };
  });

  // ── playlists ───────────────────────────────────────────────────────────
  app.get('/api/v1/playlists', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalAccess(user)) return reply.code(403).send({ error: 'personal:read scope required for API keys' });
    const playlists = await prisma.playlist.findMany({
      where: { OR: [{ ownerId: user.id }, { members: { some: { userId: user.id } } }] },
      include: {
        // The list view needs each item's id and a cover, not every track's
        // metadata: a library of 200 playlists used to load tens of thousands of
        // full rows just to draw tiles.
        items: {
          where: { track: { hiddenFromPublic: false } },
          orderBy: { position: 'asc' },
          select: { id: true, position: true, track: { select: { id: true, coverUrl: true, hiddenFromPublic: true } } },
        },
        _count: { select: { items: { where: { track: { hiddenFromPublic: false } } } } },
        members: { include: { user: { select: { id: true, displayName: true } } } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    // Invite codes are an owner-only secret; collaborators still need the list.
    return {
      playlists: playlists.map((playlist) => {
        const role = playlistRole(playlist.ownerId, user.id, playlist.members.find((m) => m.userId === user.id));
        const { inviteCode, inviteRole, ...rest } = playlist;
        return {
          ...rest,
          items: rest.items
            .filter((item) => item.track?.hiddenFromPublic !== true)
            .map((item) => ({ ...item, track: publicTrack(item.track) })),
          role,
          ...(role === 'owner' && user.kind === 'session' ? { inviteCode, inviteRole } : {}),
        };
      }),
    };
  });

  app.post('/api/v1/playlists', {
    // A typed body makes the contract explicit and stops the `isPublic: "false"`
    // class at the edge (AJV coerces "false" → false for a boolean property).
    schema: {
      body: {
        type: 'object',
        properties: {
          title: { type: 'string', minLength: 2, maxLength: 80 },
          description: { type: ['string', 'null'], maxLength: 500 },
          isPublic: { type: 'boolean' },
        },
      },
    },
  }, async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { title, description, isPublic } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof title !== 'string' || title.trim().length < 2) return reply.code(400).send({ error: 'عنوان پلیلیست لازم است.' });
    const playlist = await prisma.playlist.create({
      data: { ownerId: user.id, title: title.trim(), description: typeof description === 'string' ? description : null, isPublic: asBool(isPublic) },
    });
    return { playlist };
  });

  /** Public curated playlists — auto-generated tops + any public list (no auth). */
  /**
   * Minimal public playlist index for the sitemap.
   *
   * The web sitemap has always called this path; it simply was never registered, so
   * public playlists never appeared in `sitemap.xml` (the fetch failed silently).
   */
  app.get('/api/v1/playlists/public', async () => {
    const playlists = await prisma.playlist.findMany({
      where: { isPublic: true },
      select: { id: true, updatedAt: true },
      orderBy: { updatedAt: 'desc' },
      take: 2000,
    });
    return { playlists };
  });

  app.get('/api/v1/playlists/discover', async () => {
    const playlists = await prisma.playlist.findMany({
      where: { isPublic: true, items: { some: { track: { hiddenFromPublic: false } } } },
      // Explicit select: the raw row carries `inviteCode`, and a leaked invite
      // code let an anonymous visitor join any public playlist as `editor`.
      select: {
        id: true,
        ownerId: true,
        title: true,
        description: true,
        coverUrl: true,
        isAuto: true,
        autoKind: true,
        createdAt: true,
        updatedAt: true,
        owner: { select: { id: true, displayName: true } },
        // A preview, not the playlist: with 12 genre rails of 250 tracks each this
        // route was returning megabytes and the home page tried to render every
        // item — it froze on the loading shell. `trackCount` carries the real size.
        _count: { select: { items: { where: { track: { hiddenFromPublic: false } } } } },
        items: {
          where: { track: { hiddenFromPublic: false } },
          orderBy: { position: 'asc' },
          take: 6,
          select: { id: true, position: true, track: { select: { id: true, slug: true, title: true, artistName: true, coverUrl: true, duration: true, hiddenFromPublic: true } } },
        },
      },
      // Fetch a wider window, then rank it: ordering purely by `updatedAt` gave the
      // home page twenty bars of whichever rails refreshed last (after a bulk
      // import that was twenty genre rails and no chart at all).
      orderBy: { updatedAt: 'desc' },
      take: 60,
    });
    const rank = (kind: string | null): number => {
      if (!kind) return 0; // a real person's public playlist comes first
      if (kind.startsWith('chart_')) return 1;
      if (kind === 'weekly_top' || kind === 'monthly_top' || kind === 'daily_mix') return 2;
      if (kind.startsWith('persian_') || kind.startsWith('mood_')) return 3;
      if (kind.startsWith('genre_')) return 4;
      return 5; // audius_<genre>, fresh_drops, …
    };
    const ordered = playlists
      .map((p, index) => ({ p, index, rank: rank(p.autoKind) }))
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .slice(0, 20)
      .map((entry) => entry.p);
    return {
      playlists: ordered.map((playlist) => ({
        ...playlist,
        items: playlist.items
          .filter((item) => item.track?.hiddenFromPublic !== true)
          .map((item) => ({ ...item, track: publicTrack(item.track) })),
      })),
    };
  });

  /** Resolve a playlist plus the caller's role; null when the playlist is gone. */
  async function playlistWithRole(id: string, userId: string | null) {
    const playlist = await prisma.playlist.findUnique({
      where: { id },
      include: {
        owner: { select: { id: true, displayName: true } },
        items: { orderBy: { position: 'asc' }, include: { track: true } },
        members: { include: { user: { select: { id: true, displayName: true } } } },
      },
    });
    if (!playlist) return null;
    const membership = userId ? playlist.members.find((member) => member.userId === userId) : undefined;
    return { playlist, role: playlistRole(playlist.ownerId, userId, membership) };
  }

  /** One playlist: public lists are readable, private ones need a role. */
  app.get('/api/v1/playlists/:id', async (req, reply) => {
    const viewer = await userFromRequest(req);
    if (viewer && !hasPersonalAccess(viewer)) return reply.code(403).send({ error: 'personal:read scope required for API keys' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, viewer?.id ?? null);
    if (!found) return reply.code(404).send({ error: 'not found' });
    const { playlist, role } = found;
    if (!playlist.isPublic && !role) return reply.code(404).send({ error: 'not found' });
    const { inviteCode, inviteRole, members, ...rest } = playlist;
    // Collaborator identities are for the people who share the list. A public
    // playlist is readable by anyone with the link, so an anonymous visitor got
    // the full member list (ids + display names) — a privacy leak with no
    // product value. Non-members now get a count instead.
    const visibleMembers = role ? members : [];
    return {
      playlist: {
        ...rest,
        // Same reason the list endpoint selects explicitly: `sourceUrl` on a
        // locally imported track is a server path, not a client field.
        items: rest.items
          .filter((item) => item.track?.hiddenFromPublic !== true)
          .map((item) => ({ ...item, track: publicTrack(item.track) })),
        members: visibleMembers,
        memberCount: members.length,
        role,
        canEdit: canEditPlaylist(role),
        canManage: canManagePlaylist(role),
        ...(role === 'owner' && viewer?.kind === 'session' ? { inviteCode, inviteRole } : {}),
      },
    };
  });

  /** Owner edits metadata (collaborators cannot rename or publish). */
  app.patch('/api/v1/playlists/:id', {
    schema: {
      body: {
        type: 'object',
        properties: {
          title: { type: 'string', minLength: 2, maxLength: 80 },
          description: { type: ['string', 'null'], maxLength: 500 },
          isPublic: { type: 'boolean' },
        },
      },
    },
  }, async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند پلی‌لیست را تغییر دهد.' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const data: { title?: string; description?: string | null; isPublic?: boolean } = {};
    if (typeof body.title === 'string') {
      if (body.title.trim().length < 2) return reply.code(400).send({ error: 'عنوان پلی‌لیست خیلی کوتاه است.' });
      data.title = body.title.trim().slice(0, 80);
    }
    if (typeof body.description === 'string' || body.description === null) {
      data.description = typeof body.description === 'string' ? body.description.trim().slice(0, 500) || null : null;
    }
    if (typeof body.isPublic === 'boolean') data.isPublic = body.isPublic;
    const playlist = await prisma.playlist.update({ where: { id }, data });
    const { inviteCode, inviteRole, ...rest } = playlist;
    return {
      playlist: {
        ...rest,
        ...(user.kind === 'session' ? { inviteCode, inviteRole } : {}),
      },
    };
  });

  app.delete('/api/v1/playlists/:id', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند پلی‌لیست را حذف کند.' });
    await prisma.playlist.delete({ where: { id } });
    return { ok: true };
  });

  /** Owner adds a collaborator by the email of an existing account. */
  app.post('/api/v1/playlists/:id/members', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند همکار اضافه کند.' });
    const body = (req.body ?? {}) as { email?: unknown; role?: unknown };
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email) return reply.code(400).send({ error: 'ایمیل همکار لازم است.' });
    const target = await prisma.user.findUnique({ where: { email }, select: { id: true, displayName: true } });
    if (!target) return reply.code(404).send({ error: 'کاربری با این ایمیل پیدا نشد.' });
    if (target.id === found.playlist.ownerId) return reply.code(400).send({ error: 'سازنده از قبل مالک پلی‌لیست است.' });
    const role = isMemberRole(body.role) ? body.role : 'editor';
    const member = await prisma.playlistMember.upsert({
      where: { playlistId_userId: { playlistId: id, userId: target.id } },
      update: { role },
      create: { playlistId: id, userId: target.id, role },
    });
    return { member: { ...member, user: target } };
  });

  /** Owner changes a collaborator's role. */
  app.patch('/api/v1/playlists/:id/members/:userId', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id, userId } = req.params as { id: string; userId: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند نقش‌ها را تغییر دهد.' });
    const body = (req.body ?? {}) as { role?: unknown };
    if (!isMemberRole(body.role)) return reply.code(400).send({ error: 'نقش باید editor یا viewer باشد.' });
    const result = await prisma.playlistMember.updateMany({ where: { playlistId: id, userId }, data: { role: body.role } });
    if (result.count === 0) return reply.code(404).send({ error: 'همکار پیدا نشد.' });
    return { ok: true, role: body.role };
  });

  /** Owner removes a collaborator; a collaborator can remove themselves. */
  app.delete('/api/v1/playlists/:id/members/:userId', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id, userId } = req.params as { id: string; userId: string };
    if (userId !== user.id) {
      const found = await playlistWithRole(id, user.id);
      if (!found) return reply.code(404).send({ error: 'not found' });
      if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند همکار را حذف کند.' });
    }
    await prisma.playlistMember.deleteMany({ where: { playlistId: id, userId } });
    return { ok: true };
  });

  /** Create or rotate the join code (owner only). */
  app.post('/api/v1/playlists/:id/invite', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند لینک دعوت بسازد.' });
    const body = (req.body ?? {}) as { role?: unknown };
    const role = isMemberRole(body.role) ? body.role : 'editor';
    // 5 bytes -> 10 hex chars; a collision just retries.
    let inviteCode: string | null = null;
    for (let attempt = 0; attempt < 5 && !inviteCode; attempt += 1) {
      const candidate = crypto.randomBytes(5).toString('hex');
      const taken = await prisma.playlist.findUnique({ where: { inviteCode: candidate }, select: { id: true } });
      if (!taken) inviteCode = candidate;
    }
    if (!inviteCode) return reply.code(503).send({ error: 'ساخت کد دعوت ممکن نشد.' });
    await prisma.playlist.update({ where: { id }, data: { inviteCode, inviteRole: role } });
    // A scoped key may rotate a code but only a session may read the secret;
    // the owner session gets it from the playlist detail route.
    return { ok: true, ...(user.kind === 'session' ? { inviteCode, inviteRole: role } : {}) };
  });

  app.delete('/api/v1/playlists/:id/invite', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند لینک دعوت را ببندد.' });
    await prisma.playlist.update({ where: { id }, data: { inviteCode: null } });
    return { ok: true };
  });

  /** Join a playlist through its invite code; the code decides the role. */
  app.post('/api/v1/playlists/join', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const body = (req.body ?? {}) as { code?: unknown };
    const code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : '';
    if (!code) return reply.code(400).send({ error: 'کد دعوت لازم است.' });
    const playlist = await prisma.playlist.findUnique({ where: { inviteCode: code } });
    if (!playlist) return reply.code(404).send({ error: 'کد دعوت معتبر نیست.' });
    if (playlist.ownerId === user.id) return reply.code(400).send({ error: 'این پلی‌لیست مال خودت است.' });
    const role = isMemberRole(playlist.inviteRole) ? playlist.inviteRole : 'editor';
    await prisma.playlistMember.upsert({
      where: { playlistId_userId: { playlistId: playlist.id, userId: user.id } },
      update: { role },
      create: { playlistId: playlist.id, userId: user.id, role },
    });
    return { playlist: { id: playlist.id, title: playlist.title }, role };
  });

  /**
   * Playlist porting — paste a track list (one per line, `Artist - Title` or just
   * `Title`); every line is fuzzy-matched against the archive with the same
   * Persian skeleton search the API uses (order-insensitive artist/title pairing).
   * Lines that match nothing are returned verbatim — nothing is ever invented.
   */
  app.post('/api/v1/playlists/import', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const body = (req.body ?? {}) as { title?: string; text?: string; isPublic?: boolean };
    const text = typeof body.text === 'string' ? body.text : '';
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .slice(0, 200);
    if (lines.length === 0) return reply.code(400).send({ error: 'متنی برای ورود پیدا نشد.' });

    // Resolve each line through the indexed search path instead of pulling the
    // whole catalogue into memory: `trackSearchArms` is the same predicate
    // GET /tracks?q= uses, and the folded column is trigram-indexed. One bounded
    // query per line (25 candidates) keeps memory flat as the archive grows.
    type ImportCandidate = {
      id: string;
      title: string;
      artistName: string;
      searchText: string | null;
      isrc: string | null;
    };
    const CANDIDATE_SELECT = { id: true, title: true, artistName: true, searchText: true, isrc: true };
    const ISRC_RE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i;

    const pickBest = (rows: ImportCandidate[], cleaned: string, parts: string[]): ImportCandidate | null => {
      if (rows.length === 0) return null;
      const lowered = cleaned.toLowerCase();
      const norm = normalizeFa(cleaned);
      const scored = rows.map((row) => {
        const title = row.title.toLowerCase();
        const artist = row.artistName.toLowerCase();
        let score = 0;
        if (parts.length >= 2) {
          const first = parts[0]!.toLowerCase();
          const rest = parts.slice(1).join(' ').toLowerCase();
          if (title.includes(first) && artist.includes(rest)) score += 4;
          if (title.includes(rest) && artist.includes(first)) score += 4;
        }
        if (title.includes(lowered)) score += 3;
        if (artist.includes(lowered)) score += 3;
        if (row.searchText && row.searchText.includes(norm)) score += 1;
        return { row, score };
      });
      scored.sort((a, b) => b.score - a.score);
      return scored[0] && scored[0].score > 0 ? scored[0].row : null;
    };

    const matchLine = async (cleaned: string): Promise<ImportCandidate | null> => {
      if (ISRC_RE.test(cleaned)) {
        const exact = (await prisma.track.findFirst({
          where: { isrc: cleaned.toUpperCase(), hiddenFromPublic: false },
          select: CANDIDATE_SELECT,
        })) as ImportCandidate | null;
        if (exact) return exact;
      }
      const parts = cleaned
        .split(/\s+[–—]\s+|\s+-\s+|\t|\s*\|\s*/)
        .map((part) => part.trim())
        .filter(Boolean);
      const rows = (await prisma.track.findMany({
        where: { hiddenFromPublic: false, OR: trackSearchArms(cleaned) },
        select: CANDIDATE_SELECT,
        orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
        take: 25,
      })) as ImportCandidate[];
      return pickBest(rows, cleaned, parts);
    };

    const matched: Array<{ line: string; trackId: string; title: string; artistName: string }> = [];
    const unmatched: string[] = [];
    const duplicates: string[] = [];
    const seen = new Set<string>();
    // Bounded concurrency: 20 lines per batch instead of up to 200 serial
    // round-trips, while still keeping the database load flat.
    const BATCH_SIZE = 20;
    for (let offset = 0; offset < lines.length; offset += BATCH_SIZE) {
      const batch = lines.slice(offset, offset + BATCH_SIZE);
      const resolved = await Promise.all(batch.map(async (line) => {
        const cleaned = line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim();
        return { line, track: cleaned ? await matchLine(cleaned) : null };
      }));
      for (const { line, track } of resolved) {
        if (!track) {
          unmatched.push(line);
        } else if (seen.has(track.id)) {
          duplicates.push(line);
        } else {
          seen.add(track.id);
          matched.push({ line, trackId: track.id, title: track.title, artistName: track.artistName });
        }
      }
    }

    if (matched.length === 0) return reply.code(422).send({ error: 'هیچ تِرکی تطبیق داده نشد.', unmatched, duplicates, matched: [] });
    const title = (typeof body.title === 'string' && body.title.trim() ? body.title.trim() : `ورودی ${new Date().toISOString().slice(0, 10)}`).slice(0, 80);
    // One unit of work: a failed item insert used to leave an empty playlist behind.
    const playlist = await prisma.$transaction(async (tx) => {
      const created = await tx.playlist.create({
        data: { ownerId: user.id, title, description: 'واردشده از فهرست متنی', isPublic: asBool(body.isPublic) },
      });
      await tx.playlistItem.createMany({
        data: matched.map((m, index) => ({ playlistId: created.id, trackId: m.trackId, position: index })),
        skipDuplicates: true,
      });
      return created;
    });
    return { playlist, matched, unmatched, duplicates };
  });

  app.post('/api/v1/playlists/:id/items', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id } = req.params as { id: string };
    const { trackId } = (req.body ?? {}) as { trackId?: unknown };
    // A non-string (or unknown) id used to reach Prisma: an object produced a
    // P2003 and a 500 that echoed the query and this file's absolute path.
    if (typeof trackId !== 'string' || trackId.trim() === '') return reply.code(400).send({ error: 'trackId لازم است.' });
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!found.role) return reply.code(404).send({ error: 'not found' });
    if (!canEditPlaylist(found.role)) return reply.code(403).send({ error: 'این پلی‌لیست برای تو فقط خواندنی است.' });
    const exists = await prisma.track.findFirst({ where: { id: trackId, hiddenFromPublic: false }, select: { id: true } });
    if (!exists) return reply.code(404).send({ error: 'track not found' });
    // `count()` reuses a position after a delete, so two rows could share one
    // and the rendered order became non-deterministic. Serialize max+insert per
    // playlist so concurrent adds cannot claim the same position.
    const lockId = [...`playlist-items:${id}`].reduce((hash, ch) => (hash * 31 + ch.charCodeAt(0)) | 0, 0);
    const item = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockId})`;
      const last = await tx.playlistItem.aggregate({ where: { playlistId: id }, _max: { position: true } });
      const position = (last._max.position ?? -1) + 1;
      return tx.playlistItem.upsert({
        where: { playlistId_trackId: { playlistId: id, trackId } },
        update: {},
        create: { playlistId: id, trackId, position },
      });
    });
    return { item };
  });

  app.delete('/api/v1/playlists/:id/items/:itemId', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id, itemId } = req.params as { id: string; itemId: string };
    const found = await playlistWithRole(id, user.id);
    if (!found || !found.role) return reply.code(404).send({ error: 'not found' });
    if (!canEditPlaylist(found.role)) return reply.code(403).send({ error: 'این پلی‌لیست برای تو فقط خواندنی است.' });
    await prisma.playlistItem.deleteMany({ where: { id: itemId, playlistId: id } });
    return { ok: true };
  });

  /** Reorder items: the body must be a full permutation of the current ids. */
  app.post('/api/v1/playlists/:id/reorder', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required for API keys' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, user.id);
    if (!found || !found.role) return reply.code(404).send({ error: 'not found' });
    if (!canEditPlaylist(found.role)) return reply.code(403).send({ error: 'این پلی‌لیست برای تو فقط خواندنی است.' });
    const { itemIds } = (req.body ?? {}) as { itemIds?: unknown };
    const current = found.playlist.items.map((item) => item.id);
    if (
      !Array.isArray(itemIds) ||
      itemIds.length !== current.length ||
      new Set(itemIds).size !== current.length ||
      !itemIds.every((itemId) => typeof itemId === 'string' && current.includes(itemId))
    ) {
      return reply.code(400).send({ error: 'فهرست باید جایگشت کامل آیتم‌های فعلی باشد.' });
    }
    await prisma.$transaction(
      (itemIds as string[]).map((itemId, position) => prisma.playlistItem.update({ where: { id: itemId }, data: { position } })),
    );
    return { ok: true };
  });

  /** Export a playlist (M3U for any player, JSON for porting) — same visibility as reading it. */
  app.get('/api/v1/playlists/:id/export', {
    schema: {
      querystring: {
        type: 'object',
        properties: { format: { type: 'string', enum: ['m3u', 'json', 'xspf', 'csv', 'nfo'] } },
      },
    },
  }, async (req, reply) => {
    const viewer = await userFromRequest(req);
    if (viewer && !hasPersonalAccess(viewer)) return reply.code(403).send({ error: 'personal:read scope required for API keys' });
    const { id } = req.params as { id: string };
    const { format } = (req.query ?? {}) as { format?: string };
    const found = await playlistWithRole(id, viewer?.id ?? null);
    if (!found) return reply.code(404).send({ error: 'not found' });
    const { playlist, role } = found;
    if (!playlist.isPublic && !role) return reply.code(404).send({ error: 'not found' });

    // Relative media URLs only resolve inside this app; make them absolute so
    // the exported file plays in any player on any device.
    const origin = safeRequestOrigin({
      protocol: req.protocol,
      host: req.headers.host,
      forwardedHost: req.headers['x-forwarded-host'],
      forwardedProto: req.headers['x-forwarded-proto'],
    });
    const entries = playlist.items
      .filter((item) => item.track?.hiddenFromPublic !== true)
      .map((item) => ({
        title: item.track.title,
        artistName: item.track.artistName,
        albumTitle: item.track.albumTitle,
        releaseYear: item.track.releaseYear,
        duration: item.track.duration,
        streamUrl: /^https?:\/\//i.test(item.track.streamUrl) ? item.track.streamUrl : `${origin}${item.track.streamUrl}`,
      }));
    const safeName = playlist.title.replace(/[\\/:*?"<>|\r\n]+/g, '').trim().slice(0, 60) || 'playlist';
    const ext = format === 'json' ? 'json' : format === 'xspf' ? 'xspf' : format === 'csv' ? 'csv' : format === 'nfo' ? 'nfo' : 'm3u';
    const disposition = `attachment; filename="playlist.${ext}"; filename*=UTF-8''${encodeURIComponent(`${safeName}.${ext}`)}`;
    if (format === 'csv') {
      const cell = (v: unknown) => {
        let t = String(v ?? '').replace(/\r?\n/g, ' ');
        if (/^[=+\-@]/.test(t)) t = `'${t}`;
        return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
      };
      const rows = [['title', 'artist', 'album', 'year', 'duration', 'url'].map(cell).join(','),
        ...entries.map((e) => [e.title, e.artistName, e.albumTitle, e.releaseYear, e.duration, e.streamUrl].map(cell).join(','))];
      return reply.type('text/csv; charset=utf-8').header('Content-Disposition', disposition).send('\uFEFF' + rows.join('\r\n') + '\r\n');
    }
    if (format === 'nfo') {
      const lines = [
        `Playlist: ${playlist.title}`,
        `Tracks: ${entries.length}`,
        ...(playlist.description ? [`Description: ${playlist.description}`] : []),
        '',
        ...entries.map((e, i) => `${String(i + 1).padStart(2, '0')}. ${e.artistName} - ${e.title}${e.albumTitle ? ` [${e.albumTitle}${e.releaseYear ? `, ${e.releaseYear}` : ''}]` : ''} (${Math.floor((e.duration || 0) / 60)}:${String(Math.floor((e.duration || 0) % 60)).padStart(2, '0')})`),
      ];
      return reply.type('text/plain; charset=utf-8').header('Content-Disposition', disposition).send(lines.join('\r\n') + '\r\n');
    }
    if (format === 'xspf') {
      const eq = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const xml = ['<?xml version="1.0" encoding="UTF-8"?>', '<playlist version="1" xmlns="http://xspf.org/ns/0/">', `<title>${eq(playlist.title)}</title>`, '<trackList>',
        ...entries.map((e) => `<track><location>${eq(e.streamUrl)}</location><title>${eq(e.title)}</title><creator>${eq(e.artistName)}</creator><duration>${Math.round((e.duration || 0) * 1000)}</duration></track>`),
        '</trackList></playlist>'].join('\n');
      return reply.type('application/xspf+xml; charset=utf-8').header('Content-Disposition', disposition).send(xml);
    }
    if (format === 'json') {
      return reply
        .type('application/json; charset=utf-8')
        .header('Content-Disposition', disposition)
        .send({
          playlist: { id: playlist.id, title: playlist.title, description: playlist.description, createdAt: playlist.createdAt },
          items: entries,
        });
    }
    return reply
      .type('audio/x-mpegurl; charset=utf-8')
      .header('Content-Disposition', disposition)
      .send(buildM3U(entries));
  });

  // ── recent (real PlayEvents) ────────────────────────────────────────────
  app.get('/api/v1/recent', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalAccess(user)) return reply.code(403).send({ error: 'personal:read scope required for API keys' });
    const events = await prisma.playEvent.findMany({
      where: { userId: user.id, track: { hiddenFromPublic: false } },
      orderBy: { playedAt: 'desc' },
      take: 20,
      distinct: ['trackId'],
      include: { track: true },
    });
    return { tracks: publicTracks(events.map((e) => e.track)) };
  });

  // ── Personal Wrapped: a year of real PlayEvents, aggregated ──────────────
  app.get('/api/v1/me/wrapped', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalAccess(user)) return reply.code(403).send({ error: 'personal:read scope required for API keys' });
    const { year } = (req.query ?? {}) as { year?: string };
    // Iran is UTC+03:30 year-round (no DST since 2022). A "year" is the Jalali
    // year the UI shows, so the window runs Nowruz-to-Nowruz in Tehran time —
    // Gregorian Jan 1 boundaries would split Farvardin across two reports.
    const TEHRAN_OFFSET_MS = 3.5 * 3600 * 1000;
    const requested = Number(year);
    // An out-of-range year used to fall back to the current one silently; the
    // client then rendered a report for a year it never asked for.
    if (year !== undefined && (!Number.isInteger(requested) || requested < 1300 || requested > 2100)) {
      return reply.code(400).send({ error: 'سال باید بین ۱۳۰۰ و ۲۱۰۰ باشد.' });
    }
    const y = Number.isInteger(requested) && requested >= 1300 && requested <= 2100
      ? requested
      : jalaliYearOfTehran(new Date());
    const start = jalaliYearStartUtc(y);
    const end = jalaliYearStartUtc(y + 1);
    const tehran = (d: Date) => new Date(d.getTime() + TEHRAN_OFFSET_MS);

    const events = await prisma.playEvent.findMany({
      where: { userId: user.id, playedAt: { gte: start, lt: end }, track: { hiddenFromPublic: false } },
      include: { track: { select: { id: true, artistName: true, duration: true, source: true } } },
    });

    let totalSeconds = 0;
    const byTrack = new Map<string, number>();
    const byArtist = new Map<string, number>();
    const bySource = new Map<string, number>();
    const byHour = new Array<number>(24).fill(0);
    const days = new Set<string>();

    for (const e of events) {
      totalSeconds += e.track?.duration ?? 0;
      if (e.track) {
        byTrack.set(e.track.id, (byTrack.get(e.track.id) ?? 0) + 1);
        byArtist.set(e.track.artistName, (byArtist.get(e.track.artistName) ?? 0) + 1);
        bySource.set(e.track.source, (bySource.get(e.track.source) ?? 0) + 1);
      }
      byHour[tehran(e.playedAt).getUTCHours()] += 1;
      days.add(tehran(e.playedAt).toISOString().slice(0, 10));
    }

    const topIds = [...byTrack.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const topRows = topIds.length
      ? await prisma.track.findMany({ where: { id: { in: topIds.map((x) => x[0]) }, hiddenFromPublic: false } })
      : [];
    const rank = new Map(topIds.map((x, i) => [x[0], i]));
    const topTracks = topRows
      .map((t) => ({ ...t, plays: byTrack.get(t.id) ?? 0 }))
      .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
      .map((t) => publicTrack(t));

    const rankList = (m: Map<string, number>) =>
      [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count]) => ({ name, count }));

    return {
      year: y,
      totals: {
        plays: events.length,
        minutes: Math.round(totalSeconds / 60),
        distinctTracks: byTrack.size,
        distinctArtists: byArtist.size,
        activeDays: days.size,
      },
      topTracks,
      topArtists: rankList(byArtist),
      topSources: rankList(bySource),
      byHour,
      peakHour: events.length ? byHour.indexOf(Math.max(...byHour)) : null,
    };
  });

  /** Save active playback state for Cross-Device Handoff (Spotify-Connect style). */
  app.put('/api/v1/handoff', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal_write_required' });
    const body = (req.body ?? {}) as { trackId?: unknown; positionSec?: unknown; deviceName?: unknown };
    const trackId = typeof body.trackId === 'string' ? body.trackId.trim().slice(0, 100) : '';
    if (!trackId) return reply.code(400).send({ error: 'trackId required' });
    const positionSec = typeof body.positionSec === 'number' && Number.isFinite(body.positionSec)
      ? Math.max(0, Math.round(body.positionSec))
      : 0;
    const deviceName = typeof body.deviceName === 'string' && body.deviceName.trim()
      ? body.deviceName.trim().slice(0, 60)
      : 'Kanzhe Device';

    if (handoffStateMap.size >= 5000) {
      const oldestKey = handoffStateMap.keys().next().value;
      if (oldestKey) handoffStateMap.delete(oldestKey);
    }
    handoffStateMap.set(user.id, { trackId, positionSec, deviceName, updatedAt: Date.now() });
    return { ok: true };
  });

  /** Read the user's latest Cross-Device Handoff state with full track payload. */
  app.get('/api/v1/handoff', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    if (!hasPersonalAccess(user)) return reply.code(403).send({ error: 'personal_read_required' });
    const entry = handoffStateMap.get(user.id);
    if (!entry || Date.now() - entry.updatedAt > HANDOFF_TTL_MS) {
      if (entry) handoffStateMap.delete(user.id);
      return { handoff: null };
    }
    const track = await prisma.track.findFirst({
      where: { id: entry.trackId, hiddenFromPublic: false },
      select: TRACK_PUBLIC_SELECT,
    });
    if (!track) return { handoff: null };
    return {
      handoff: {
        track: publicTrack(track),
        positionSec: entry.positionSec,
        deviceName: entry.deviceName,
        updatedAt: entry.updatedAt,
      },
    };
  });

  /** Background stream pre-warm for the next track in queue. */
  app.post('/api/v1/stream/:id/prefetch', {
    // One prefetch per upcoming track is the normal rate; warming downloads a
    // whole upstream file, so a signed-in caller looping over ids needs a cap.
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (req) => {
    // Warming downloads a whole upstream file. Anonymous callers could loop over
    // track ids and fill the disk, so the warm is reserved for signed-in listeners;
    // the first real play still warms the cache on demand.
    if (!(await userFromRequest(req))) return { ok: false, warmed: false, reason: 'anonymous' };
    const { id } = req.params as { id: string };
    const { quality = '' } = (req.query ?? {}) as { quality?: string };
    const track = await prisma.track.findFirst({
      where: { id, hiddenFromPublic: false },
      select: { id: true, streamUrl: true, mediaObjectId: true },
    });
    if (!track?.streamUrl) return { ok: false, warmed: false };
    // A track with a READY Hot replica is served directly from Hot/CDN: warming
    // it into the origin disk cache would pull audio bytes through this server
    // for no reason (and the origin cache is not part of that path anymore).
    if (track.mediaObjectId && (await hotUrlForObject(track.mediaObjectId))) {
      return { ok: true, warmed: false, skipped: 'hot' };
    }
    // A resolver row (Spotify / YouTube / Deezer / iTunes imports) has no file to
    // download: its audio only exists after the resolver runs. Hitting the
    // resolver here — on our own origin, for 64 KB — makes it persist the
    // resolved URL and warm the disk copy, so the tap that follows is instant
    // instead of racing Android's 8s read timeout.
    if (track.streamUrl.startsWith('/api/v1/discover/')) {
      const self = `http://127.0.0.1:${process.env.PORT ?? '4001'}${track.streamUrl}`;
      void fetch(self, { headers: { Range: 'bytes=0-65535' }, signal: AbortSignal.timeout(30_000) })
        .then((res) => res.body?.cancel())
        .catch(() => undefined);
      return { ok: true, warmed: true };
    }
    const target = track.streamUrl.startsWith('http://') || track.streamUrl.startsWith('https://')
      ? track.streamUrl
      : null;
    if (!target) return { ok: true, warmed: false };

    // Warm the DISK cache under the same key `/stream/:id` reads, not just the
    // upstream socket: a throwaway 32 KB fetch only warmed the edge, so the next
    // play still paid the full remote round-trip and could still fail.
    const key = streamCacheKey(track.id, quality || undefined, target);
    const primary = await warmDirectAudioCache(key, target, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, 'mp3');
    if (!primary) {
      // Best effort: leave the upstream warm even when the file is too large or
      // the host refuses a full download.
      void fetch(target, {
        headers: { Range: 'bytes=0-32767' },
        signal: AbortSignal.timeout(4000),
      }).catch(() => undefined);
    }
    return { ok: true, warmed: Boolean(primary) };
  });
}
