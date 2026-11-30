import type { Prisma } from '@prisma/client';
import { fetchLyrics } from './metadata-enrichment';
import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { prisma } from './db';
import { SOURCES, runSource, sourceHealth, persist, sourceRunHttpStatus } from './sourcer';
import { slugify, probeStream, asBool, publicTrack } from './lib';
import { buildTrackSearchText } from './lib/search-core';
import { streamLocalFile } from './lib/media-file';
import { fetchDeezerChart, searchItunesPodcasts, searchJioSaavn, type DiscoveredItem } from './discover';
import { backoffFor } from './downloads';
import { auditFromReq, paginationLimit, paginationOffset } from './audit';
import { requirePermission } from './acl';
import { isAssignableRole, roleChangeError, type AssignableRole } from './user-admin';
import { revokeApiKeys } from './auth';
import { IMPORT_ROOT, resolveMeasurableInput } from './lib/media-input';
import { measureLoudness, toMeasurement, FfmpegUnavailableError } from './lib/loudness-scan';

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
/** Audio containers the media streamer can serve (mirrors lib/media-file.ts). */
const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)$/i;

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
        required: ['id', 'email', 'displayName', 'role', 'createdAt', 'followers', 'following'],
        properties: {
          id: { type: 'string' },
          email: { type: 'string' },
          displayName: { type: 'string' },
          role: { type: 'string' },
          createdAt: { type: 'string', format: 'date-time' },
          followers: { type: 'integer' },
          following: { type: 'integer' },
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
    const { limit, offset } = (req.query ?? {}) as { limit?: string; offset?: string };
    const take = paginationLimit(limit, 50, 200);
    const skip = paginationOffset(offset);
    const users = await prisma.user.findMany({
      select: { id: true, email: true, displayName: true, role: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take,
      skip,
    });
    const ids = users.map((u) => u.id);
    const [followersByUser, followingByUser, total] = await Promise.all([
      prisma.userFollow.groupBy({ by: ['followingId'], _count: true, where: { followingId: { in: ids } } }),
      prisma.userFollow.groupBy({ by: ['followerId'], _count: true, where: { followerId: { in: ids } } }),
      prisma.user.count(),
    ]);
    const followersMap = new Map(followersByUser.map((r) => [r.followingId, r._count]));
    const followingMap = new Map(followingByUser.map((r) => [r.followerId, r._count]));
    const withSocial = users.map((u) => ({
      ...u,
      followers: followersMap.get(u.id) ?? 0,
      following: followingMap.get(u.id) ?? 0,
    }));
    return { users: withSocial, total, limit: take, offset: skip };
  });

  app.patch('/api/v1/admin/users/:id', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const { role } = (req.body ?? {}) as { role?: unknown };
    if (!isAssignableRole(role)) return reply.code(400).send({ error: 'نقش معتبر نیست.' });
    const result = await changeUserRole(admin.id, id, role).catch((err: unknown) => {
      if ((err as { code?: string })?.code === 'P2034') return { status: 'conflict' } as const;
      throw err;
    });
    if (result.status === 'not-found') return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    if (result.status === 'refusal') return reply.code(400).send({ error: result.error });
    if (result.status === 'conflict') return reply.code(409).send({ error: 'نقش هم‌زمان تغییر کرد؛ دوباره تلاش کن.' });
    if (result.status === 'unchanged') return { user: result.user, unchanged: true };
    const { user, previousRole } = result;
    // A key authenticates as `bot` with its OWN scopes, never the owner's role, so
    // demoting someone left their `backup:read` key working forever (docs/ADMIN.md
    // calls backups superadmin-only). Only a demotion needs this — promotions and
    // lateral moves keep the keys their owner already trusted.
    const revokedKeys = ROLE_RANK[role] < ROLE_RANK[previousRole] ? await revokeApiKeys(id) : 0;
    await auditFromReq(req, 'user.role', { type: 'user', id }, { role: previousRole }, { role, revokedKeys });
    return { user, revokedKeys };
  });

  /** Force-logout — revoke every session AND api key for a user (support / stolen device). */
  app.post('/api/v1/admin/users/:id/force-logout', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    if (id === admin.id) return reply.code(400).send({ error: 'برای خروج خودت از دکمهٔ خروج استفاده کن.' });
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true, displayName: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    // Sessions alone were not enough: a stolen device also holds a `jamk_…` key
    // that keeps working after the logout.
    const revoked = await prisma.session.deleteMany({ where: { userId: id } });
    const revokedKeys = await revokeApiKeys(id);
    await auditFromReq(req, 'user.force-logout', { type: 'user', id }, undefined, { revoked: revoked.count, revokedKeys });
    return { ok: true, revoked: revoked.count, revokedKeys };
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
    for (const file of files) {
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

        let a = await prisma.artist.findFirst({ where: { name: artist } });
        if (!a) {
          try { a = await prisma.artist.create({ data: { name: artist, slug: slugify(artist, 'artist') } }); }
          catch { a = await prisma.artist.findFirst({ where: { name: artist } }); }
        }
        if (!a) continue;
        // Identity is the unique (title, artistName) pair — the same key the
        // sourcer uses. Upserting by slug let two spellings create two rows.
        const baseSlug = slugify(`${artist}-${title}`, 'local');
        const cover = tags.picture ? `data:${tags.picture.format};base64,${tags.picture.data.toString('base64')}` : undefined;
        const searchText = buildTrackSearchText(title, artist);
        const update = {
          streamUrl: `/api/v1/media/${baseSlug}`,
          sourceUrl: full,
          duration: tags.duration ?? 0,
          hasMeasuredStream: true,
          searchText,
          ...(tags.lyrics ? { syncedLyrics: tags.lyrics } : {}),
          ...(tags.genre ? { genre: tags.genre } : {}),
          ...(tags.year ? { releaseYear: tags.year } : {}),
          ...(tags.trackNumber ? { trackNumber: tags.trackNumber } : {}),
          ...(tags.discNumber ? { discNumber: tags.discNumber } : {}),
        };
        const create = {
          slug: baseSlug,
          title,
          artistName: artist,
          artistId: a.id,
          albumTitle: tags.album ?? null,
          genre: tags.genre ?? null,
          releaseYear: tags.year ?? null,
          trackNumber: tags.trackNumber ?? null,
          discNumber: tags.discNumber ?? null,
          coverUrl: cover ?? '/icon.svg',
          streamUrl: `/api/v1/media/${baseSlug}`,
          source: 'LOCAL_FILE',
          qualityBitrate: 320,
          sourceId: `local-${baseSlug}`,
          sourceUrl: full,
          duration: tags.duration ?? 0,
          hasMeasuredStream: true,
          searchText,
          syncedLyrics: tags.lyrics ?? null,
        };
        const identity = { title, artistName: artist };
        try {
          await prisma.track.upsert({ where: { title_artistName: identity }, update, create });
        } catch (err) {
          if ((err as { code?: string })?.code !== 'P2002') throw err;
          // Another track owns the slug (or sourceId); keep the identity unique
          // and retry with fresh unique keys instead of dropping the file.
          const slug = `${baseSlug}-${Date.now().toString(36)}`;
          await prisma.track.upsert({
            where: { title_artistName: identity },
            update,
            create: { ...create, slug, sourceId: `local-${slug}` },
          });
        }
        saved += 1;
      } catch (err) {
        failed += 1;
        console.warn(`[admin] import ${file} failed:`, (err as { message?: string })?.message ?? err);
      }
    }
    await prisma.ingestJob.create({ data: { source: 'local-import', status: 'COMPLETED', itemsCount: saved, message: `dir=${path.relative(IMPORT_ROOT, root) || '.'} files=${files.length}${failed ? ` failed=${failed}` : ''}` } });
    await auditFromReq(req, 'track.import-dir', { type: 'dir', id: path.relative(IMPORT_ROOT, root) || '.' }, undefined, { files: files.length, saved });
    return { saved, seen: files.length };
  });

  /** Static media streaming with Range support (local files). */
  app.get('/api/v1/media/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const track = await prisma.track.findUnique({ where: { slug } });
    if (!track || !track.streamUrl.startsWith('/api/v1/media/')) return reply.code(404).send({ error: 'not found' });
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
      const synced = result.syncedLyrics ?? result.plainLyrics ?? null;
      if (synced) await prisma.track.update({ where: { id }, data: { syncedLyrics: synced } });
      return { syncedLyrics: synced, found: result.found };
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

    const lines = track.syncedLyrics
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
      syncedLyrics,
    } = (req.body ?? {}) as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    if (typeof title === 'string' && title.trim()) data.title = title.trim();
    if (typeof artistName === 'string' && artistName.trim()) {
      const cleanArtist = artistName.trim();
      data.artistName = cleanArtist;
      if (cleanArtist !== existing.artistName) {
        let a = await prisma.artist.findFirst({ where: { name: cleanArtist } });
        if (!a) {
          try {
            a = await prisma.artist.create({ data: { name: cleanArtist, slug: slugify(cleanArtist, 'artist') } });
          } catch {
            a = await prisma.artist.findFirst({ where: { name: cleanArtist } });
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
    if (typeof releaseYear === 'number' && Number.isFinite(releaseYear)) {
      data.releaseYear = Math.round(releaseYear);
    } else if (typeof releaseYear === 'string' && releaseYear.trim() && !isNaN(Number(releaseYear))) {
      data.releaseYear = Math.round(Number(releaseYear));
    } else if (releaseYear === null || releaseYear === '') {
      data.releaseYear = null;
    }
    if (typeof syncedLyrics === 'string') {
      data.syncedLyrics = syncedLyrics.trim() || null;
    } else if (syncedLyrics === null) {
      data.syncedLyrics = null;
    }
    // Accept only a well-formed http(s) cover URL. `startsWith('http')` alone
    // would take `httpx://…` and schemeless junk; parse so the stored value is a
    // real image origin the browser can load over the page's own scheme.
    if (typeof coverUrl === 'string') {
      try {
        const u = new URL(coverUrl);
        if (u.protocol === 'http:' || u.protocol === 'https:') data.coverUrl = coverUrl;
      } catch { /* not a URL — leave the existing cover untouched */ }
    } else if (coverUrl === null) {
      data.coverUrl = null;
    }
    if (typeof streamUrl === 'string') {
      if (!streamUrl.startsWith('/api/v1/media/') && !(await probeStream(streamUrl))) {
        return reply.code(422).send({ error: 'استریم جدید پروب نشد — ذخیره نشد.' });
      }
      data.streamUrl = streamUrl;
    }
    if (typeof isFeatured === 'boolean') data.isFeatured = isFeatured;
    // Keep the search corpus in step when the identity fields change.
    if (data.title !== undefined || data.artistName !== undefined) {
      data.searchText = buildTrackSearchText(
        (data.title as string) ?? existing.title,
        (data.artistName as string) ?? existing.artistName,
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
      name?: string;
      avatarUrl?: string | null;
      bio?: string | null;
      bannerUrl?: string | null;
      verified?: boolean;
    };
    const data: Record<string, unknown> = {};

    if (typeof name === 'string' && name.trim() && name.trim() !== existing.name) {
      const cleanName = name.trim();
      data.name = cleanName;
      data.slug = slugify(cleanName, 'artist');
    }

    if (typeof avatarUrl === 'string') {
      try {
        const u = new URL(avatarUrl);
        if (u.protocol === 'http:' || u.protocol === 'https:') data.avatarUrl = avatarUrl;
      } catch { /* ignore */ }
    } else if (avatarUrl === null) {
      data.avatarUrl = null;
    }

    if (typeof bannerUrl === 'string') {
      try {
        const u = new URL(bannerUrl);
        if (u.protocol === 'http:' || u.protocol === 'https:') data.bannerUrl = bannerUrl;
      } catch { /* ignore */ }
    } else if (bannerUrl === null) {
      data.bannerUrl = null;
    }

    if (typeof bio === 'string') {
      data.bio = bio.trim().slice(0, 1000) || null;
    } else if (bio === null) {
      data.bio = null;
    }

    if (typeof verified === 'boolean') {
      data.verified = verified;
    }

    const artist = await prisma.artist.update({ where: { id }, data });
    if (data.name) {
      await prisma.track.updateMany({
        where: { artistId: id },
        data: { artistName: data.name as string },
      });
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

    await prisma.track.updateMany({
      where: { artistId: sourceArtistId },
      data: { artistId: targetArtistId, artistName: target.name },
    });

    const existingFollows = await prisma.artistFollow.findMany({
      where: { artistId: targetArtistId },
      select: { userId: true },
    });
    const targetUserIds = new Set(existingFollows.map((f) => f.userId));
    const sourceFollows = await prisma.artistFollow.findMany({
      where: { artistId: sourceArtistId },
    });
    for (const follow of sourceFollows) {
      if (!targetUserIds.has(follow.userId)) {
        await prisma.artistFollow.create({
          data: { userId: follow.userId, artistId: targetArtistId, since: follow.since },
        }).catch(() => {});
      }
    }
    await prisma.artistFollow.deleteMany({ where: { artistId: sourceArtistId } });
    await prisma.artist.delete({ where: { id: sourceArtistId } });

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
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({ where: { id } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    const file = quarantineFile(id);
    if (!file) return reply.code(400).send({ error: 'invalid id' });
    fs.mkdirSync(QUARANTINE_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...track, _quarantinedAt: new Date().toISOString() }, null, 2));
    await prisma.track.delete({ where: { id } });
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
    if (!fs.existsSync(file)) return reply.code(404).send({ error: 'not found' });
    const t = JSON.parse(fs.readFileSync(file, 'utf8')) as QuarantinedTrackData;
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
    fs.unlinkSync(file);
    await auditFromReq(req, 'track.restore', { type: 'track', id: t.id }, undefined, { title: t.title, artistName: t.artistName });
    return { ok: true };
  });

  // ── Download pipeline: discovery → real file ─────────────────────────────
  app.get('/api/v1/admin/downloads', async (req, reply) => {
    if (!(await requirePermission(req, 'downloads', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const tasks = await prisma.downloadTask.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    return { tasks };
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
    const { limit, autoRepair, onlyUnmeasured } = (req.body ?? {}) as {
      limit?: number;
      autoRepair?: boolean;
      onlyUnmeasured?: boolean;
    };

    const take = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const where = onlyUnmeasured ? { hasMeasuredStream: false } : {};
    const tracks = await prisma.track.findMany({
      where,
      select: {
        id: true,
        title: true,
        artistName: true,
        streamUrl: true,
        sourceUrl: true,
        source: true,
        duration: true,
        qualityBitrate: true,
      },
      take,
      orderBy: { createdAt: 'desc' },
    });

    let healthy = 0;
    let dead = 0;
    let repaired = 0;
    const results: Array<{ id: string; title: string; artist: string; status: 'healthy' | 'dead' | 'repaired'; newStreamUrl?: string }> = [];

    for (const track of tracks) {
      let isOk = false;
      if (track.streamUrl.startsWith('/api/v1/media/') || track.streamUrl.startsWith('/media/')) {
        isOk = Boolean(track.sourceUrl && fs.existsSync(track.sourceUrl));
      } else if (track.streamUrl.startsWith('http://') || track.streamUrl.startsWith('https://')) {
        isOk = await probeStream(track.streamUrl).catch(() => false);
      }

      if (isOk) {
        healthy++;
        await prisma.track.update({ where: { id: track.id }, data: { hasMeasuredStream: true } });
        results.push({ id: track.id, title: track.title, artist: track.artistName, status: 'healthy' });
      } else {
        // Stream failed probe
        let didRepair = false;
        if (autoRepair) {
          try {
            const matches = await searchJioSaavn(`${track.artistName} ${track.title}`, 3);
            for (const match of matches) {
              if (match.streamUrl && (await probeStream(match.streamUrl).catch(() => false))) {
                const candidateSourceId = `jiosaavn-${match.id}`;
                const conflict = await prisma.track.findUnique({
                  where: { sourceId: candidateSourceId },
                  select: { id: true },
                });
                await prisma.track.update({
                  where: { id: track.id },
                  data: {
                    streamUrl: match.streamUrl,
                    hasMeasuredStream: true,
                    duration: match.duration || track.duration,
                    qualityBitrate: match.bitrate || track.qualityBitrate,
                    source: 'JIOSAAVN',
                    ...(conflict && conflict.id !== track.id ? {} : { sourceId: candidateSourceId }),
                  },
                });
                repaired++;
                didRepair = true;
                results.push({ id: track.id, title: track.title, artist: track.artistName, status: 'repaired', newStreamUrl: match.streamUrl });
                break;
              }
            }
          } catch {
            // repair lookup failure is non-fatal
          }
        }

        if (!didRepair) {
          dead++;
          await prisma.track.update({ where: { id: track.id }, data: { hasMeasuredStream: false } });
          results.push({ id: track.id, title: track.title, artist: track.artistName, status: 'dead' });
        }
      }
    }

    await auditFromReq(req, 'stream.health_scan', { type: 'system', id: 'stream-health' }, undefined, {
      scanned: tracks.length,
      healthy,
      dead,
      repaired,
    });

    return {
      scanned: tracks.length,
      healthy,
      dead,
      repaired,
      results,
    };
  });
}


