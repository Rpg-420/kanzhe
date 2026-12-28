import { NextResponse } from 'next/server';
import {
  CHUNK_SIZE,
  PAGE_SIZE,
  STATIC_PAGES,
  artistUrl,
  fetchSitemapJson,
  parseSitemapFile,
  playlistUrl,
  trackUrl,
  urlEntry,
  urlsetXml,
  type SitemapKind,
  type SitemapRow,
} from '../../sitemap-utils';

/**
 * /sitemaps/<static|artists-N|playlists-N|tracks-N>.xml - one URL set.
 *
 * Each child covers at most CHUNK_SIZE URLs, fetched from the sitemap-data
 * feed in PAGE_SIZE pages. Response is cached for an hour; a failed page
 * answers 503 so crawlers retry instead of indexing a truncated file.
 */
export const revalidate = 3600;

const KIND_PATH: Record<SitemapKind, string> = {
  tracks: '/api/v1/sitemap-data?kind=tracks',
  artists: '/api/v1/sitemap-data?kind=artists',
  playlists: '/api/v1/sitemap-data?kind=playlists',
};

const CHANGEFREQ: Record<SitemapKind, string> = {
  tracks: 'weekly',
  artists: 'weekly',
  playlists: 'weekly',
};

const PRIORITY: Record<SitemapKind, number> = {
  tracks: 0.7,
  artists: 0.75,
  playlists: 0.65,
};

export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  const parsed = parseSitemapFile(file);
  if (!parsed) {
    return new NextResponse('Not Found', { status: 404 });
  }
  const xmlHeaders = {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
  };

  if (parsed.kind === 'static') {
    const entries = STATIC_PAGES.map((page) =>
      urlEntry(page.url, {
        lastmod: new Date().toISOString(),
        changefreq: page.changeFrequency,
        priority: page.priority,
      }),
    );
    return new NextResponse(urlsetXml(entries), { headers: xmlHeaders });
  }

  const kind = parsed.kind;
  const base = parsed.chunk * CHUNK_SIZE;
  const pages = Math.ceil(CHUNK_SIZE / PAGE_SIZE);
  const offsets = Array.from({ length: pages }, (_, i) => base + i * PAGE_SIZE);
  const results = await Promise.all(
    offsets.map((offset) =>
      fetchSitemapJson<{ items?: SitemapRow[] }>(`${KIND_PATH[kind]}&offset=${offset}&limit=${PAGE_SIZE}`, 3600),
    ),
  );
  if (results.some((r) => r === null)) {
    return new NextResponse('sitemap source unavailable', { status: 503 });
  }

  const rows: SitemapRow[] = [];
  for (const result of results) {
    const items = result?.items ?? [];
    rows.push(...items);
    if (items.length < PAGE_SIZE) break;
  }

  const entries = rows.map((row) => {
    const loc = kind === 'tracks' ? trackUrl(row) : kind === 'artists' ? artistUrl(row) : playlistUrl(row);
    return urlEntry(loc, {
      lastmod: row.updatedAt,
      changefreq: CHANGEFREQ[kind],
      priority: PRIORITY[kind],
    });
  });
  return new NextResponse(urlsetXml(entries), { headers: xmlHeaders });
}
