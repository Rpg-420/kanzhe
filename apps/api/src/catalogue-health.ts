/**
 * Catalogue health: the numbers an operator actually needs, and the repairs.
 *
 * Everything here existed as a manual one-off (run a crawl, open psql, curl the
 * warm endpoint) spread across the panel. With ~18k tracks the real question is
 * not "does search work" but "how much of this catalogue can actually be played
 * and read" — so this module answers that in one query set and exposes the three
 * cheap repairs behind buttons.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { resolveAndMirrorCover } from './covers';
import { enqueueWarm } from './warm-queue';
import { safeFetch } from './lib/safe-fetch';

export interface CatalogueHealth {
  total: number;
  persianTitles: number;
  noLyrics: number;
  noCover: number;
  /** Rows whose stream was never verified playable (hasMeasuredStream=false). */
  unverifiedStream: number;
  resolverRows: number;
  resolverUnverified: number;
  addedLast24h: number;
  topSources: Array<{ source: string; count: number }>;
}

const RESOLVER_PREFIX = '/api/v1/discover/';

export async function catalogueAssistantGaps(): Promise<{ noCover: number; unverifiedStream: number }> {
  const [noCover, unverifiedStream] = await Promise.all([
    prisma.track.count({ where: { hiddenFromPublic: false, OR: [{ coverUrl: null }, { coverUrl: '/icon.svg' }] } }),
    prisma.track.count({ where: { hiddenFromPublic: false, hasMeasuredStream: false } }),
  ]);
  return { noCover, unverifiedStream };
}

export async function catalogueHealth(): Promise<CatalogueHealth> {
  const [
    total,
    persianTitles,
    noLyrics,
    noCover,
    unverifiedStream,
    resolverRows,
    resolverUnverified,
    addedLast24h,
    bySource,
  ] = await Promise.all([
    prisma.track.count({ where: { hiddenFromPublic: false } }),
    // Prisma has no regex filter; Postgres does, so the Persian-title share is a
    // single raw count instead of walking 18k rows.
    prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*)::bigint AS count FROM "Track"
      WHERE "hiddenFromPublic" = false AND title ~ '[\u0600-\u06FF]'
    `.then((rows) => Number(rows[0]?.count ?? 0)).catch(() => 0),
    prisma.track.count({ where: { hiddenFromPublic: false, syncedLyrics: null } }),
    prisma.track.count({ where: { hiddenFromPublic: false, OR: [{ coverUrl: null }, { coverUrl: '/icon.svg' }] } }),
    prisma.track.count({ where: { hiddenFromPublic: false, hasMeasuredStream: false } }),
    prisma.track.count({ where: { hiddenFromPublic: false, streamUrl: { startsWith: RESOLVER_PREFIX } } }),
    prisma.track.count({ where: { hiddenFromPublic: false, hasMeasuredStream: false, streamUrl: { startsWith: RESOLVER_PREFIX } } }),
    prisma.track.count({ where: { hiddenFromPublic: false, createdAt: { gte: new Date(Date.now() - 86_400_000) } } }),
    // Quarantined rows are not part of the public catalogue: counting them
    // made a source look bigger than what a listener can actually hear.
    prisma.track.groupBy({ by: ['source'], where: { hiddenFromPublic: false }, _count: { source: true }, orderBy: { _count: { source: 'desc' } }, take: 8 }),
  ]);

  return {
    total,
    persianTitles,
    noLyrics,
    noCover,
    unverifiedStream,
    resolverRows,
    resolverUnverified,
    addedLast24h,
    topSources: bySource.map((row) => ({ source: row.source, count: row._count.source })),
  };
}

/**
 * Fill missing covers, best source first.
 *
 * The obvious one — Apple's search API — answers `resultCount: 0` for exactly the
 * rows that need help: Persian catalogue entries are transliterated («hasood
 * farhad»), and Apple has no such records. So the chain is:
 *   1. a YouTube thumbnail, when the row is a resolver/YouTube import (the video
 *      id is already in our own stream URL);
 *   2. `og:image` of the row's own source page, for the Persian sites;
 *   3. Apple's search, for anything with Latin metadata.
 * Every hit is mirrored into our storage, so a card never hotlinks a third party.
 */
export async function backfillCovers(opts: { limit?: number } = {}): Promise<{ scanned: number; filled: number; missed: number; bySource: Record<string, number> }> {
  const limit = Math.max(1, Math.min(Number(opts.limit) || 25, 120));
  const rows = await prisma.track.findMany({
    where: { hiddenFromPublic: false, OR: [{ coverUrl: null }, { coverUrl: '/icon.svg' }] },
    select: { id: true, title: true, artistName: true, streamUrl: true, sourceUrl: true },
    orderBy: [{ coverCheckedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'desc' }],
    take: limit,
  });
  // Advance the cursor even when nothing was found: an unfixable row retried every
  // run blocks every older row behind it.
  if (rows.length > 0) {
    await prisma.track
      .updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { coverCheckedAt: new Date() } })
      .catch(() => undefined);
  }

  const bySource = { youtube: 0, ogImage: 0, itunes: 0 };
  let filled = 0;

  const mirror = async (url: string | null, row: { id: string; title: string; artistName: string }) => {
    if (!url) return false;
    const mirrored = await resolveAndMirrorCover(url, row.artistName, row.title, 6000).catch(() => null);
    if (!mirrored) return false;
    try {
      await prisma.track.update({ where: { id: row.id }, data: { coverUrl: mirrored } });
      return true;
    } catch {
      return false;
    }
  };

  for (const row of rows) {
    // 1) YouTube thumbnail from our own resolver URL.
    const ytId = /\/yt-stream\/([A-Za-z0-9_-]{11})/.exec(row.streamUrl)?.[1];
    if (ytId) {
      if (await mirror(`https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`, row)) {
        bySource.youtube += 1;
        filled += 1;
        continue;
      }
    }

    // 2) The source page's og:image.
    if (row.sourceUrl && /^https?:\/\//i.test(row.sourceUrl)) {
      try {
        const page = await safeFetch(row.sourceUrl, { signal: AbortSignal.timeout(10_000) });
        if (page.ok) {
          const html = (await page.text()).slice(0, 400_000);
          const og = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1]
            ?? /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(html)?.[1];
          if (og && (await mirror(og, row))) {
            bySource.ogImage += 1;
            filled += 1;
            continue;
          }
        }
      } catch { /* fall through to Apple */ }
    }

    // 3) Apple search, for Latin metadata.
    try {
      const term = `${row.artistName} ${row.title}`.trim();
      const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=1`;
      const res = await safeFetch(url, { signal: AbortSignal.timeout(10_000) });
      if (res.ok) {
        const data = (await res.json()) as { results?: Array<{ artworkUrl100?: string }> };
        const art = data.results?.[0]?.artworkUrl100;
        if (art) {
          const big = art.replace(/\/\d+x\d+bb\./, '/600x600bb.');
          if (await mirror(big, row)) {
            bySource.itunes += 1;
            filled += 1;
          }
        }
      }
    } catch { /* one dead lookup must not stop the pass */ }
  }

  return { scanned: rows.length, filled, missed: rows.length - filled, bySource };
}

