/**
 * Public Archive & Albums Discovery API.
 *
 * Exposes real faceted catalog browsing (genres, release years, sources) and
 * aggregated album views grouped by (albumTitle, artistName).
 */
import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { prisma } from './db';
import { publicTracks } from './lib';
import { foldConsonants, latinToPersian, normalizeFa, skeleton } from './lib/search-core';

/** Truncate page arguments to integers before they reach Prisma take/skip. */
function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const parsed = Math.trunc(Number(raw) || fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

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

    const take = clampInt(q.limit, 30, 1, 100);
    const skip = clampInt(q.offset, 0, 0, Number.MAX_SAFE_INTEGER);

    // Never surface a quarantined row, and search with the same folded arms the
    // catalogue search uses — a plain `contains` misses Persian/Latin spellings.
    const where: Prisma.TrackWhereInput = { hiddenFromPublic: false };
    if (q.genre?.trim()) where.genre = { equals: q.genre.trim(), mode: 'insensitive' };
    if (q.source?.trim()) where.source = { equals: q.source.trim(), mode: 'insensitive' };
    if (q.year?.trim()) {
      const yr = Number(q.year);
      if (Number.isInteger(yr) && yr > 1900 && yr < 2100) where.releaseYear = yr;
    }
    const term = q.search?.trim() ?? '';
    const orderBy: Prisma.TrackOrderByWithRelationInput[] = q.sort === 'title'
      ? [{ title: 'asc' }, { createdAt: 'desc' }, { id: 'asc' }]
      : [{ createdAt: 'desc' }, { id: 'asc' }];

    // Match the same Persian, Finglish and word-fold tiers for IDs, totals and facets.
    // Rank in Postgres so even very broad searches transfer only a single page.
    const folded = foldConsonants(term);
    const arms: Prisma.Sql[] = [];
    if (term) {
      const words = [...new Set(term.split(/\s+/).map(foldConsonants).filter((s) => s.length >= 2))].slice(0, 6);
      const texts = new Set([normalizeFa(term), ...[skeleton(term), skeleton(latinToPersian(term))].filter((s) => s.length >= 3)]);
      texts.delete('');
      const pattern = `%${term}%`;
      arms.push(Prisma.sql`title ILIKE ${pattern}`, Prisma.sql`"artistName" ILIKE ${pattern}`, Prisma.sql`"albumTitle" ILIKE ${pattern}`,
        ...Array.from(texts, (s) => Prisma.sql`"searchText" LIKE ${`%${s}%`}`));
      where.OR = [
        { title: { contains: term, mode: 'insensitive' } }, { artistName: { contains: term, mode: 'insensitive' } },
        { albumTitle: { contains: term, mode: 'insensitive' } }, ...Array.from(texts, (contains) => ({ searchText: { contains } })),
      ];
      if (folded.length >= 2) {
        arms.push(Prisma.sql`"searchFold" LIKE ${`%${folded}%`}`);
        where.OR.push({ searchFold: { contains: folded } });
      }
      if (words.length > 1) {
        arms.push(Prisma.sql`(${Prisma.join(words.map((s) => Prisma.sql`"searchFold" LIKE ${`%${s}%`}`), ' AND ')})`);
        where.OR.push({ AND: words.map((contains) => ({ searchFold: { contains } })) });
      }
    }

    async function page() {
      if (!term) return prisma.track.findMany({ where, orderBy, take, skip });
      const pattern = `%${term}%`;
      const ids = await prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Track" WHERE NOT "hiddenFromPublic"
        ${q.genre?.trim() ? Prisma.sql`AND genre ILIKE ${q.genre.trim()}` : Prisma.empty}
        ${q.source?.trim() ? Prisma.sql`AND source ILIKE ${q.source.trim()}` : Prisma.empty}
        ${where.releaseYear ? Prisma.sql`AND "releaseYear" = ${where.releaseYear}` : Prisma.empty}
        AND (${Prisma.join(arms, ' OR ')})
        ORDER BY CASE
          WHEN lower("artistName") = lower(${term}) OR lower(title) = lower(${term}) THEN 6
          WHEN "artistName" ILIKE ${term + '%'} OR title ILIKE ${term + '%'} THEN 5
          WHEN "artistName" ILIKE ${pattern} OR title ILIKE ${pattern} THEN 4
          WHEN "albumTitle" ILIKE ${pattern} THEN 3
          WHEN ${folded.length >= 2} AND ("searchFold" LIKE ${'% ' + folded} OR "searchFold" LIKE ${folded + ' %'}) THEN 2
          ELSE 1 END DESC, ${q.sort === 'title' ? Prisma.sql`title ASC,` : Prisma.empty} "createdAt" DESC, id ASC
        LIMIT ${take} OFFSET ${skip}`;
      const rows = await prisma.track.findMany({ where: { hiddenFromPublic: false, id: { in: ids.map((r) => r.id) } } });
      const rank = new Map(ids.map(({ id }, i) => [id, i]));
      return rows.sort((x, y) => rank.get(x.id)! - rank.get(y.id)!);
    }
    const [ranked, total, genreGroups, yearGroups, sourceGroups] = await Promise.all([
      page(),
      prisma.track.count({ where }),
      prisma.track.groupBy({
        by: ['genre'],
        where: { ...where, genre: { not: null } },
        _count: { id: true },
        orderBy: { _count: { id: 'desc' } },
        take: 25,
      }),
      prisma.track.groupBy({
        by: ['releaseYear'],
        where: { ...where, releaseYear: { not: null } },
        _count: { id: true },
        orderBy: { releaseYear: 'desc' },
        take: 25,
      }),
      prisma.track.groupBy({
        by: ['source'],
        where: { ...where, source: undefined },
        _count: { id: true },
        orderBy: { _count: { id: 'desc' } },
      }),
    ]);

    return {
      tracks: publicTracks(ranked),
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
    const take = clampInt(q.limit, 30, 1, 100);
    const skip = clampInt(q.offset, 0, 0, Number.MAX_SAFE_INTEGER);

    const where: Prisma.TrackWhereInput = { albumTitle: { not: null }, hiddenFromPublic: false };
    const searchTerm = q.search?.trim() ?? '';
    if (searchTerm) {
      where.OR = [
        { albumTitle: { contains: searchTerm, mode: 'insensitive' } },
        { artistName: { contains: searchTerm, mode: 'insensitive' } },
      ];
    }

    // The client shows a count next to the shelf; it needs the real total, not the
    // length of the page it happened to request. The count uses the same filter
    // and the same (albumTitle, artistName) grouping as the page query below.
    const pattern = `%${searchTerm}%`;
    const totalRows = searchTerm
      ? await prisma.$queryRaw<Array<{ n: bigint }>>`
          SELECT count(*)::bigint AS n FROM (
            SELECT DISTINCT "albumTitle", "artistName" FROM "Track"
            WHERE "albumTitle" IS NOT NULL AND "hiddenFromPublic" = false
              AND ("albumTitle" ILIKE ${pattern} OR "artistName" ILIKE ${pattern})
          ) AS albums
        `
      : await prisma.$queryRaw<Array<{ n: bigint }>>`
          SELECT count(*)::bigint AS n FROM (
            SELECT DISTINCT "albumTitle", "artistName" FROM "Track"
            WHERE "albumTitle" IS NOT NULL AND "hiddenFromPublic" = false
          ) AS albums
        `;

    const grouped = await prisma.track.groupBy({
      by: ['albumTitle', 'artistName'],
      where,
      _count: { id: true },
      _max: { coverUrl: true, releaseYear: true, createdAt: true, artistId: true },
      _sum: { duration: true },
      orderBy: [{ _count: { id: 'desc' } }, { albumTitle: 'asc' }, { artistName: 'asc' }],
      take,
      skip,
    });

    const albums = grouped
      .filter((g): g is typeof g & { albumTitle: string } => Boolean(g.albumTitle))
      .map((g) => ({
        albumTitle: g.albumTitle,
        artistName: g.artistName,
        artistId: g._max.artistId ?? null,
        coverUrl: g._max.coverUrl ?? null,
        releaseYear: g._max.releaseYear ?? null,
        trackCount: g._count.id,
        totalDuration: g._sum.duration ?? 0,
      }));

    return { albums, total: Number(totalRows[0]?.n ?? albums.length), limit: take, offset: skip };
  });

  /** Single Album detail view: metadata + ordered tracks. */
  app.get('/api/v1/albums/detail', async (req, reply) => {
    const { title, artist } = (req.query ?? {}) as { title?: string; artist?: string };
    if (!title?.trim()) return reply.code(400).send({ error: 'پارامتر title لازم است.' });

    const where: Prisma.TrackWhereInput = {
      albumTitle: { equals: title.trim(), mode: 'insensitive' },
      // Hidden rows used to be fetched and then filtered in the response, so the
      // header's trackCount/totalDuration disagreed with the list itself.
      hiddenFromPublic: false,
      ...(artist?.trim() ? { artistName: { equals: artist.trim(), mode: 'insensitive' } } : {}),
    };

    const tracks = await prisma.track.findMany({
      where,
      orderBy: [{ discNumber: 'asc' }, { trackNumber: 'asc' }, { createdAt: 'asc' }, { title: 'asc' }],
      // An `equals` match on an album title is a user-supplied string, and a
      // single popular title (an unnamed compilation, "آهنگهای شاد") can match
      // thousands of rows: without a ceiling one request loaded them all.
      take: 500,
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
