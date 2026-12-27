import { parseLrc } from '@kanzhe/core';
import { Prisma } from '@prisma/client';
import { fetchLyrics } from './metadata-enrichment';
import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { prisma } from './db';
import { hotUrlForObject } from './storage/serve';
import { SOURCES, runSource, sourceHealth, persist, sourceRunHttpStatus } from './sourcer';
import { slugify, probeStream, asBool, publicTrack } from './lib';
import { buildTrackSearchText, foldConsonants } from './lib/search-core';
import { scanStreamHealth, reprobeTrack } from './stream-patrol';
import { streamLocalFile } from './lib/media-file';
import { fetchDeezerChart, searchItunesPodcasts, type DiscoveredItem } from './discover';
import { backoffFor } from './downloads';
import { auditFromReq, paginationLimit, paginationOffset } from './audit';
import { adminStepUp, requirePermission, STEP_UP_REQUIRED } from './acl';
import { isAssignableRole, roleChangeError, type AssignableRole } from './user-admin';
import { createSession, revokeApiKeys } from './auth';
import { generateResetCode, hashResetCode, RESET_CODE_TTL_MS } from './password-reset';
import { buildDeletionPlan } from './account-delete';
import { normalizeIranPhone } from './sms';
import { IMPORT_ROOT, resolveMeasurableInput } from './lib/media-input';
import { measureLoudness, toMeasurement, FfmpegUnavailableError } from './lib/loudness-scan';
import {
  approvalRequiredNow, buildApprovalRequest, checkExecutionApproval, consumeExecutionApproval, proposeDestructiveApproval,
} from './approval-gate';

/** Rank used only to decide "is this a demotion" (and therefore a key revocation). */
const ROLE_RANK: Record<string, number> = { user: 0, moderator: 1, editor: 2, superadmin: 3 };

const QUARANTINE_DIR = path.resolve(process.cwd(), '.quarantine');
const QUARANTINE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Local imports are only ever read from one operator-configured root. The old
 * route accepted any server path (`dir: "/"`), which turned an ingest permission
 * into arbitrary filesystem read access; resolve + containment keeps it a
 * library import, not a file browser.
 */
/** A single audio file larger than this is almost certainly not a track. */
const MAX_IMPORT_FILE_BYTES = 500 * 1024 * 1024;
/** Covers live in the DB as data URLs; a huge embedded image would bloat a row. */
const MAX_COVER_BYTES = 512 * 1024;
const MAX_IMPORT_FILES = 500;
/** One import-dir request must finish within this wall-clock budget. */
const IMPORT_DIR_BUDGET_MS = 120_000;
/** Audio containers the media streamer can serve (mirrors lib/media-file.ts). */
const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)$/i;

/** Both search columns for one identity pair (searchText + consonant fold). */
function trackSearchData(title: string, artistName: string): { searchText: string; searchFold: string } {
  return {
    searchText: buildTrackSearchText(title, artistName),
    searchFold: foldConsonants(`${title} ${artistName}`),
  };
}

function resolveImportDir(raw: string): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const resolved = path.resolve(IMPORT_ROOT, raw);
  if (resolved !== IMPORT_ROOT && !resolved.startsWith(IMPORT_ROOT + path.sep)) return null;
  try {
    if (!fs.statSync(resolved).isDirectory()) return null;
  } catch {
    return null;
  }
  return resolved;
}

/** Resolve a quarantine file, refusing ids that could escape the directory. */
function quarantineFile(id: string): string | null {
  if (!QUARANTINE_ID.test(id)) return null;
  const file = path.resolve(QUARANTINE_DIR, `${id}.json`);
  return file.startsWith(QUARANTINE_DIR + path.sep) ? file : null;
}

/** The scalar Track shape written to a quarantine snapshot. */
export interface QuarantinedTrackData {
  id: string;
  slug: string;
  title: string;
  artistName: string;
  artistId?: string | null;
  albumTitle?: string | null;
  genre?: string | null;
  releaseYear?: number | null;
  coverUrl?: string | null;
  streamUrl: string;
  duration?: number | null;
  qualityBitrate?: number | null;
  source?: string | null;
  sourceId?: string | null;
  isrc?: string | null;
  sourceUrl?: string | null;
  hasMeasuredStream?: boolean;
  syncedLyrics?: string | null;
  gainDb?: number | null;
  peak?: number | null;
  waveform?: number[] | null;
  searchText?: string | null;
  searchFold?: string | null;
  hiddenFromPublic?: boolean;
  isFeatured?: boolean;
  createdAt?: string | number | Date | null;
  _quarantinedAt?: string;
}

/** Restore every scalar Track field, never quarantine metadata or nested relations. */
export function restoreQuarantinedTrackData(
  t: QuarantinedTrackData,
  artistId: string | null,
): Prisma.TrackUncheckedCreateInput {
  return {
    id: t.id,
    slug: t.slug,
    title: t.title,
    artistName: t.artistName,
    artistId,
    albumTitle: t.albumTitle ?? null,
    genre: t.genre ?? null,
    releaseYear: t.releaseYear ?? null,
    coverUrl: t.coverUrl ?? null,
    streamUrl: t.streamUrl,
    duration: t.duration ?? 0,
    qualityBitrate: t.qualityBitrate ?? 320,
    source: t.source ?? 'LOCAL',
    sourceId: t.sourceId ?? null,
    isrc: t.isrc ?? null,
    sourceUrl: t.sourceUrl ?? null,
    hasMeasuredStream: Boolean(t.hasMeasuredStream),
    syncedLyrics: t.syncedLyrics ?? null,
    gainDb: t.gainDb ?? null,
    peak: t.peak ?? null,
    waveform: (t.waveform ?? null) as Prisma.TrackUncheckedCreateInput['waveform'],
    searchText: t.searchText ?? buildTrackSearchText(t.title, t.artistName),
    ...(t.searchFold !== undefined || typeof t.hiddenFromPublic === 'boolean'
      ? { searchFold: t.searchFold ?? foldConsonants(`${t.title} ${t.artistName}`) }
      : {}),
    ...(typeof t.hiddenFromPublic === 'boolean' ? { hiddenFromPublic: t.hiddenFromPublic } : {}),
    isFeatured: Boolean(t.isFeatured),
    createdAt: t.createdAt ? new Date(t.createdAt) : undefined,
  };
}

export type RoleTransaction = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>;
const prismaRoleTransaction: RoleTransaction = (work) =>
  prisma.$transaction(work, { isolationLevel: 'Serializable', maxWait: 10_000, timeout: 10_000 });

/** Re-read, guard and conditionally update a role in the same serializable transaction. */
export async function changeUserRole(
  actorId: string,
  userId: string,
  role: AssignableRole,
  transact: RoleTransaction = prismaRoleTransaction,
) {
  return transact(async (tx) => {
    const target = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, displayName: true, role: true },
    });
    if (!target) return { status: 'not-found' } as const;
    const superadminCount = target.role === 'superadmin' && role !== 'superadmin'
      ? await tx.user.count({ where: { role: 'superadmin' } })
      : 0;
    const refusal = roleChangeError({ actorId, target, role, superadminCount });
    if (refusal) return { status: 'refusal', error: refusal } as const;
    if (target.role === role) return { status: 'unchanged', user: target } as const;
    const user = await tx.user.update({
      // The role predicate stops a stale update even without relying solely on
      // the database's serializable conflict detection.
      where: { id: userId, role: target.role },
      data: { role },
      select: { id: true, email: true, displayName: true, role: true },
    });
    return { status: 'updated', user, previousRole: target.role } as const;
  });
}

/**
 * Response schemas make Fastify serialise only the declared fields, which is
 * both faster and a contract: a handler that starts returning a different shape
 * fails loudly instead of quietly changing the API. Each one below was captured
 * from a live response and diffed after the change — see the note in
 * docs/CONTRIBUTING.md for the recipe.
 */
