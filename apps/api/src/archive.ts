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
import { foldConsonants, trackSearchArms, wordFoldArm } from './lib/search-core';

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
    if (q.search?.trim()) {
      const term = q.search.trim();
      const wordArm = wordFoldArm(term);
      where.OR = [
        ...trackSearchArms(term),
        ...(wordArm ? [wordArm] : []),
        { albumTitle: { contains: term, mode: 'insensitive' } },
      ];
    }

    const orderBy: Prisma.TrackOrderByWithRelationInput[] = q.sort === 'title'
      ? [{ title: 'asc' }, { createdAt: 'desc' }]
      : [{ createdAt: 'desc' }];

    /**
     * Relevance for one row against the typed term.
     *
     * The consonant-fold arm is deliberately permissive ("mn" matches 2k rows), so
     * newest-first would bury "Moein" under unrelated tracks. Exact and prefix hits
     * on the artist or the title score highest, plain substrings lower.
     */
    const scoreRow = (row: { title: string; artistName: string }): number => {
      const term = (q.search ?? '').trim().toLowerCase();
      if (!term) return 0;
      const title = row.title.toLowerCase();
      const artist = row.artistName.toLowerCase();
      let score = 0;

      // Literal hits first — they are the ones a listener meant.
      if (artist === term) score += 60;
      else if (artist.startsWith(term)) score += 45;
      else if (artist.includes(term)) score += 30;
      if (title === term) score += 55;
      else if (title.startsWith(term)) score += 35;
      else if (title.includes(term)) score += 20;

      // Then the cross-script fold: a Persian query never matches the Latin
      // spelling literally, but "معین" and "Moein" fold to the same "mn".
      const termFold = foldConsonants(term);
      if (termFold.length >= 2) {
        const artistFold = foldConsonants(row.artistName);
        const titleFold = foldConsonants(row.title);
        if (artistFold === termFold) score += 50;
        else if (artistFold.startsWith(termFold)) score += 35;
        else if (artistFold.includes(termFold)) score += 25;
        if (titleFold === termFold) score += 45;
        else if (titleFold.startsWith(termFold)) score += 28;
      }
      return score;
    };

    // A search ranks a *candidate window*, not just the five rows the page needs:
    // the fold arm is broad, so the relevant rows are scattered through the result
    // set and would never reach page one if we only ranked what we fetched.
    // Rank a stable superset (the first skip+take results), then slice the
    // requested page. Applying skip *before* ranking made adjacent pages overlap
    // or drop rows because each page ranked a different window.
    const searching = Boolean(q.search?.trim());
    const candidateTake = searching ? Math.min(2000, Math.max((skip + take) * 8, 400)) : take;

    const [tracks, total, genreGroups, yearGroups, sourceGroups] = await Promise.all([
      prisma.track.findMany({ where, orderBy, take: candidateTake, skip: searching ? 0 : skip }),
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
        _count: { id: true },
        orderBy: { _count: { id: 'desc' } },
      }),
    ]);

    // Rank the page (not the whole result set — that stays a count): relevance
    // first, then the order the query already produced.
    const ranked = searching
      ? [...tracks].sort((a, b) => scoreRow(b) - scoreRow(a)).slice(skip, skip + take)
      : tracks;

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
      orderBy: { _count: { id: 'desc' } },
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
