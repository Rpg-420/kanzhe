/**
 * Admin editing routes: catalogue search for the edit screens, playlist item
 * management and taxonomy suggestions for genre/album rename.
 *
 * Every route checks the tracks ACL module in its own handler. Search here is
 * admin-wide: hidden rows are included so quarantined or delisted tracks remain
 * editable, and filters/pagination run in Postgres instead of over one page.
 */
import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { prisma } from './db';
import { requirePermission } from './acl';
import { auditFromReq, paginationLimit, paginationOffset } from './audit';
import { normalizeFa, rankSearchResults, trackSearchArms, wordFoldArm } from './lib/search-core';
import { normalizePersianName } from './persian-identity';

const ADMIN_TRACK_SELECT = {
  id: true,
  slug: true,
  title: true,
  artistName: true,
  artistId: true,
  coverUrl: true,
  streamUrl: true,
  duration: true,
  qualityBitrate: true,
  source: true,
  albumTitle: true,
  genre: true,
  releaseYear: true,
  isFeatured: true,
  syncedLyrics: true,
  isrc: true,
  gainDb: true,
  peak: true,
  hiddenFromPublic: true,
  hiddenReason: true,
  createdAt: true,
} as const;

interface FacetCache {
  at: number;
  sources: string[];
  genres: string[];
}
let facetCache: FacetCache | null = null;
const FACET_TTL_MS = 60_000;

function playlistLockId(id: string): number {
  return [...`playlist-items:${id}`].reduce((hash, ch) => (hash * 31 + ch.charCodeAt(0)) | 0, 0);
}