const SOURCE_CONFIG_RESPONSE = {
  type: 'object',
  required: ['configs'],
  properties: {
    configs: {
      type: 'array',
      items: {
        type: 'object',
        required: ['key', 'enabled', 'updatedAt'],
        properties: {
          key: { type: 'string' },
          enabled: { type: 'boolean' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
} as const;

const STREAM_RESOLUTIONS_RESPONSE = {
  type: 'object',
  required: ['resolutions', 'deadCount'],
  properties: {
    resolutions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['query', 'streamUrl', 'source', 'failures', 'expiresAt', 'createdAt', 'updatedAt'],
        properties: {
          query: { type: 'string' },
          streamUrl: { type: 'string' },
          source: { type: 'string' },
          failures: { type: 'integer' },
          expiresAt: { type: 'string', format: 'date-time' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
    },
    deadCount: { type: 'integer' },
  },
} as const;

/** Every admin route answers this shape when the guard rejects the caller. */
const ERROR_RESPONSE = {
  type: 'object',
  required: ['error'],
  properties: { error: { type: 'string' } },
} as const;

/**
 * Quarantined tracks are read back from JSON files, so `quarantinedAt` is only
 * optional: a hand-written file without it must not make serialisation throw.
 */
const QUARANTINE_RESPONSE = {
  type: 'object',
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'title', 'artistName'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          artistName: { type: 'string' },
          quarantinedAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
} as const;

/** The paginated user list. Every field here is a non-nullable column. */
const USERS_RESPONSE = {
  type: 'object',
  required: ['users', 'total', 'limit', 'offset'],
  properties: {
    users: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'email', 'displayName', 'role', 'createdAt', 'followers', 'following', 'username', 'phone', 'showActivity', 'phoneVerified', 'googleLinked', 'githubLinked', 'totpEnabled', 'banned', 'muted'],
        properties: {
          id: { type: 'string' },
          email: { type: 'string' },
          displayName: { type: 'string' },
          role: { type: 'string' },
          createdAt: { type: 'string', format: 'date-time' },
          followers: { type: 'integer' },
          following: { type: 'integer' },
          username: { type: ['string', 'null'] },
          phone: { type: ['string', 'null'] },
          showActivity: { type: 'boolean' },
          phoneVerified: { type: 'boolean' },
          googleLinked: { type: 'boolean' },
          githubLinked: { type: 'boolean' },
          totpEnabled: { type: 'boolean' },
          banned: { type: 'boolean' },
          banExpiresAt: { type: ['string', 'null'] },
          banReason: { type: ['string', 'null'] },
          muted: { type: 'boolean' },
          mutedUntil: { type: ['string', 'null'] },
        },
      },
    },
    total: { type: 'integer' },
    limit: { type: 'integer' },
    offset: { type: 'integer' },
  },
} as const;


const STREAM_HEALTH_RESPONSE = {
  type: 'object',
  required: ['total', 'measured', 'unmeasured', 'healthPercent', 'sources', 'recentUnmeasured'],
  properties: {
    total: { type: 'integer' },
    measured: { type: 'integer' },
    unmeasured: { type: 'integer' },
    healthPercent: { type: 'integer' },
    sources: {
      type: 'array',
      items: {
        type: 'object',
        required: ['source', 'count'],
        properties: { source: { type: 'string' }, count: { type: 'integer' } },
      },
    },
    recentUnmeasured: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'title', 'artistName', 'streamUrl', 'source', 'createdAt'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          artistName: { type: 'string' },
          streamUrl: { type: 'string' },
          source: { type: 'string' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
} as const;

export async function registerAdminRoutes(app: FastifyInstance) {
  /** SourcesHealth — live ledgers, not simulated rows. */
  app.get('/api/v1/admin/sources', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const health = await sourceHealth();
    const configs = await prisma.sourceConfig.findMany();
    const defs = SOURCES.map((s) => {
      const h = health.find((x) => x.source === s.key);
      return {
        key: s.key,
        label: s.label,
        strategy: s.strategy,
        enabled: configs.find((c) => c.key === s.key)?.enabled ?? true,
        lastRunAt: h?._max.createdAt ?? null,
        totalItems: h?._sum.itemsCount ?? 0,
        runs: h?._count ?? 0,
      };
    });
    const recentJobs = await prisma.ingestJob.findMany({ orderBy: { createdAt: 'desc' }, take: 20 });
    return { sources: defs, recentJobs };
  });

  app.post('/api/v1/admin/sources/:key/run', {
    schema: {
      querystring: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } },
      },
    },
  }, async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { key } = req.params as { key: string };
    const requested = Number((req.query as { limit?: number } | undefined)?.limit ?? 30);
    const limit = Number.isInteger(requested) ? Math.min(50, Math.max(1, requested)) : 30;
    try {
      const res = await runSource(key, limit);
      if (res.blocked) return reply.code(sourceRunHttpStatus(res)).send(res);
      await auditFromReq(req, 'source.run', { type: 'source', id: key }, undefined, { saved: res.saved, seen: res.seen });
      return { ok: true, ...res };
    } catch (err) {
      console.warn('[admin] source run failed:', err);
      return reply.code(500).send({ error: 'internal error' });
    }
  });

  app.get('/api/v1/admin/users', {
    schema: { response: { 200: USERS_RESPONSE, 403: ERROR_RESPONSE } },
  }, async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'read');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    // The list ignored limit/offset and returned the whole user table on every
    // panel load; the panel now pages it.
    const query = (req.query ?? {}) as { limit?: string; offset?: string; q?: string; role?: string; status?: string };
    const take = paginationLimit(query.limit, 50, 200);
    const skip = paginationOffset(query.offset);
    // Server-side search/filter: the panel used to filter only the 50 rows it
    // had already loaded, so an account past page one could not be found at all.
    const now = new Date();
    const search = typeof query.q === 'string' ? query.q.trim().slice(0, 120) : '';
    const roleFilter = typeof query.role === 'string' && ['user', 'moderator', 'editor', 'superadmin'].includes(query.role)
      ? query.role : null;
    const and: Prisma.UserWhereInput[] = [];
    if (search) {
      and.push({
        OR: [
          { displayName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { username: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search } },
        ],
      });
    }
    if (roleFilter) and.push({ role: roleFilter });
    if (query.status === 'banned') {
      and.push({ bannedAt: { not: null } }, { OR: [{ banExpiresAt: null }, { banExpiresAt: { gt: now } }] });
    } else if (query.status === 'muted') {
      and.push({ mutedUntil: { gt: now } });
    }
    const where: Prisma.UserWhereInput = and.length ? { AND: and } : {};
    const users = await prisma.user.findMany({
      where,
      select: {
        id: true, email: true, displayName: true, role: true, createdAt: true,
        username: true, phone: true, phoneVerifiedAt: true, googleId: true,
        githubId: true, totpEnabled: true, showActivity: true,
        bannedAt: true, banExpiresAt: true, banReason: true, mutedUntil: true,
      },
      orderBy: { createdAt: 'desc' },
      take,
      skip,
    });
    const ids = users.map((u) => u.id);
    const [followersByUser, followingByUser, total] = await Promise.all([
      prisma.userFollow.groupBy({ by: ['followingId'], _count: true, where: { followingId: { in: ids } } }),
      prisma.userFollow.groupBy({ by: ['followerId'], _count: true, where: { followerId: { in: ids } } }),
      prisma.user.count({ where }),
    ]);
    const followersMap = new Map(followersByUser.map((r) => [r.followingId, r._count]));
    const followingMap = new Map(followingByUser.map((r) => [r.followerId, r._count]));
    const withSocial = users.map((u) => ({
      id: u.id,
      email: u.email,
      displayName: u.displayName,
      role: u.role,
      createdAt: u.createdAt,
      username: u.username,
      phone: u.phone,
      showActivity: u.showActivity,
      phoneVerified: Boolean(u.phone && u.phoneVerifiedAt),
      googleLinked: Boolean(u.googleId),
      githubLinked: Boolean(u.githubId),
      totpEnabled: u.totpEnabled,
      followers: followersMap.get(u.id) ?? 0,
      following: followingMap.get(u.id) ?? 0,
      banned: Boolean(u.bannedAt && (!u.banExpiresAt || u.banExpiresAt > now)),
      banExpiresAt: u.banExpiresAt ? u.banExpiresAt.toISOString() : null,
      banReason: u.banReason,
      muted: Boolean(u.mutedUntil && u.mutedUntil > now),
      mutedUntil: u.mutedUntil ? u.mutedUntil.toISOString() : null,
    }));
    return { users: withSocial, total, limit: take, offset: skip };
  });

  /** One account with the counts the edit screen shows. */
  app.get('/api/v1/admin/users/:id', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'read');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const u = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true, email: true, displayName: true, username: true, phone: true,
        phoneVerifiedAt: true, emailVerifiedAt: true, role: true, showActivity: true,
        totpEnabled: true, createdAt: true, googleId: true, githubId: true, telegramId: true,
        bannedAt: true, banExpiresAt: true, banReason: true, mutedUntil: true, muteReason: true,
        _count: {
          select: {
            followers: true, following: true, playlists: true, sessions: true,
            apiKeys: true, telegramLinks: true, trackComments: true, scrobbles: true,
          },
        },
      },
    });
    if (!u) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    return {
      user: {
        id: u.id,
        email: u.email,
        displayName: u.displayName,
        username: u.username,
        phone: u.phone,
        phoneVerified: Boolean(u.phone && u.phoneVerifiedAt),
        phoneVerifiedAt: u.phoneVerifiedAt,
        emailVerified: Boolean(u.emailVerifiedAt),
        emailVerifiedAt: u.emailVerifiedAt,
        role: u.role,
        showActivity: u.showActivity,
        totpEnabled: u.totpEnabled,
        createdAt: u.createdAt,
        banned: Boolean(u.bannedAt && (!u.banExpiresAt || u.banExpiresAt > new Date())),
        bannedAt: u.bannedAt,
        banExpiresAt: u.banExpiresAt,
        banReason: u.banReason,
        muted: Boolean(u.mutedUntil && u.mutedUntil > new Date()),
        mutedUntil: u.mutedUntil,
        muteReason: u.muteReason,
        googleLinked: Boolean(u.googleId),
        githubLinked: Boolean(u.githubId),
        telegramLinked: Boolean(u.telegramId),
        counts: {
          followers: u._count.followers,
          following: u._count.following,
          playlists: u._count.playlists,
          sessions: u._count.sessions,
          apiKeys: u._count.apiKeys,
          telegramLinks: u._count.telegramLinks,
          comments: u._count.trackComments,
          scrobbles: u._count.scrobbles,
        },
      },
    };
  });

  /**
   * Account edit: identity fields (display name, username, email, phone and the
   * two verification flags), visibility, and the role. Role rules stay in
   * changeUserRole; field rules mirror the self-service `/me/profile` rules so
   * an admin cannot store values the listener could not have saved themselves.
   */
  app.patch('/api/v1/admin/users/:id', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    // Changing a role grants or removes admin permissions: require a fresh factor.
    if (body.role !== undefined && !(await adminStepUp(admin, body))) {
      return reply.code(403).send({ ...STEP_UP_REQUIRED });
    }
    const target = await prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true },
    });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });

    let roleResult: { role: AssignableRole; revokedKeys: number; previousRole: string } | null = null;
    if (body.role !== undefined) {
      if (!isAssignableRole(body.role)) return reply.code(400).send({ error: 'نقش معتبر نیست.' });
      const nextRole: AssignableRole = body.role;
      const result = await changeUserRole(admin.id, id, nextRole).catch((err: unknown) => {
        if ((err as { code?: string })?.code === 'P2034') return { status: 'conflict' } as const;
        throw err;
      });
      if (result.status === 'not-found') return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
      if (result.status === 'refusal') return reply.code(400).send({ error: result.error });
      if (result.status === 'conflict') return reply.code(409).send({ error: 'نقش هم‌زمان تغییر کرد؛ دوباره تلاش کن.' });
      if (result.status === 'updated') {
        // A key authenticates as `bot` with its OWN scopes, never the owner's role, so
        // demoting someone left their `backup:read` key working forever (docs/ADMIN.md
        // calls backups superadmin-only). Only a demotion needs this — promotions and
        // lateral moves keep the keys their owner already trusted.
        const revokedKeys = ROLE_RANK[nextRole] < ROLE_RANK[result.previousRole] ? await revokeApiKeys(id) : 0;
        roleResult = { role: nextRole, revokedKeys, previousRole: result.previousRole };
      }
    }

    const data: Prisma.UserUncheckedUpdateInput = {};
    const fields: string[] = [];
    if (body.displayName !== undefined) {
      if (typeof body.displayName !== 'string') return reply.code(400).send({ error: 'نام نمایشی معتبر نیست.' });
      const name = body.displayName.trim().replace(/\s+/g, ' ');
      if (name.length < 1 || name.length > 80) {
        return reply.code(400).send({ error: 'نام نمایشی باید بین ۱ تا ۸۰ نویسه باشد.' });
      }
      data.displayName = name;
      fields.push('displayName');
    }
    if (body.username !== undefined) {
      if (body.username === null || body.username === '') {
        data.username = null;
        fields.push('username');
      } else if (typeof body.username !== 'string') {
        return reply.code(400).send({ error: 'نام کاربری معتبر نیست.' });
      } else {
        const username = body.username.trim().toLowerCase();
        if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
          return reply.code(400).send({ error: 'نام کاربری باید ۳ تا ۳۲ نویسهٔ لاتین (حروف کوچک، عدد، نقطه، خط تیره یا زیرخط) باشد.' });
        }
        data.username = username;
        fields.push('username');
      }
    }
    if (body.email !== undefined) {
      if (typeof body.email !== 'string') return reply.code(400).send({ error: 'ایمیل معتبر نیست.' });
      const email = body.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
        return reply.code(400).send({ error: 'ایمیل معتبر نیست.' });
      }
      data.email = email;
      fields.push('email');
    }
    if (body.phone !== undefined) {
      if (body.phone === null || body.phone === '') {
        data.phone = null;
        data.phoneVerifiedAt = null;
        fields.push('phone');
      } else {
        const phone = normalizeIranPhone(body.phone);
        if (!phone) return reply.code(400).send({ error: 'شماره موبایل معتبر نیست.' });
        data.phone = phone;
        // A changed number is unverified until proven again.
        data.phoneVerifiedAt = null;
        fields.push('phone');
      }
    }
    if (body.phoneVerified !== undefined) {
      if (typeof body.phoneVerified !== 'boolean') return reply.code(400).send({ error: 'وضعیت تأیید شماره معتبر نیست.' });
      const current = await prisma.user.findUnique({ where: { id }, select: { phone: true } });
      if (body.phoneVerified && !data.phone && !current?.phone) {
        return reply.code(400).send({ error: 'برای تأیید شماره، اول شماره موبایل را وارد کنید.' });
      }
      data.phoneVerifiedAt = body.phoneVerified ? new Date() : null;
      fields.push('phoneVerified');
    }
    if (body.emailVerified !== undefined) {
      if (typeof body.emailVerified !== 'boolean') return reply.code(400).send({ error: 'وضعیت تأیید ایمیل معتبر نیست.' });
      data.emailVerifiedAt = body.emailVerified ? new Date() : null;
      fields.push('emailVerified');
    }
    if (body.showActivity !== undefined) {
      if (typeof body.showActivity !== 'boolean') return reply.code(400).send({ error: 'مقدار نمایش فعالیت معتبر نیست.' });
      data.showActivity = body.showActivity;
      fields.push('showActivity');
    }
    if (fields.length === 0 && !roleResult && body.role === undefined) {
      return reply.code(400).send({ error: 'هیچ تغییری ارسال نشده است.' });
    }

    let updated: {
      id: string; email: string; displayName: string; username: string | null; phone: string | null;
      phoneVerifiedAt: Date | null; emailVerifiedAt: Date | null; role: string; showActivity: boolean;
    } | null = null;
    if (fields.length > 0) {
      const before = await prisma.user.findUnique({
        where: { id },
        select: {
          id: true, email: true, displayName: true, username: true, phone: true,
          phoneVerifiedAt: true, emailVerifiedAt: true, showActivity: true,
        },
      });
      try {
        updated = await prisma.user.update({
          where: { id },
          data,
          select: {
            id: true, email: true, displayName: true, username: true, phone: true,
            phoneVerifiedAt: true, emailVerifiedAt: true, role: true, showActivity: true,
          },
        });
      } catch (err) {
        if ((err as { code?: string })?.code === 'P2002') {
          const targetField = String((err as { meta?: { target?: unknown } })?.meta?.target ?? '');
          if (targetField.includes('username')) return reply.code(409).send({ error: 'این نام کاربری قبلاً ثبت شده است.' });
          if (targetField.includes('phone')) return reply.code(409).send({ error: 'این شماره موبایل قبلاً ثبت شده است.' });
          return reply.code(409).send({ error: 'این ایمیل قبلاً ثبت شده است.' });
        }
        throw err;
      }
      await auditFromReq(
        req,
        'user.update',
        { type: 'user', id },
        before ? {
          email: before.email, displayName: before.displayName, username: before.username, phone: before.phone,
          phoneVerified: Boolean(before.phoneVerifiedAt), emailVerified: Boolean(before.emailVerifiedAt),
          showActivity: before.showActivity,
        } : undefined,
        {
          email: updated.email, displayName: updated.displayName, username: updated.username, phone: updated.phone,
          phoneVerified: Boolean(updated.phoneVerifiedAt), emailVerified: Boolean(updated.emailVerifiedAt),
          showActivity: updated.showActivity, fields,
        },
      );
    }
    if (roleResult) {
      await auditFromReq(req, 'user.role', { type: 'user', id }, { role: roleResult.previousRole }, { role: roleResult.role, revokedKeys: roleResult.revokedKeys });
    }
    if (!updated) {
      updated = await prisma.user.findUnique({
        where: { id },
        select: {
          id: true, email: true, displayName: true, username: true, phone: true,
          phoneVerifiedAt: true, emailVerifiedAt: true, role: true, showActivity: true,
        },
      });
    }
    return {
      user: updated,
      ...(roleResult ? { revokedKeys: roleResult.revokedKeys } : { unchanged: true }),
    };
  });

  /**
   * Hard-delete one account from the admin panel. Same erasure plan as the
   * self-service delete (cascade + explicit Telegram tokens / play history),
   * plus: never yourself, never the last superadmin, and the two-person
   * approval gate when `requireApprovalForDestructive` is on.
   */
  app.delete('/api/v1/admin/users/:id', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    if (id === admin.id) {
      return reply.code(400).send({ error: 'حساب خودت را نمی‌توانی از پنل حذف کنی.' });
    }
    if (!(await adminStepUp(admin, req.body))) {
      return reply.code(403).send({ ...STEP_UP_REQUIRED });
    }
    const target = await prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, displayName: true, role: true },
    });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    if (target.role === 'superadmin') {
      const superadmins = await prisma.user.count({ where: { role: 'superadmin' } });
      if (superadmins <= 1) return reply.code(400).send({ error: 'آخرین سوپرادمین را نمی‌توان حذف کرد.' });
    }

    let approvedApprovalId: string | undefined;
    if (await approvalRequiredNow()) {
      const body = (req.body ?? {}) as { approvalId?: unknown };
      const plan = { action: 'user.delete', id: target.id, email: target.email };
      const expected = buildApprovalRequest('user.delete', plan);
      if (!body.approvalId) {
        const approval = await proposeDestructiveApproval('user.delete', plan, admin.id);
        await auditFromReq(req, 'user.delete.proposal', { type: 'user', id }, undefined, { approvalId: approval.id });
        return reply.code(202).send({ requiresApproval: true, approvalId: approval.id, status: approval.status, kind: 'user.delete', id });
      }
      const gate = await checkExecutionApproval(body.approvalId, admin.id, { kind: 'user.delete', hash: expected.hash });
      if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
      approvedApprovalId = gate.approvalId;
    }

    const plan = buildDeletionPlan(id);
    let consumedApprovalId: string | undefined;
    let removed: { telegramLinkTokens: number; playEvents: number } | null = null;
    try {
      if (approvedApprovalId) {
        if (!(await consumeExecutionApproval(approvedApprovalId))) {
          return reply.code(409).send({ error: 'تأییدیه قبلاً استفاده شده است.' });
        }
        consumedApprovalId = approvedApprovalId;
      }
      removed = await prisma.$transaction(async (tx) => {
        // Serialise with every other account deletion so two concurrent calls
        // cannot each see two superadmins and delete both.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('kanzhe:last-superadmin'))`;
        const row = await tx.user.findUnique({ where: { id }, select: { role: true } });
        if (!row) return null;
        if (row.role === 'superadmin') {
          const superadmins = await tx.user.count({ where: { role: 'superadmin' } });
          if (superadmins <= 1) return null;
        }
        const linkTokens = await tx.telegramLinkToken.deleteMany({ where: { userId: plan.userId } });
        const plays = await tx.playEvent.deleteMany({ where: { userId: plan.userId } });
        await tx.user.delete({ where: plan.deleteUser.where });
        return { telegramLinkTokens: linkTokens.count, playEvents: plays.count };
      });
    } catch (err) {
      if (consumedApprovalId) {
        await prisma.approval
          .updateMany({ where: { id: consumedApprovalId, status: 'CONSUMED' }, data: { status: 'APPROVED' } })
          .catch(() => undefined);
      }
      throw err;
    }
    if (!removed) {
      if (consumedApprovalId) {
        await prisma.approval
          .updateMany({ where: { id: consumedApprovalId, status: 'CONSUMED' }, data: { status: 'APPROVED' } })
          .catch(() => undefined);
      }
      return reply.code(409).send({ error: 'آخرین سوپرادمین را نمی‌توان حذف کرد (یا حساب هم‌زمان حذف شد).' });
    }
    await auditFromReq(req, 'user.delete', { type: 'user', id }, target, { ...removed, approvalId: approvedApprovalId });
    return { ok: true, removed };
  });

  /** Force-logout — revoke every session AND api key for a user (support / stolen device). */
  app.post('/api/v1/admin/users/:id/force-logout', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    if (id === admin.id) return reply.code(400).send({ error: 'برای خروج خودت از دکمهٔ خروج استفاده کن.' });
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true, displayName: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    // Sessions alone were not enough: a stolen device also holds a `kanzhe_…` key
    // that keeps working after the logout.
    const revoked = await prisma.session.deleteMany({ where: { userId: id } });
    const revokedKeys = await revokeApiKeys(id);
    await auditFromReq(req, 'user.force-logout', { type: 'user', id }, undefined, { revoked: revoked.count, revokedKeys });
    return { ok: true, revoked: revoked.count, revokedKeys };
  });

  /** Ban an account (temporary or open-ended). Step-up + audit; sessions are revoked. */
  app.post('/api/v1/admin/users/:id/ban', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    if (id === admin.id) return reply.code(400).send({ error: 'حساب خودت را نمی‌توانی مسدود کنی.' });
    const body = (req.body ?? {}) as { reason?: unknown; days?: unknown; until?: unknown };
    if (!(await adminStepUp(admin, body))) return reply.code(403).send({ ...STEP_UP_REQUIRED });
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    if (target.role === 'superadmin') return reply.code(400).send({ error: 'حساب سوپرادمین را نمی‌توان مسدود کرد.' });
    let banExpiresAt: Date | null = null;
    if (body.until !== undefined && body.until !== null && body.until !== '') {
      const parsed = typeof body.until === 'string' || typeof body.until === 'number' ? new Date(body.until) : null;
      if (!parsed || Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        return reply.code(400).send({ error: 'زمان پایان مسدودسازی باید در آینده باشد.' });
      }
      banExpiresAt = parsed;
    } else if (body.days !== undefined && body.days !== null && body.days !== '') {
      const days = Number(body.days);
      if (!Number.isFinite(days) || days < 1 || days > 3650) {
        return reply.code(400).send({ error: 'مدت مسدودسازی باید بین ۱ تا ۳۶۵۰ روز باشد.' });
      }
      banExpiresAt = new Date(Date.now() + days * 86_400_000);
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
    await prisma.$transaction([
      prisma.user.update({
        where: { id },
        data: { bannedAt: new Date(), banExpiresAt, banReason: reason || null },
      }),
      prisma.session.deleteMany({ where: { userId: id } }),
    ]);
    const revokedKeys = await revokeApiKeys(id);
    await auditFromReq(req, 'user.ban', { type: 'user', id }, undefined, {
      reason: reason || null, banExpiresAt: banExpiresAt?.toISOString() ?? null, revokedKeys,
    });
    return { ok: true, banned: true, banExpiresAt: banExpiresAt?.toISOString() ?? null, reason: reason || null };
  });

  /** Lift a ban (step-up required). */
  app.post('/api/v1/admin/users/:id/unban', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    if (!(await adminStepUp(admin, req.body))) return reply.code(403).send({ ...STEP_UP_REQUIRED });
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true, bannedAt: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    await prisma.user.update({ where: { id }, data: { bannedAt: null, banExpiresAt: null, banReason: null } });
    await auditFromReq(req, 'user.unban', { type: 'user', id }, { bannedAt: target.bannedAt }, undefined);
    return { ok: true, banned: false };
  });

  /** Mute an account for a number of hours: comments are refused, login still works. */
  app.post('/api/v1/admin/users/:id/mute', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { hours?: unknown; reason?: unknown };
    const hours = body.hours === undefined || body.hours === null || body.hours === '' ? 24 : Number(body.hours);
    if (!Number.isFinite(hours) || hours < 1 || hours > 8760) {
      return reply.code(400).send({ error: 'مدت سکوت باید بین ۱ تا ۸۷۶۰ ساعت باشد.' });
    }
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true, mutedUntil: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    const mutedUntil = new Date(Date.now() + hours * 3_600_000);
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
    await prisma.user.update({ where: { id }, data: { mutedUntil, muteReason: reason || null } });
    await auditFromReq(req, 'user.mute', { type: 'user', id }, { mutedUntil: target.mutedUntil }, {
      mutedUntil: mutedUntil.toISOString(), reason: reason || null,
    });
    return { ok: true, mutedUntil: mutedUntil.toISOString(), reason: reason || null };
  });

  app.post('/api/v1/admin/users/:id/unmute', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    await prisma.user.update({ where: { id }, data: { mutedUntil: null, muteReason: null } });
    await auditFromReq(req, 'user.unmute', { type: 'user', id });
    return { ok: true };
  });

  /** Active sessions for one account (support / stolen-device investigation). */
  app.get('/api/v1/admin/users/:id/sessions', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'read');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const sessions = await prisma.session.findMany({
      where: { userId: id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, createdAt: true, expiresAt: true, userAgent: true, ip: true, impersonatedBy: true },
    });
    const now = Date.now();
    return {
      sessions: sessions.map((s) => ({
        id: s.id,
        createdAt: s.createdAt.toISOString(),
        expiresAt: s.expiresAt.toISOString(),
        userAgent: s.userAgent,
        ip: s.ip,
        impersonatedBy: s.impersonatedBy,
        active: s.expiresAt.getTime() > now,
      })),
    };
  });

  /** Revoke one session of an account. */
  app.delete('/api/v1/admin/users/:id/sessions/:sid', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id, sid } = req.params as { id: string; sid: string };
    const removed = await prisma.session.deleteMany({ where: { id: sid, userId: id } });
    if (removed.count === 0) return reply.code(404).send({ error: 'نشست پیدا نشد.' });
    await auditFromReq(req, 'user.session.revoke', { type: 'user', id }, undefined, { sessionId: sid });
    return { ok: true, revoked: removed.count };
  });

  /**
   * Issue a one-time password-reset code for an account. Sessions and API keys
   * are revoked, and the code is returned once to the step-up-verified admin.
   */
  app.post('/api/v1/admin/users/:id/reset-password', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    if (!(await adminStepUp(admin, req.body))) return reply.code(403).send({ ...STEP_UP_REQUIRED });
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    if (target.role === 'superadmin' && id !== admin.id) {
      return reply.code(400).send({ error: 'برای حساب سوپرادمین دیگر، از بازیابی رمز استفاده کن.' });
    }
    const code = generateResetCode();
    const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MS);
    await prisma.$transaction([
      prisma.passwordResetToken.deleteMany({ where: { userId: id } }),
      prisma.passwordResetToken.create({ data: { userId: id, tokenHash: hashResetCode(code), expiresAt } }),
      prisma.session.deleteMany({ where: { userId: id } }),
    ]);
    const revokedKeys = await revokeApiKeys(id);
    await auditFromReq(req, 'user.password.reset', { type: 'user', id }, undefined, {
      expiresAt: expiresAt.toISOString(), revokedKeys,
    });
    return { ok: true, code, expiresAt: expiresAt.toISOString() };
  });

  /** Clear an account's TOTP enrolment (lost device). Step-up required. */
  app.post('/api/v1/admin/users/:id/reset-2fa', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    if (!(await adminStepUp(admin, req.body))) return reply.code(403).send({ ...STEP_UP_REQUIRED });
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, totpEnabled: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    if (target.role === 'superadmin' && admin.role !== 'superadmin') {
      return reply.code(403).send({ error: 'بازنشانی ۲FA سوپرادمین فقط با سوپرادمین است.' });
    }
    await prisma.user.update({
      where: { id },
      data: { totpSecret: null, totpPendingSecret: null, totpPendingExpiresAt: null, totpEnabled: false, totpLastStep: null },
    });
    await auditFromReq(req, 'user.2fa.reset', { type: 'user', id }, { totpEnabled: target.totpEnabled }, { totpEnabled: false });
    return { ok: true, totpEnabled: false };
  });

  /**
   * Support impersonation: a superadmin opens a short-lived session as the
   * target account. Forbidden against superadmins; marked on the session and
   * recorded in the audit log.
   */
  app.post('/api/v1/admin/users/:id/impersonate', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    if (admin.role !== 'superadmin') return reply.code(403).send({ error: 'ایمپرسونیت فقط برای سوپرادمین است.' });
    const { id } = req.params as { id: string };
    if (id === admin.id) return reply.code(400).send({ error: 'روی حساب خودت ایمپرسونیت لازم نیست.' });
    if (!(await adminStepUp(admin, req.body))) return reply.code(403).send({ ...STEP_UP_REQUIRED });
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, displayName: true, email: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    if (target.role === 'superadmin') return reply.code(400).send({ error: 'ایمپرسونیت روی سوپرادمین مجاز نیست.' });
    const ua = req.headers['user-agent'];
    // Short-lived (1 hour) and tagged so operators remember it is not their own login.
    const session = await createSession(id, {
      impersonatedBy: admin.id,
      userAgent: typeof ua === 'string' ? ua : null,
      ip: req.ip,
      ttlMs: 60 * 60 * 1000,
    });
    await auditFromReq(req, 'user.impersonate', { type: 'user', id }, undefined, {
      expiresAt: session.expiresAt.toISOString(),
    });
    return {
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt.toISOString(),
      user: { id: target.id, displayName: target.displayName, email: target.email, role: target.role },
    };
  });

  /** Local folder import — reads real ID3 tags via music-metadata, streams via /media. */
  app.post('/api/v1/admin/import-dir', async (req, reply) => {
    const admin = await requirePermission(req, 'ingest', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { dir } = (req.body ?? {}) as { dir?: string };
    const root = resolveImportDir(dir ?? '');
    if (!root) {
      return reply.code(400).send({
        error: `پوشه معتبر نیست — فقط داخل ${path.relative(process.cwd(), IMPORT_ROOT) || IMPORT_ROOT} مجاز است.`,
      });
    }

    let entries: string[];
    try {
      entries = await fs.promises.readdir(root);
    } catch {
      return reply.code(400).send({ error: 'پوشه خوانده نشد.' });
    }
    const files = entries
      .filter((f) => AUDIO_EXT.test(f))
      .slice(0, MAX_IMPORT_FILES);
    let saved = 0;
    let failed = 0;
    let processed = 0;
    const startedAt = Date.now();
    for (const file of files) {
      if (Date.now() - startedAt > IMPORT_DIR_BUDGET_MS) break;
      processed += 1;
      // Guard EACH file: one duplicate-key (P2002) conflict must not abort the
      // whole directory. Log the loss and carry on with the remaining files.
      try {
        const full = path.join(root, path.basename(file));
        let tags: {
          title?: string;
          artist?: string;
          album?: string;
          genre?: string;
          year?: number;
          trackNumber?: number;
          discNumber?: number;
          duration?: number;
          picture?: { data: Buffer; format: string };
          lyrics?: string;
        } = {};
        try {
          const stat = await fs.promises.stat(full);
          if (!stat.isFile() || stat.size > MAX_IMPORT_FILE_BYTES) continue;
          const mm = await import('music-metadata');
          const parsed = await mm.parseFile(full, { duration: true });
          const picture = parsed.common.picture?.[0];
          const rawLyrics = parsed.common.lyrics && parsed.common.lyrics.length > 0
            ? typeof parsed.common.lyrics[0] === 'string'
              ? parsed.common.lyrics[0]
              : (parsed.common.lyrics[0] as { text?: string }).text
            : undefined;
          tags = {
            title: parsed.common.title,
            artist: parsed.common.artist,
            album: parsed.common.album,
            genre: parsed.common.genre?.[0]?.trim() || undefined,
            year: typeof parsed.common.year === 'number' && parsed.common.year > 1900 ? parsed.common.year : undefined,
            trackNumber: typeof parsed.common.track?.no === 'number' && parsed.common.track.no > 0 ? parsed.common.track.no : undefined,
            discNumber: typeof parsed.common.disk?.no === 'number' && parsed.common.disk.no > 0 ? parsed.common.disk.no : undefined,
            duration: parsed.format.duration ? Math.round(parsed.format.duration) : undefined,
            picture: picture && picture.data.length <= MAX_COVER_BYTES ? { data: picture.data as Buffer, format: picture.format } : undefined,
            lyrics: rawLyrics?.trim() || undefined,
          };
        } catch { /* tagless file — fall back to filename */ }
        const base = file.replace(AUDIO_EXT, '');
        const dash = base.indexOf(' - ');
        const artist = tags.artist?.trim() || (dash > 0 ? base.slice(0, dash).replace(/[-_]+/g, ' ').trim() : 'Unknown Artist');
        const title = tags.title?.trim() || (dash > 0 ? base.slice(dash + 3).replace(/[-_]+/g, ' ').trim() : base.replace(/[-_]+/g, ' ').trim());
        if (title.length < 2) continue;

        let a = await prisma.artist.findFirst({ where: { name: { equals: artist, mode: 'insensitive' } } });
        if (!a) {
          try { a = await prisma.artist.create({ data: { name: artist, slug: slugify(artist, 'artist') } }); }
          catch { a = await prisma.artist.findFirst({ where: { name: { equals: artist, mode: 'insensitive' } } }); }
        }
        if (!a) continue;
        // Identity is the unique (title, artistName) pair — the same key the
        // sourcer uses. Upserting by slug let two spellings create two rows.
        const baseSlug = slugify(`${artist}-${title}`, 'local');
        const cover = tags.picture ? `data:${tags.picture.format};base64,${tags.picture.data.toString('base64')}` : undefined;
        const search = trackSearchData(title, artist);
        // The media route resolves a track BY SLUG, so `streamUrl` must name the
        // slug the row really has. Both are built from one value here: a row whose
        // streamUrl pointed at another row's slug served the wrong file (or 404).
        const shape = (rowSlug: string) => {
          const streamUrl = `/api/v1/media/${rowSlug}`;
          return {
            update: {
              streamUrl,
              sourceUrl: full,
              duration: tags.duration ?? 0,
              hasMeasuredStream: true,
              ...search,
              ...(tags.lyrics && parseLrc(tags.lyrics).length > 0 ? { syncedLyrics: tags.lyrics } : {}),
              ...(tags.genre ? { genre: tags.genre } : {}),
              ...(tags.year ? { releaseYear: tags.year } : {}),
              ...(tags.trackNumber ? { trackNumber: tags.trackNumber } : {}),
              ...(tags.discNumber ? { discNumber: tags.discNumber } : {}),
            },
            create: {
              slug: rowSlug,
              title,
              artistName: artist,
              artistId: a.id,
              albumTitle: tags.album ?? null,
              genre: tags.genre ?? null,
              releaseYear: tags.year ?? null,
              trackNumber: tags.trackNumber ?? null,
              discNumber: tags.discNumber ?? null,
              coverUrl: cover ?? '/icon.svg',
              streamUrl,
              source: 'LOCAL_FILE',
              qualityBitrate: 320,
              sourceId: `local-${rowSlug}`,
              sourceUrl: full,
              duration: tags.duration ?? 0,
              hasMeasuredStream: true,
              ...search,
              syncedLyrics: tags.lyrics && parseLrc(tags.lyrics).length > 0 ? tags.lyrics : null,
            },
          };
        };
        const identity = { title, artistName: artist };
        // A row that already owns this identity keeps its own slug (and therefore
        // its own streamUrl); only a brand-new row starts life at `baseSlug`.
        const existing = await prisma.track.findUnique({ where: { title_artistName: identity }, select: { slug: true } });
        let row = shape(existing?.slug ?? baseSlug);
        try {
          await prisma.track.upsert({ where: { title_artistName: identity }, update: row.update, create: row.create });
        } catch (err) {
          if ((err as { code?: string })?.code !== 'P2002') throw err;
          // Another track owns the slug (or sourceId); keep the identity unique
          // and retry with fresh unique keys instead of dropping the file. The
          // fresh keys go to `create` only — an existing row must not be told to
          // stream from a slug nobody owns.
          row = shape(existing ? existing.slug : `${baseSlug}-${Date.now().toString(36)}`);
          await prisma.track.upsert({ where: { title_artistName: identity }, update: row.update, create: row.create });
        }
        saved += 1;
      } catch (err) {
        failed += 1;
        console.warn(`[admin] import ${file} failed:`, (err as { message?: string })?.message ?? err);
      }
    }
    await prisma.ingestJob.create({ data: { source: 'local-import', status: 'COMPLETED', itemsCount: saved, message: `dir=${path.relative(IMPORT_ROOT, root) || '.'} files=${files.length}${failed ? ` failed=${failed}` : ''}` } });
    await auditFromReq(req, 'track.import-dir', { type: 'dir', id: path.relative(IMPORT_ROOT, root) || '.' }, undefined, { files: files.length, processed, saved });
    return { saved, seen: files.length, processed };
  });

  /** Static media streaming with Range support (local files). */
  app.get('/api/v1/media/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const track = await prisma.track.findUnique({ where: { slug } });
    if (!track || !track.streamUrl.startsWith('/api/v1/media/')) return reply.code(404).send({ error: 'not found' });
    // Hot bridge: a READY Hot replica + `preferHot` turns this into the same
    // bodyless no-store 302 as /api/v1/stream/:id. Downloads (?download=1) keep
    // the local/attachment path.
    const download = ((req.query ?? {}) as { download?: string }).download === '1';
    if (!download) {
      const hotUrl = await hotUrlForObject(track.mediaObjectId);
      if (hotUrl) {
        reply.header('Cache-Control', 'no-store');
        reply.header('Vary', 'Origin');
        return reply.code(302).header('location', hotUrl).send();
      }
    }
    return streamLocalFile(reply, track.sourceUrl ?? '', req.headers.range);
  });

  /** Lyrics — LRCLIB (open API); cached into the track row after first fetch.
   *
   * A cache hit never touches the network, but a flood of distinct uncached ids
   * would turn this into an open proxy against LRCLIB (and a writer of arbitrary
   * rows), so it carries a tighter per-IP limit than the global one. */
  app.get('/api/v1/tracks/:id/lyrics', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({ where: { id } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    if (track.syncedLyrics) return { syncedLyrics: track.syncedLyrics, cached: true };

    try {
      const result = await fetchLyrics({
        artistName: track.artistName,
        trackName: track.title,
        duration: track.duration > 0 ? track.duration : undefined,
      });
      // `syncedLyrics` means TIMED lyrics. The provider's plain text is still
      // returned (older clients read that field and render it as plain lines),
      // but it is never memoised: caching plain text made every later request
      // answer `cached: true` from the truthy column, so a track that had only
      // untimed lyrics never picked up its timed version once the provider had
      // one. `plainLyrics` is returned so a client can tell the two apart.
      const synced = result.syncedLyrics ?? null;
      const plain = result.plainLyrics ?? null;
      if (synced) await prisma.track.update({ where: { id }, data: { syncedLyrics: synced } });
      return { syncedLyrics: synced ?? plain, plainLyrics: plain, timed: Boolean(synced), found: result.found };
    } catch (err: unknown) {
      return reply.code(502).send({ error: `lrclib failed: ${(err as { message?: string })?.message}` });
    }
  });

  const lyricsTranslateCache = new Map<string, string[]>();

  /** Line-by-line Persian translation for non-Persian synced lyrics (cached per track). */
  app.get('/api/v1/tracks/:id/lyrics/translate', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({
      where: { id },
      select: { id: true, syncedLyrics: true },
    });
    if (!track) return reply.code(404).send({ error: 'not found' });
    if (!track.syncedLyrics) return { translations: [], alreadyPersian: false };

    const parsedCues = parseLrc(track.syncedLyrics);
    const lines = parsedCues.length > 0
      ? parsedCues.map((c) => c.text.trim())
      : track.syncedLyrics
          .split(/\r?\n/)
          .map((l) => l.replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, '').replace(/<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim());
    const joined = lines.join(' ');
    const persianChars = (joined.match(/[\u0600-\u06FF]/g) ?? []).length;
    if (persianChars > joined.length * 0.25) {
      return { translations: [], alreadyPersian: true };
    }

    const cached = lyricsTranslateCache.get(id);
    if (cached) return { translations: cached, cached: true, alreadyPersian: false };

    const nonEmptyIdx = lines.map((l, idx) => (l ? idx : -1)).filter((i) => i >= 0).slice(0, 60);
    if (nonEmptyIdx.length === 0) return { translations: [], alreadyPersian: false };

    const translations = new Array<string>(lines.length).fill('');
    try {
      const text = nonEmptyIdx.map((i) => lines[i]!).join('\n');
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=fa&dt=t&q=${encodeURIComponent(text)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const data = (await res.json()) as unknown;
        if (Array.isArray(data) && Array.isArray(data[0])) {
          const translatedText = (data[0] as Array<[string]>).map((seg) => seg[0] ?? '').join('');
          const parts = translatedText.split('\n');
          nonEmptyIdx.forEach((origIdx, k) => {
            translations[origIdx] = (parts[k] ?? '').trim();
          });
        }
      }
    } catch {
      // Upstream unreachable: return empty translations gracefully instead of 500.
    }
    if (translations.some(Boolean)) {
      if (lyricsTranslateCache.size > 200) lyricsTranslateCache.clear();
      lyricsTranslateCache.set(id, translations);
    }
    return { translations, cached: false, alreadyPersian: false };
  });

  /** Admin: fix mangled rows (e.g. a write that arrived with broken encoding). */
  app.post('/api/v1/admin/tracks/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const existing = await prisma.track.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'not found' });
    const {
      title,
      artistName,
      coverUrl,
      streamUrl,
      isFeatured,
      albumTitle,
      genre,
      releaseYear,
      isrc,
      syncedLyrics,
      hiddenFromPublic,
      hiddenReason,
    } = (req.body ?? {}) as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    if (title !== undefined) {
      if (typeof title !== 'string' || !title.trim()) {
        return reply.code(400).send({ error: 'عنوان ترک نمی‌تواند خالی باشد.' });
      }
      data.title = title.trim();
    }
    if (artistName !== undefined) {
      if (typeof artistName !== 'string' || !artistName.trim()) {
        return reply.code(400).send({ error: 'نام هنرمند نمی‌تواند خالی باشد.' });
      }
      const cleanArtist = artistName.trim();
      data.artistName = cleanArtist;
      if (cleanArtist !== existing.artistName) {
        let a = await prisma.artist.findFirst({ where: { name: { equals: cleanArtist, mode: 'insensitive' } } });
        if (!a) {
          try {
            a = await prisma.artist.create({ data: { name: cleanArtist, slug: slugify(cleanArtist, 'artist') } });
          } catch {
            a = await prisma.artist.findFirst({ where: { name: { equals: cleanArtist, mode: 'insensitive' } } });
          }
        }
        if (a) data.artistId = a.id;
      }
    }
    if (typeof albumTitle === 'string') {
      data.albumTitle = albumTitle.trim() || null;
    } else if (albumTitle === null) {
      data.albumTitle = null;
    }
    if (typeof genre === 'string') {
      data.genre = genre.trim() || null;
    } else if (genre === null) {
      data.genre = null;
    }
    if (releaseYear === null || releaseYear === '') {
      data.releaseYear = null;
    } else if (releaseYear !== undefined) {
      const yearText = typeof releaseYear === 'string' ? releaseYear.trim() : '';
      const parsed = typeof releaseYear === 'number'
        ? releaseYear
        : /^\d{4}$/.test(yearText) ? Number(yearText) : NaN;
      if (!Number.isInteger(parsed) || parsed < 1900 || parsed > 2100) {
        return reply.code(400).send({ error: 'سال انتشار باید بین ۱۹۰۰ تا ۲۱۰۰ باشد.' });
      }
      data.releaseYear = parsed;
    }
    if (isrc !== undefined) {
      if (isrc === null) {
        data.isrc = null;
      } else if (typeof isrc !== 'string') {
        return reply.code(400).send({ error: 'کد ISRC معتبر نیست.' });
      } else {
        const cleanIsrc = isrc.trim();
        if (!cleanIsrc) data.isrc = null;
        else if (!/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(cleanIsrc)) {
          return reply.code(400).send({ error: 'کد ISRC باید قالب استاندارد داشته باشد (مثلاً IRXYZ2600001).' });
        } else {
          data.isrc = cleanIsrc.toUpperCase();
        }
      }
    }
    if (typeof syncedLyrics === 'string') {
      data.syncedLyrics = syncedLyrics.trim() || null;
    } else if (syncedLyrics === null) {
      data.syncedLyrics = null;
    }
    // Accept only a well-formed http(s) cover URL. An invalid value is a 400,
    // never a silent no-op that still answers 200 to the editor.
    if (coverUrl === null || coverUrl === '') {
      data.coverUrl = null;
    } else if (coverUrl !== undefined) {
      if (typeof coverUrl !== 'string') {
        return reply.code(400).send({ error: 'نشانی کاور معتبر نیست.' });
      }
      try {
        const u = new URL(coverUrl.trim());
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad protocol');
        data.coverUrl = coverUrl.trim();
      } catch {
        return reply.code(400).send({ error: 'نشانی کاور معتبر نیست.' });
      }
    }
    if (typeof streamUrl === 'string') {
      if (!streamUrl.startsWith('/api/v1/media/') && !(await probeStream(streamUrl))) {
        return reply.code(422).send({ error: 'استریم جدید پروب نشد — ذخیره نشد.' });
      }
      data.streamUrl = streamUrl;
    }
    if (typeof isFeatured === 'boolean') data.isFeatured = isFeatured;
    if (hiddenFromPublic !== undefined) {
      if (typeof hiddenFromPublic !== 'boolean') {
        return reply.code(400).send({ error: 'وضعیت پنهان‌سازی معتبر نیست.' });
      }
      data.hiddenFromPublic = hiddenFromPublic;
      if (!hiddenFromPublic) {
        data.hiddenReason = null;
      }
    }
    if (hiddenReason !== undefined) {
      if (hiddenReason === null) {
        data.hiddenReason = null;
      } else if (typeof hiddenReason !== 'string') {
        return reply.code(400).send({ error: 'دلیل پنهان‌سازی معتبر نیست.' });
      } else {
        const cleanReason = hiddenReason.trim();
        if (cleanReason.length > 500) {
          return reply.code(400).send({ error: 'دلیل پنهان‌سازی حداکثر ۵۰۰ نویسه است.' });
        }
        const willBeHidden = typeof hiddenFromPublic === 'boolean' ? hiddenFromPublic : existing.hiddenFromPublic;
        data.hiddenReason = willBeHidden ? (cleanReason || null) : null;
      }
    }
    // Keep the search corpus in step when the identity fields change.
    if (data.title !== undefined || data.artistName !== undefined) {
      Object.assign(
        data,
        trackSearchData(
          (data.title as string) ?? existing.title,
          (data.artistName as string) ?? existing.artistName,
        ),
      );
    }
    const track = await prisma.track.update({ where: { id }, data });
    await auditFromReq(req, 'track.update', { type: 'track', id }, existing, track);
    return { track };
  });

  /** Admin: update artist metadata. */
  app.patch('/api/v1/admin/artists/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const existing = await prisma.artist.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'not found' });

    const { name, avatarUrl, bio, bannerUrl, verified } = (req.body ?? {}) as {
      name?: unknown;
      avatarUrl?: unknown;
      bio?: unknown;
      bannerUrl?: unknown;
      verified?: unknown;
    };
    const data: Record<string, unknown> = {};

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) {
        return reply.code(400).send({ error: 'نام هنرمند نمی‌تواند خالی باشد.' });
      }
      const cleanName = name.trim();
      if (cleanName !== existing.name) {
        data.name = cleanName;
        data.slug = slugify(cleanName, 'artist');
      }
    }

    const cleanHttpUrl = (value: unknown, error: string): string | null | undefined => {
      if (value === undefined) return undefined;
      if (value === null || value === '') return null;
      if (typeof value !== 'string') throw new Error(error);
      const trimmed = value.trim();
      try {
        const u = new URL(trimmed);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(error);
        return trimmed;
      } catch {
        throw new Error(error);
      }
    };
    try {
      const avatar = cleanHttpUrl(avatarUrl, 'نشانی تصویر هنرمند معتبر نیست.');
      if (avatar !== undefined) data.avatarUrl = avatar;
      const banner = cleanHttpUrl(bannerUrl, 'نشانی بنر هنرمند معتبر نیست.');
      if (banner !== undefined) data.bannerUrl = banner;
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }

    if (bio === null) {
      data.bio = null;
    } else if (bio !== undefined) {
      if (typeof bio !== 'string') return reply.code(400).send({ error: 'متن بیوگرافی معتبر نیست.' });
      data.bio = bio.trim().slice(0, 1000) || null;
    }

    if (verified !== undefined) {
      if (typeof verified !== 'boolean') return reply.code(400).send({ error: 'وضعیت تیک تأیید معتبر نیست.' });
      data.verified = verified;
    }

    let artist;
    try {
      artist = await prisma.artist.update({ where: { id }, data });
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') {
        return reply.code(409).send({ error: 'این نام یا نامک قبلاً برای هنرمند دیگری ثبت شده است.' });
      }
      throw err;
    }
    if (data.name) {
      const newName = data.name as string;
      const rows = await prisma.track.findMany({
        where: { artistId: id },
        select: { id: true, title: true },
      });
      if (rows.length > 0) {
        await prisma.$transaction(rows.map((row) => prisma.track.update({
          where: { id: row.id },
          data: { artistName: newName, ...trackSearchData(row.title, newName) },
        })));
      }
    }
    await auditFromReq(req, 'artist.update', { type: 'artist', id }, existing, artist);
    return { artist };
  });

  /** Admin: merge duplicate artists into one canonical artist. */
  app.post('/api/v1/admin/artists/merge', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { sourceArtistId, targetArtistId } = (req.body ?? {}) as { sourceArtistId?: string; targetArtistId?: string };
    if (!sourceArtistId || !targetArtistId || sourceArtistId === targetArtistId) {
      return reply.code(400).send({ error: 'sourceArtistId and targetArtistId must be distinct valid IDs' });
    }
    const [source, target] = await Promise.all([
      prisma.artist.findUnique({ where: { id: sourceArtistId } }),
      prisma.artist.findUnique({ where: { id: targetArtistId } }),
    ]);
    if (!source || !target) return reply.code(404).send({ error: 'artist not found' });

    await prisma.$transaction(async (tx) => {
      const sourceTracks = await tx.track.findMany({
        where: { artistId: sourceArtistId },
        select: { id: true, title: true },
      });
      if (sourceTracks.length > 0) {
        // Set-based update in chunks instead of one round-trip per track: a
        // prolific artist can carry thousands of rows and the per-row loop
        // held the interactive transaction open until it timed out.
        const rows = sourceTracks.map((row) => ({
          id: row.id,
          ...trackSearchData(row.title, target.name),
        }));
        const CHUNK = 500;
        for (let start = 0; start < rows.length; start += CHUNK) {
          const chunk = rows.slice(start, start + CHUNK);
          await tx.$executeRaw`
            UPDATE "Track" AS t
            SET "artistId" = ${targetArtistId},
                "artistName" = ${target.name},
                "searchText" = v.search_text,
                "searchFold" = v.search_fold
            FROM (VALUES ${Prisma.join(
              chunk.map((row) => Prisma.sql`(${row.id}, ${row.searchText}, ${row.searchFold})`),
            )}) AS v(id, search_text, search_fold)
            WHERE t."id" = v.id
          `;
        }
      }

      // Aliases cascade-delete with the source artist, so move them first.
      // Duplicate (target, alias) pairs are skipped; normalized keys are unique
      // per artist via the lookup key, not a DB constraint, so check against
      // the target's existing normalized set.
      const [sourceAliases, targetAliases] = await Promise.all([
        tx.artistAlias.findMany({
          where: { artistId: sourceArtistId },
          select: { alias: true, normalized: true },
        }),
        tx.artistAlias.findMany({
          where: { artistId: targetArtistId },
          select: { normalized: true },
        }),
      ]);
      if (sourceAliases.length > 0) {
        const taken = new Set(targetAliases.map((alias) => alias.normalized));
        const movable = sourceAliases.filter((alias) => !taken.has(alias.normalized));
        if (movable.length > 0) {
          await tx.artistAlias.createMany({
            data: movable.map((alias) => ({
              artistId: targetArtistId,
              alias: alias.alias,
              normalized: alias.normalized,
            })),
            skipDuplicates: true,
          });
        }
        await tx.artistAlias.deleteMany({ where: { artistId: sourceArtistId } });
      }

      const sourceCredits = await tx.trackArtist.findMany({ where: { artistId: sourceArtistId } });
      if (sourceCredits.length > 0) {
        await tx.trackArtist.createMany({
          data: sourceCredits.map((c) => ({
            trackId: c.trackId,
            artistId: targetArtistId,
            role: c.role,
            position: c.position,
          })),
          skipDuplicates: true,
        });
        await tx.trackArtist.deleteMany({ where: { artistId: sourceArtistId } });
      }

      const sourceFollows = await tx.artistFollow.findMany({ where: { artistId: sourceArtistId } });
      if (sourceFollows.length > 0) {
        await tx.artistFollow.createMany({
          data: sourceFollows.map((f) => ({
            userId: f.userId,
            artistId: targetArtistId,
            since: f.since,
          })),
          skipDuplicates: true,
        });
        await tx.artistFollow.deleteMany({ where: { artistId: sourceArtistId } });
      }

      await tx.artist.delete({ where: { id: sourceArtistId } });
    });

    await auditFromReq(req, 'artist.merge', { type: 'artist', id: targetArtistId }, { mergedFrom: sourceArtistId }, { artist: target });
    return { ok: true, merged: { source: source.name, target: target.name } };
  });

  /**
   * Loudness (ReplayGain) for one track. Values arrive from an import scan or an
   * operator's `ffmpeg -af loudnorm` pass; both may be null to clear the pair.
   * Bounds are sanity rails, not policy: ±30 dB covers every real master, and a
   * peak above 4 means the measurement is broken, not that the file is loud.
   */
  app.patch('/api/v1/admin/tracks/:id/gain', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { gainDb?: unknown; peak?: unknown };
    if (body.gainDb === undefined && body.peak === undefined) {
      return reply.code(400).send({ error: 'gainDb and peak are required' });
    }
    const gainDb = body.gainDb === undefined ? undefined : body.gainDb === null ? null : Number(body.gainDb);
    if (gainDb !== undefined && gainDb !== null && (!Number.isFinite(gainDb) || gainDb < -30 || gainDb > 30)) {
      return reply.code(400).send({ error: 'gainDb must be null or a number between -30 and 30' });
    }
    const peak = body.peak === undefined ? undefined : body.peak === null ? null : Number(body.peak);
    if (peak !== undefined && peak !== null && (!Number.isFinite(peak) || peak <= 0 || peak > 4)) {
      return reply.code(400).send({ error: 'peak must be null or a number greater than 0 and at most 4' });
    }

    const existing = await prisma.track.findUnique({
      where: { id },
      select: { id: true, gainDb: true, peak: true },
    });
    if (!existing) return reply.code(404).send({ error: 'not found' });
    const track = await prisma.track.update({
      where: { id },
      data: { ...(gainDb !== undefined ? { gainDb } : {}), ...(peak !== undefined ? { peak } : {}) },
    });
    await auditFromReq(req, 'track.gain', { type: 'track', id }, { gainDb: existing.gainDb, peak: existing.peak }, {
      gainDb: track.gainDb,
      peak: track.peak,
    });
    return { track: publicTrack(track) };
  });

  /**
   * Measure a track's loudness with ffmpeg (EBU R128) and store the gain/peak.
   *
   * A measurement reads audio, so the input must be one the server already
   * trusts: a file inside the import root (same containment rule as local
   * import) or a public http(s) URL (the same SSRF guard as stream probes).
   * Everything else is refused rather than handing ffmpeg an arbitrary path.
   */
  app.post('/api/v1/admin/tracks/:id/measure-loudness', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const existing = await prisma.track.findUnique({
      where: { id },
      select: { id: true, sourceUrl: true, streamUrl: true, gainDb: true, peak: true },
    });
    if (!existing) return reply.code(404).send({ error: 'not found' });

    const source = await resolveMeasurableInput(existing);
    if ('error' in source) {
      if (source.error === 'not-public') return reply.code(400).send({ error: 'track stream URL is not a public http(s) address' });
      return reply.code(400).send({ error: 'no measurable audio source for this track (local import file or public stream URL)' });
    }
    const input = source.input;

    let measurement;
    try {
      measurement = toMeasurement(await measureLoudness(input));
    } catch (err) {
      if (err instanceof FfmpegUnavailableError) return reply.code(503).send({ error: err.message });
      return reply.code(502).send({ error: String((err as { message?: string })?.message ?? 'measurement failed').slice(0, 300) });
    }

    const track = await prisma.track.update({
      where: { id },
      data: { gainDb: measurement.gainDb, peak: measurement.peak },
    });
    await auditFromReq(req, 'track.gain', { type: 'track', id }, { gainDb: existing.gainDb, peak: existing.peak }, {
      gainDb: track.gainDb,
      peak: track.peak,
      measured: {
        integratedLufs: measurement.integratedLufs,
        truePeakDb: measurement.truePeakDb,
      },
    });
    return {
      track: publicTrack(track),
      measurement: {
        integratedLufs: measurement.integratedLufs,
        truePeakDb: measurement.truePeakDb,
        gainDb: measurement.gainDb,
        peak: measurement.peak,
      },
    };
  });

  /**
   * Delete → restorable quarantine (ADMIN.md: nothing hard-deleted by accident).
   * The full row is written to `.quarantine/<id>.json` first, then removed.
   */
  app.post('/api/v1/admin/tracks/:id/delete', async (req, reply) => {
    const admin = await requirePermission(req, 'tracks', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({ where: { id } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    const file = quarantineFile(id);
    if (!file) return reply.code(400).send({ error: 'invalid id' });

    let approvedApprovalId: string | undefined;
    if (await approvalRequiredNow()) {
      const body = (req.body ?? {}) as { approvalId?: unknown };
      const plan = { action: 'track.delete', id };
      const expected = buildApprovalRequest('track.delete', plan);
      if (!body.approvalId) {
        const approval = await proposeDestructiveApproval('track.delete', plan, admin.id);
        await auditFromReq(req, 'track.delete.proposal', { type: 'track', id }, undefined, { approvalId: approval.id });
        return reply.code(202).send({ requiresApproval: true, approvalId: approval.id, status: approval.status, kind: 'track.delete', id });
      }
      const gate = await checkExecutionApproval(body.approvalId, admin.id, { kind: 'track.delete', hash: expected.hash });
      if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
      approvedApprovalId = gate.approvalId;
    }

    // Snapshot first, then consume the approval immediately before the delete:
    // a failed snapshot write must not burn the second admin's decision.
    await fs.promises.mkdir(QUARANTINE_DIR, { recursive: true });
    await fs.promises.writeFile(file, JSON.stringify({ ...track, _quarantinedAt: new Date().toISOString() }, null, 2));
    let consumedApprovalId: string | undefined;
    try {
      if (approvedApprovalId) {
        if (!(await consumeExecutionApproval(approvedApprovalId))) {
          return reply.code(409).send({ error: 'تأییدیه قبلاً استفاده شده است.' });
        }
        consumedApprovalId = approvedApprovalId;
      }
      await prisma.track.delete({ where: { id } });
    } catch (err) {
      if (consumedApprovalId) {
        await prisma.approval
          .updateMany({ where: { id: consumedApprovalId, status: 'CONSUMED' }, data: { status: 'APPROVED' } })
          .catch(() => undefined);
      }
      throw err;
    }
    await auditFromReq(req, 'track.delete', { type: 'track', id }, track, undefined);
    return { ok: true, quarantined: true };
  });

  /** Quarantine listing — gated by the `tracks` ACL module. */
  app.get('/api/v1/admin/quarantine', {
    schema: { response: { 200: QUARANTINE_RESPONSE, 403: ERROR_RESPONSE } },
  }, async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    if (!fs.existsSync(QUARANTINE_DIR)) return { items: [] };
    const items = fs.readdirSync(QUARANTINE_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        try {
          const t = JSON.parse(fs.readFileSync(path.join(QUARANTINE_DIR, f), 'utf8')) as QuarantinedTrackData;
          return { id: t.id as string, title: t.title as string, artistName: t.artistName as string, quarantinedAt: t._quarantinedAt as string };
        } catch { return null; }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return { items };
  });

  app.post('/api/v1/admin/quarantine/:id/restore', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const file = quarantineFile(id);
    if (!file) return reply.code(400).send({ error: 'invalid id' });
    let t: QuarantinedTrackData;
    try {
      const raw = await fs.promises.readFile(file, 'utf8');
      t = JSON.parse(raw) as QuarantinedTrackData;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return reply.code(404).send({ error: 'not found' });
      return reply.code(422).send({ error: 'corrupted quarantine snapshot' });
    }
    let artistId: string | null = (t.artistId as string) ?? null;
    if (artistId) {
      const a = await prisma.artist.findUnique({ where: { id: artistId } });
      if (!a) artistId = null;
    }
    try {
      await prisma.track.create({ data: restoreQuarantinedTrackData(t, artistId) });
    } catch (err) {
      console.warn('[admin] quarantine restore failed:', err);
      return reply.code(409).send({ error: 'internal error' });
    }
    await fs.promises.unlink(file).catch(() => undefined);
    await auditFromReq(req, 'track.restore', { type: 'track', id: t.id }, undefined, { title: t.title, artistName: t.artistName });
    return { ok: true };
  });

  // ── Download pipeline: discovery → real file ─────────────────────────────
  app.get('/api/v1/admin/downloads', async (req, reply) => {
    if (!(await requirePermission(req, 'downloads', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    // The page shows the newest 100 tasks, but the dashboard needs exact totals
    // (a failure older than the 100 newest used to read as "all clear").
    const [tasks, total, groups] = await Promise.all([
      prisma.downloadTask.findMany({ orderBy: { createdAt: 'desc' }, take: 100 }),
      prisma.downloadTask.count(),
      prisma.downloadTask.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    const counts: Record<string, number> = {};
    for (const g of groups) counts[g.status] = g._count._all;
    return { tasks, total, counts };
  });

  /** Pull discovery items (Deezer charts or iTunes podcasts) into the task queue. */
  app.post('/api/v1/admin/downloads/discover', async (req, reply) => {
    if (!(await requirePermission(req, 'downloads', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { kind, q, limit } = (req.body ?? {}) as { kind?: string; q?: string; limit?: number };
    let items: DiscoveredItem[] = [];
    try {
      if (kind === 'podcasts') {
        if (!q?.trim()) return reply.code(400).send({ error: 'برای پادکست، پارامتر q لازم است' });
        items = await searchItunesPodcasts(q.trim(), limit ?? 20);
      } else {
        items = await fetchDeezerChart(limit ?? 30);
      }
    } catch (err) {
      console.warn('[admin] discovery failed:', err);
      return reply.code(502).send({ error: 'کشف انجام نشد' });
    }
    const created = await prisma.downloadTask.createMany({
      data: items.map((i) => ({
        title: i.title, artist: i.artist, kind: i.kind, source: i.source, externalId: i.externalId, coverUrl: i.coverUrl ?? null,
      })),
      skipDuplicates: true,
    });
    await auditFromReq(req, 'download.discover', { type: 'discovery', id: kind ?? 'chart' }, undefined, { discovered: items.length, created: created.count });
    return { discovered: items.length, created: created.count };
  });

  /** Attach a real stream to a task — probed before anything is stored. */
  app.post('/api/v1/admin/downloads/:id/attach', async (req, reply) => {
    if (!(await requirePermission(req, 'downloads', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const { streamUrl } = (req.body ?? {}) as { streamUrl?: string };
    const task = await prisma.downloadTask.findUnique({ where: { id } });
    if (!task) return reply.code(404).send({ error: 'not found' });
    if (!streamUrl || !streamUrl.startsWith('http')) return reply.code(400).send({ error: 'streamUrl معتبر (http) لازم است' });

    const source = task.source === 'ITUNES' ? 'PODCAST' : 'DEEZER';
    const ok = await persist({
      title: task.title,
      artist: task.artist,
      streamUrl,
      source,
      coverUrl: task.coverUrl ?? undefined,
      sourceUrl: task.source === 'ITUNES' && task.externalId ? `https://podcasts.apple.com/podcast/id${task.externalId}` : undefined,
      sourceId: `${task.source.toLowerCase()}-${task.externalId ?? id}`,
    });
    if (!ok) {
      const attempts = task.attempts + 1;
      await prisma.downloadTask.update({
        where: { id },
        data: {
          status: 'FAILED',
          streamUrl,
          error: 'پروب استریم رد شد',
          attempts,
          nextAttemptAt: backoffFor(attempts),
          sourceTried: Array.from(new Set([...task.sourceTried, source])),
        },
      });
      return reply.code(422).send({ error: 'استریم پروب نشد — چیزی ذخیره نشد' });
    }
    const track = await prisma.track.findFirst({ where: { streamUrl } });
    await prisma.downloadTask.update({ where: { id }, data: { status: 'DONE', streamUrl, trackId: track?.id ?? null, error: null, fulfilledAt: new Date() } });
    await auditFromReq(req, 'download.attach', { type: 'download', id }, undefined, { streamUrl, trackId: track?.id ?? null });
    return { ok: true, trackId: track?.id ?? null };
  });

  app.delete('/api/v1/admin/downloads/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'downloads', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    await prisma.downloadTask.deleteMany({ where: { id } });
    await auditFromReq(req, 'download.delete', { type: 'download', id });
    return { ok: true };
  });

  /**
   * Resolved external streams. Sorted by failure count so an operator can see
   * which kept URL stopped serving bytes instead of guessing from user reports.
   */
  app.get('/api/v1/admin/stream-resolutions', {
    schema: { response: { 200: STREAM_RESOLUTIONS_RESPONSE, 403: ERROR_RESPONSE } },
  }, async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const { limit } = (req.query ?? {}) as { limit?: string };
    const take = paginationLimit(limit, 50, 200);
    const [resolutions, deadCount] = await Promise.all([
      prisma.streamResolution.findMany({
        orderBy: [{ failures: 'desc' }, { updatedAt: 'desc' }],
        take,
      }),
      prisma.streamResolution.count({ where: { failures: { gt: 0 } } }),
    ]);
    return { resolutions, deadCount };
  });

  // ── Source registry: enable/disable without touching code ────────────────
  app.get('/api/v1/admin/source-config', {
    schema: { response: { 200: SOURCE_CONFIG_RESPONSE, 403: ERROR_RESPONSE } },
  }, async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { configs: await prisma.sourceConfig.findMany() };
  });

  app.post('/api/v1/admin/source-config/:key', {
    schema: {
      body: {
        type: 'object',
        required: ['enabled'],
        properties: { enabled: { type: 'boolean' } },
      },
    },
  }, async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { key } = req.params as { key: string };
    if (!SOURCES.some((s) => s.key === key)) return reply.code(404).send({ error: 'unknown source' });
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    const config = await prisma.sourceConfig.upsert({
      where: { key },
      update: { enabled: asBool(enabled, false) },
      create: { key, enabled: asBool(enabled, false) },
    });
    await auditFromReq(req, 'source.toggle', { type: 'source', id: key }, undefined, { enabled: config.enabled });
    return { config };
  });

  // ── Stream Health Patrol & Auto-Repair ──────────────────────────────────
  app.get('/api/v1/admin/stream-health', {
    schema: { response: { 200: STREAM_HEALTH_RESPONSE, 403: ERROR_RESPONSE } },
  }, async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) return reply.code(403).send({ error: 'unauthorized' });

    const [total, measured, unmeasured, sourcesRaw, recentUnmeasured] = await Promise.all([
      prisma.track.count(),
      prisma.track.count({ where: { hasMeasuredStream: true } }),
      prisma.track.count({ where: { hasMeasuredStream: false } }),
      prisma.track.groupBy({
        by: ['source'],
        _count: { id: true },
      }),
      prisma.track.findMany({
        where: { hasMeasuredStream: false },
        select: {
          id: true,
          title: true,
          artistName: true,
          streamUrl: true,
          source: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);

    const sources = sourcesRaw.map((s) => ({ source: s.source, count: s._count.id }));
    const healthPercent = total > 0 ? Math.round((measured / total) * 100) : 100;

    return {
      total,
      measured,
      unmeasured,
      healthPercent,
      sources,
      recentUnmeasured,
    };
  });

  app.post('/api/v1/admin/stream-health/scan', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { limit, autoRepair, onlyUnmeasured, all } = (req.body ?? {}) as {
      limit?: number;
      autoRepair?: boolean;
      onlyUnmeasured?: boolean;
      all?: boolean;
    };
    // The loop lives in stream-patrol so the scheduled job runs exactly this code
    // instead of a second copy that drifts.
    const outcome = await scanStreamHealth({ limit, autoRepair, onlyUnmeasured, all });
    await auditFromReq(req, 'stream.health_scan', { type: 'system', id: 'stream-health' }, undefined, {
      scanned: outcome.scanned,
      healthy: outcome.healthy,
      dead: outcome.dead,
      repaired: outcome.repaired,
      all: Boolean(all),
    });
    return outcome;
  });

  /**
   * Re-probe one track's stream on demand (track editor tool). Same decision as
   * the patrol — a Hot replica / local file / direct URL / cached resolver — so
   * the button never disagrees with the scheduled scan.
   */
  app.post('/api/v1/admin/tracks/:id/reprobe', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const probe = await reprobeTrack(id);
    if (!probe) return reply.code(404).send({ error: 'آهنگ یافت نشد.' });
    await auditFromReq(req, 'track.reprobe', { type: 'track', id }, undefined, {
      status: probe.status,
      hasMeasuredStream: probe.hasMeasuredStream,
    });
    return { probe };
  });

  app.post('/api/v1/admin/tracks/auto-fix-metadata', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const tracks = await prisma.track.findMany({
      take: 500,
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, artistName: true },
    });

    const cleanNoise = (raw: string) => raw
      .replace(/^rj[-\s]+/i, '')
      .replace(/\s*[([]\s*(official\s*(music\s*)?(video|audio|lyric\s*video)|lyrics?|320|128|hd|4k)\s*[)\]]/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

    let fixed = 0;
    for (const t of tracks) {
      let nextTitle = cleanNoise(t.title);
      let nextArtist = cleanNoise(t.artistName);
      const isGenericArtist = !nextArtist || /^(unknown|ناشناس|various|youtube|kanzhe)$/i.test(nextArtist);
      if (isGenericArtist && nextTitle.includes(' - ')) {
        const idx = nextTitle.indexOf(' - ');
        const left = nextTitle.slice(0, idx).trim();
        const right = nextTitle.slice(idx + 3).trim();
        if (left && right) {
          nextArtist = left;
          nextTitle = right;
        }
      }
      // Never write an empty or effectively empty identity; skip the row.
      if (nextTitle.length < 2 || nextArtist.length < 2) continue;
      if (nextTitle !== t.title || nextArtist !== t.artistName) {
        try {
          await prisma.track.update({
            where: { id: t.id },
            data: {
              title: nextTitle,
              artistName: nextArtist,
              ...trackSearchData(nextTitle, nextArtist),
            },
          });
          fixed += 1;
        } catch (err) {
          if ((err as { code?: string })?.code !== 'P2002') {
            console.warn(`[admin] auto-fix ${t.id} failed:`, (err as { message?: string })?.message ?? err);
          }
        }
      }
    }

    await auditFromReq(req, 'tracks.auto_fix_metadata', { type: 'system', id: 'tracks' }, undefined, {
      scanned: tracks.length,
      fixed,
    });
    return { ok: true, scanned: tracks.length, fixed };
  });
}