/** Queue resolver-backed tracks for a warm resolve (first play stops being a spinner). */
export async function warmResolverTracks(opts: { limit?: number } = {}): Promise<{ queued: number }> {
  const limit = Math.max(1, Math.min(Number(opts.limit) || 50, 400));
  const rows = await prisma.track.findMany({
    where: { hiddenFromPublic: false, hasMeasuredStream: false, streamUrl: { startsWith: RESOLVER_PREFIX } },
    select: { id: true, streamUrl: true },
    orderBy: [{ warmCheckedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'desc' }],
    take: limit,
  });
  if (rows.length > 0) {
    await prisma.track
      .updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { warmCheckedAt: new Date() } })
      .catch(() => undefined);
  }
  for (const row of rows) enqueueWarm(row.streamUrl);
  return { queued: rows.length };
}

export async function registerCatalogueRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/admin/catalogue/health', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { ok: true, health: await catalogueHealth() };
  });

  app.post('/api/v1/admin/catalogue/action', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { action, limit } = (req.body ?? {}) as { action?: string; limit?: number };
    if (action === 'lyrics') {
      const { backfillLyrics } = await import('./lyrics-backfill');
      const r = await backfillLyrics({ limit });
      return { ok: true, result: r };
    }
    if (action === 'covers') {
      const r = await backfillCovers({ limit });
      return { ok: true, result: r };
    }
    if (action === 'warm') {
      const r = await warmResolverTracks({ limit });
      return { ok: true, result: r };
    }
    return reply.code(400).send({ error: 'action باید lyrics یا covers یا warm باشد' });
  });
}