export async function registerAdminEditingRoutes(app: FastifyInstance): Promise<void> {
  /**
   * Admin track search: includes hidden rows, server-side source/genre/featured
   * filters, Persian-aware search and real pagination.
   */
  app.get('/api/v1/admin/tracks', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const query = (req.query ?? {}) as {
      q?: string; source?: string; genre?: string; featured?: string; hidden?: string;
      limit?: string; offset?: string;
    };
    const take = paginationLimit(query.limit, 50, 100);
    const skip = paginationOffset(query.offset);
    const raw = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : '';
    const source = typeof query.source === 'string' ? query.source.trim().slice(0, 64) : '';
    const genre = typeof query.genre === 'string' ? query.genre.trim().slice(0, 80) : '';
    const base: Prisma.TrackWhereInput = {};
    if (source) base.source = source;
    if (genre) base.genre = genre;
    if (query.featured === 'yes') base.isFeatured = true;
    else if (query.featured === 'no') base.isFeatured = false;
    if (query.hidden === 'only') base.hiddenFromPublic = true;
    else if (query.hidden === 'visible') base.hiddenFromPublic = false;

    const pageFor = async (extra?: Prisma.TrackWhereInput) => {
      const where: Prisma.TrackWhereInput = extra ? { AND: [base, extra] } : base;
      const [total, rows] = await Promise.all([
        prisma.track.count({ where }),
        prisma.track.findMany({
          where,
          select: ADMIN_TRACK_SELECT,
          orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
          take,
          skip,
        }),
      ]);
      return { total, rows };
    };

    let result = raw ? await pageFor({ OR: trackSearchArms(raw, 'strict') }) : await pageFor();
    if (raw && result.total === 0) {
      result = await pageFor({ OR: trackSearchArms(raw, 'loose') });
    }
    if (raw && result.total === 0) {
      const wordArm = wordFoldArm(raw);
      if (wordArm) result = await pageFor({ OR: [wordArm] });
    }
    const tracks = raw && result.rows.length > 1 ? rankSearchResults(result.rows, raw) : result.rows;
    return { tracks, total: result.total, limit: take, offset: skip };
  });

  /** Distinct source/genre values for the admin filter selects (cached 60s). */
  app.get('/api/v1/admin/tracks/facets', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    if (facetCache && Date.now() - facetCache.at < FACET_TTL_MS) {
      return { sources: facetCache.sources, genres: facetCache.genres };
    }
    const [sourceRows, genreRows] = await Promise.all([
      prisma.$queryRaw<Array<{ value: string }>>`
        SELECT DISTINCT "source" AS value FROM "Track"
        WHERE "source" IS NOT NULL AND "source" <> ''
        ORDER BY "source" ASC LIMIT 200
      `,
      prisma.$queryRaw<Array<{ value: string }>>`
        SELECT DISTINCT "genre" AS value FROM "Track"
        WHERE "genre" IS NOT NULL AND "genre" <> ''
        ORDER BY "genre" ASC LIMIT 300
      `,
    ]);
    const sources = sourceRows.map((row) => row.value);
    const genres = genreRows.map((row) => row.value);
    facetCache = { at: Date.now(), sources, genres };
    return { sources, genres };
  });

  /**
   * Admin artist listing: every artist, including profiles whose tracks are all
   * hidden and profiles with no tracks yet. Supports Persian name and alias search.
   */
  app.get('/api/v1/admin/artists', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const query = (req.query ?? {}) as { q?: string; limit?: string; offset?: string };
    const take = paginationLimit(query.limit, 100, 100);
    const skip = paginationOffset(query.offset);
    const raw = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : '';
    const where: Prisma.ArtistWhereInput = raw
      ? {
          OR: [
            { name: { contains: raw, mode: 'insensitive' } },
            { name: { contains: normalizeFa(raw) } },
            { slug: { contains: raw, mode: 'insensitive' } },
            { aliases: { some: { alias: { contains: raw, mode: 'insensitive' } } } },
            { aliases: { some: { normalized: { contains: normalizePersianName(raw) } } } },
          ],
        }
      : {};
    const [artists, total] = await Promise.all([
      prisma.artist.findMany({
        where,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take,
        skip,
        select: {
          id: true,
          name: true,
          slug: true,
          avatarUrl: true,
          bio: true,
          bannerUrl: true,
          verified: true,
          _count: { select: { tracks: true, follows: true, aliases: true } },
        },
      }),
      prisma.artist.count({ where }),
    ]);
    return { artists, total, limit: take, offset: skip };
  });

  /** Items of one playlist, ordered as the public page renders them. */
  app.get('/api/v1/admin/playlists/:id/items', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const playlist = await prisma.playlist.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        isAuto: true,
        isPublic: true,
        _count: { select: { items: true } },
      },
    });
    if (!playlist) return reply.code(404).send({ error: 'پلی‌لیست پیدا نشد.' });
    const items = await prisma.playlistItem.findMany({
      where: { playlistId: id },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      take: 1000,
      select: {
        id: true,
        position: true,
        track: {
          select: {
            id: true,
            title: true,
            artistName: true,
            coverUrl: true,
            duration: true,
            hiddenFromPublic: true,
            source: true,
          },
        },
      },
    });
    return {
      playlist: {
        id: playlist.id,
        title: playlist.title,
        isAuto: playlist.isAuto,
        isPublic: playlist.isPublic,
        itemCount: playlist._count.items,
      },
      items,
      total: playlist._count.items,
    };
  });

  /** Append a track to a playlist (idempotent when it is already present). */
  app.post('/api/v1/admin/playlists/:id/items', async (req, reply) => {
    const admin = await requirePermission(req, 'tracks', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { trackId?: unknown };
    if (typeof body.trackId !== 'string' || !body.trackId.trim() || body.trackId.length > 64) {
      return reply.code(400).send({ error: 'شناسهٔ ترک معتبر نیست.' });
    }
    const trackId = body.trackId.trim();
    const playlist = await prisma.playlist.findUnique({ where: { id }, select: { id: true } });
    if (!playlist) return reply.code(404).send({ error: 'پلی‌لیست پیدا نشد.' });
    const track = await prisma.track.findUnique({ where: { id: trackId }, select: { id: true, title: true } });
    if (!track) return reply.code(404).send({ error: 'ترک پیدا نشد.' });

    const lockId = playlistLockId(id);
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockId})`;
      const existing = await tx.playlistItem.findUnique({
        where: { playlistId_trackId: { playlistId: id, trackId } },
        select: { id: true },
      });
      if (existing) return { itemId: existing.id, added: false };
      const last = await tx.playlistItem.aggregate({ where: { playlistId: id }, _max: { position: true } });
      const position = (last._max.position ?? -1) + 1;
      const item = await tx.playlistItem.create({
        data: { playlistId: id, trackId, position },
        select: { id: true },
      });
      return { itemId: item.id, added: true };
    });
    if (outcome.added) {
      await auditFromReq(req, 'playlist.item.add', { type: 'playlist', id }, undefined, {
        itemId: outcome.itemId,
        trackId,
        trackTitle: track.title,
      });
    }
    return { ok: true, added: outcome.added, itemId: outcome.itemId };
  });

  /** Remove one item from a playlist. */
  app.delete('/api/v1/admin/playlists/:id/items/:itemId', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id, itemId } = req.params as { id: string; itemId: string };
    const existing = await prisma.playlistItem.findFirst({
      where: { id: itemId, playlistId: id },
      select: { id: true, trackId: true, position: true },
    });
    if (!existing) return reply.code(404).send({ error: 'آیتم پلی‌لیست پیدا نشد.' });
    await prisma.playlistItem.delete({ where: { id: itemId } });
    await auditFromReq(req, 'playlist.item.remove', { type: 'playlist', id }, existing, { itemId });
    return { ok: true, deleted: itemId };
  });

  /** Reorder a playlist: body must be a full permutation of its current item ids. */
  app.post('/api/v1/admin/playlists/:id/items/reorder', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { itemIds?: unknown };
    const current = await prisma.playlistItem.findMany({
      where: { playlistId: id },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (current.length === 0) return reply.code(404).send({ error: 'پلی‌لیست پیدا نشد یا ترکی ندارد.' });
    const currentIds = current.map((item) => item.id);
    const itemIds = body.itemIds;
    if (
      !Array.isArray(itemIds)
      || itemIds.length !== currentIds.length
      || new Set(itemIds).size !== currentIds.length
      || !itemIds.every((itemId) => typeof itemId === 'string' && currentIds.includes(itemId))
    ) {
      return reply.code(400).send({ error: 'فهرست باید جایگشت کامل آیتم‌های فعلی باشد.' });
    }
    const order = itemIds as string[];
    await prisma.$transaction(
      order.map((itemId, position) => prisma.playlistItem.update({ where: { id: itemId }, data: { position } })),
    );
    await auditFromReq(req, 'playlist.items.reorder', { type: 'playlist', id }, { count: currentIds.length }, {
      itemIds: order,
    });
    return { ok: true };
  });

  /** Distinct genre or album values with track counts, for rename suggestions. */
  app.get('/api/v1/admin/taxonomy', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const query = (req.query ?? {}) as { field?: string; q?: string };
    const field = query.field;
    if (field !== 'genre' && field !== 'album') {
      return reply.code(400).send({ error: 'نوع فیلد باید genre یا album باشد.' });
    }
    const raw = typeof query.q === 'string' ? query.q.trim().slice(0, 160) : '';
    const rows = field === 'genre'
      ? await prisma.$queryRaw<Array<{ value: string; tracks: number }>>`
          SELECT "genre" AS value, count(*)::int AS tracks FROM "Track"
          WHERE "genre" IS NOT NULL AND "genre" <> ''
          ${raw ? Prisma.sql`AND "genre" ILIKE ${'%' + raw + '%'}` : Prisma.empty}
          GROUP BY "genre" ORDER BY tracks DESC, value ASC LIMIT 200
        `
      : await prisma.$queryRaw<Array<{ value: string; tracks: number }>>`
          SELECT "albumTitle" AS value, count(*)::int AS tracks FROM "Track"
          WHERE "albumTitle" IS NOT NULL AND "albumTitle" <> ''
          ${raw ? Prisma.sql`AND "albumTitle" ILIKE ${'%' + raw + '%'}` : Prisma.empty}
          GROUP BY "albumTitle" ORDER BY tracks DESC, value ASC LIMIT 200
        `;
    return {
      field,
      values: rows.map((row) => ({ value: row.value, tracks: Number(row.tracks) || 0 })),
    };
  });
}
