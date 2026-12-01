/**
 * Public Archive & Albums Discovery API.
 *
 * Exposes real faceted catalog browsing (genres, release years, sources) and
 * aggregated album views grouped by (albumTitle, artistName).
 */
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from './db';
import { publicTracks } from './lib';
import { trackSearchArms } from './lib/search-core';

export async function registerArchiveRoutes(app: FastifyInstance) {
  /** Faceted archive catalog browser with genre, year, source, and text filters. */
  app.get('/api/v1/archive', async (req) => {
    const q = (req.query ?? {}) as {
      genre?: string;
      year?: string;
      source?: string;
      search?: string;
      sort?: string;
      limit?: string;
      offset?: string;
    };

    const take = Math.min(Math.max(Number(q.limit) || 30, 1), 100);
    const skip = Math.max(Number(q.offset) || 0, 0);

    // Never surface a quarantined row, and search with the same folded arms the
    // catalogue search uses — a plain `contains` misses Persian/Latin spellings.
    const where: Prisma.TrackWhereInput = { hiddenFromPublic: false };
    if (q.genre?.trim()) where.genre = { equals: q.genre.trim(), mode: 'insensitive' };
    if (q.source?.trim()) where.source = { equals: q.source.trim(), mode: 'insensitive' };
    if (q.year?.trim()) {
      const yr = Number(q.year);
      if (Number.isInteger(yr) && yr > 1900 && yr < 2100) where.releaseYear = yr;
    }
    if (q.search?.trim()) {
      const term = q.search.trim();
      where.OR = [
        ...trackSearchArms(term),
        { albumTitle: { contains: term, mode: 'insensitive' } },
      ];
    }

    const orderBy: Prisma.TrackOrderByWithRelationInput[] = q.sort === 'title'
      ? [{ title: 'asc' }, { createdAt: 'desc' }]
      : [{ createdAt: 'desc' }];

    const [tracks, total, genreGroups, yearGroups, sourceGroups] = await Promise.all([
      prisma.track.findMany({ where, orderBy, take, skip }),
      prisma.track.count({ where }),
      prisma.track.groupBy({
        by: ['genre'],
        where: { genre: { not: null } },
        _count: { id: true },
        orderBy: { _count: { id: 'desc' } },
        take: 25,
      }),
      prisma.track.groupBy({
        by: ['releaseYear'],
        where: { releaseYear: { not: null } },
        _count: { id: true },
        orderBy: { releaseYear: 'desc' },
        take: 25,
      }),
      prisma.track.groupBy({
        by: ['source'],
        _count: { id: true },
        orderBy: { _count: { id: 'desc' } },
      }),
    ]);

    return {
      tracks: publicTracks(tracks),
      total,
      limit: take,
      offset: skip,
      facets: {
        genres: genreGroups
          .filter((g): g is typeof g & { genre: string } => Boolean(g.genre))
          .map((g) => ({ name: g.genre, count: g._count.id })),
        years: yearGroups
          .filter((y): y is typeof y & { releaseYear: number } => typeof y.releaseYear === 'number')
          .map((y) => ({ year: y.releaseYear, count: y._count.id })),
        sources: sourceGroups.map((s) => ({ source: s.source, count: s._count.id })),
      },
    };
  });

  /** Aggregated Albums Directory grouped by (albumTitle, artistName). */
  app.get('/api/v1/albums', async (req) => {
    const q = (req.query ?? {}) as { search?: string; limit?: string; offset?: string };
    const take = Math.min(Math.max(Number(q.limit) || 30, 1), 100);
    const skip = Math.max(Number(q.offset) || 0, 0);

    const where: Prisma.TrackWhereInput = { albumTitle: { not: null } };
    if (q.search?.trim()) {
      const term = q.search.trim();
      where.OR = [
        { albumTitle: { contains: term, mode: 'insensitive' } },
        { artistName: { contains: term, mode: 'insensitive' } },
      ];
    }

    const grouped = await prisma.track.groupBy({
      by: ['albumTitle', 'artistName', 'artistId'],
      where,
      _count: { id: true },
      _max: { coverUrl: true, releaseYear: true, createdAt: true },
      _sum: { duration: true },
      orderBy: { _count: { id: 'desc' } },
      take,
      skip,
    });

    const albums = grouped
      .filter((g): g is typeof g & { albumTitle: string } => Boolean(g.albumTitle))
      .map((g) => ({
        albumTitle: g.albumTitle,
        artistName: g.artistName,
        artistId: g.artistId,
        coverUrl: g._max.coverUrl ?? null,
        releaseYear: g._max.releaseYear ?? null,
        trackCount: g._count.id,
        totalDuration: g._sum.duration ?? 0,
      }));

    return { albums, limit: take, offset: skip };
  });

  /** Single Album detail view: metadata + ordered tracks. */
  app.get('/api/v1/albums/detail', async (req, reply) => {
    const { title, artist } = (req.query ?? {}) as { title?: string; artist?: string };
    if (!title?.trim()) return reply.code(400).send({ error: 'پارامتر title لازم است.' });

    const where: Prisma.TrackWhereInput = {
      albumTitle: { equals: title.trim(), mode: 'insensitive' },
      ...(artist?.trim() ? { artistName: { equals: artist.trim(), mode: 'insensitive' } } : {}),
    };

    const tracks = await prisma.track.findMany({
      where,
      orderBy: [{ discNumber: 'asc' }, { trackNumber: 'asc' }, { createdAt: 'asc' }, { title: 'asc' }],
    });

    if (tracks.length === 0) return reply.code(404).send({ error: 'آلبوم یافت نشد.' });

    const first = tracks[0]!;
    const totalDuration = tracks.reduce((sum, t) => sum + (t.duration || 0), 0);

    return {
      album: {
        albumTitle: first.albumTitle ?? title.trim(),
        artistName: first.artistName,
        artistId: first.artistId,
        coverUrl: tracks.find((t) => t.coverUrl)?.coverUrl ?? null,
        releaseYear: tracks.find((t) => t.releaseYear)?.releaseYear ?? null,
        genre: tracks.find((t) => t.genre)?.genre ?? null,
        trackCount: tracks.length,
        totalDuration,
      },
      tracks: publicTracks(tracks),
    };
  });
}
