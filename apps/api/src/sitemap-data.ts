/**
 * Sitemap data feed.
 *
 * The public catalogue list (/api/v1/tracks) sorts by isFeatured/createdAt and
 * warms the resolver queue for every row it returns, so walking 584k tracks
 * through it was both slow (deep offsets re-sort the table) and noisy. This
 * endpoint is the read-only, minimal-column feed the web sitemap routes walk:
 * keyset-friendly `ORDER BY id` with an indexed skip, only the slug and
 * timestamp a sitemap needs, and a cached total so the sitemap index can size
 * its child files without recounting half a million rows on every request.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';

export const SITEMAP_PAGE_MAX = 5000;
export const SITEMAP_KINDS = ['tracks', 'artists', 'playlists', 'summary'] as const;
export type SitemapKind = (typeof SITEMAP_KINDS)[number];

/** Number of URLs per child sitemap file. */
export const SITEMAP_CHUNK_SIZE = 10_000;

const COUNT_TTL_MS = 5 * 60 * 1000;
const countCache = new Map<string, { value: number; at: number }>();

function cachedCount(key: string): number | undefined {
  const hit = countCache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > COUNT_TTL_MS) {
    countCache.delete(key);
    return undefined;
  }
  return hit.value;
}

function rememberCount(key: string, value: number): number {
  countCache.set(key, { value, at: Date.now() });
  return value;
}

/** Clear the count cache (tests). */
export function resetSitemapCountCache(): void {
  countCache.clear();
}

async function totals(): Promise<{ tracks: number; artists: number; playlists: number }> {
  const [tracks, artists, playlists] = await Promise.all([
    cachedCount('tracks') ?? prisma.track.count({ where: { hiddenFromPublic: false } }).then((n) => rememberCount('tracks', n)),
    cachedCount('artists') ?? prisma.artist.count({ where: { tracks: { some: { hiddenFromPublic: false } } } }).then((n) => rememberCount('artists', n)),
    cachedCount('playlists') ?? prisma.playlist.count({ where: { isPublic: true } }).then((n) => rememberCount('playlists', n)),
  ]);
  return { tracks, artists, playlists };
}

export function chunkCount(total: number, chunkSize = SITEMAP_CHUNK_SIZE): number {
  if (total <= 0) return 0;
  return Math.ceil(total / chunkSize);
}

export interface SitemapSummary {
  tracks: number;
  artists: number;
  playlists: number;
  staticPages: number;
  chunkSize: number;
  chunks: { tracks: number; artists: number; playlists: number };
}

export const SITEMAP_STATIC_PAGES = 6;

export async function sitemapSummary(): Promise<SitemapSummary> {
  const { tracks, artists, playlists } = await totals();
  return {
    tracks,
    artists,
    playlists,
    staticPages: SITEMAP_STATIC_PAGES,
    chunkSize: SITEMAP_CHUNK_SIZE,
    chunks: {
      tracks: chunkCount(tracks),
      artists: chunkCount(artists),
      playlists: chunkCount(playlists),
    },
  };
}

export function clampSitemapLimit(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return SITEMAP_PAGE_MAX;
  return Math.min(Math.floor(n), SITEMAP_PAGE_MAX);
}

export function clampSitemapOffset(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

export async function sitemapRows(
  kind: Exclude<SitemapKind, 'summary'>,
  offset: number,
  limit: number,
): Promise<{ items: Array<{ id: string; slug?: string; updatedAt?: string }>; total: number }> {
  if (kind === 'tracks') {
    const [rows, total] = await Promise.all([
      prisma.track.findMany({
        where: { hiddenFromPublic: false },
        select: { id: true, slug: true, createdAt: true },
        orderBy: { id: 'asc' },
        skip: offset,
        take: limit,
      }),
      cachedCount('tracks') ?? prisma.track.count({ where: { hiddenFromPublic: false } }).then((n) => rememberCount('tracks', n)),
    ]);
    return {
      // Track has no updatedAt column; createdAt is the closest real timestamp.
      items: rows.map((r) => ({ id: r.id, slug: r.slug, updatedAt: r.createdAt.toISOString() })),
      total,
    };
  }
  if (kind === 'artists') {
    const where = { tracks: { some: { hiddenFromPublic: false } } };
    const [rows, total] = await Promise.all([
      prisma.artist.findMany({
        where,
        select: { id: true, slug: true },
        orderBy: { id: 'asc' },
        skip: offset,
        take: limit,
      }),
      cachedCount('artists') ?? prisma.artist.count({ where }).then((n) => rememberCount('artists', n)),
    ]);
    return { items: rows.map((r) => ({ id: r.id, slug: r.slug })), total };
  }
  const [rows, total] = await Promise.all([
    prisma.playlist.findMany({
      where: { isPublic: true },
      select: { id: true, updatedAt: true },
      orderBy: { id: 'asc' },
      skip: offset,
      take: limit,
    }),
    cachedCount('playlists') ?? prisma.playlist.count({ where: { isPublic: true } }).then((n) => rememberCount('playlists', n)),
  ]);
  return { items: rows.map((r) => ({ id: r.id, updatedAt: r.updatedAt.toISOString() })), total };
}

export function registerSitemapDataRoutes(app: FastifyInstance): void {
  app.get('/api/v1/sitemap-data', {
    schema: {
      querystring: {
        type: 'object',
        required: ['kind'],
        properties: {
          kind: { type: 'string', enum: [...SITEMAP_KINDS] },
          offset: { type: 'integer', minimum: 0 },
          limit: { type: 'integer', minimum: 1, maximum: SITEMAP_PAGE_MAX },
        },
      },
    },
  }, async (req, reply) => {
    const { kind, offset, limit } = (req.query ?? {}) as { kind?: string; offset?: string | number; limit?: string | number };
    try {
      if (kind === 'summary') {
        return { kind, summary: await sitemapSummary() };
      }
      const k = kind as Exclude<SitemapKind, 'summary'>;
      const rows = await sitemapRows(k, clampSitemapOffset(offset), clampSitemapLimit(limit));
      return { kind: k, total: rows.total, offset: clampSitemapOffset(offset), limit: clampSitemapLimit(limit), items: rows.items };
    } catch {
      return reply.code(503).send({ error: 'database unavailable' });
    }
  });
}
