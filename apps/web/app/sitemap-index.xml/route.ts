import { NextResponse } from 'next/server';
import {
  fetchSitemapJson,
  sitemapFileUrl,
  sitemapIndexXml,
  summaryToFiles,
  type SitemapSummary,
} from '../sitemap-utils';

/**
 * /sitemap.xml (rewritten to /sitemap-index.xml) - the sitemap index.
 *
 * Next's built-in sitemap file convention cannot produce an index for
 * generateSitemaps(), and the single-file version silently dropped every URL
 * past 3,000 tracks. This route lists every child URL set: static pages,
 * artists, public playlists, then the tracks in fixed chunks.
 */
// Never prerender: at build time the API is unreachable, and a static copy
// would only list the fallback entry until the next revalidation. The summary
// fetch below is still cached for 5 minutes in Next's data cache.
export const dynamic = 'force-dynamic';

const FALLBACK: SitemapSummary = {
  tracks: 0,
  artists: 0,
  playlists: 0,
  staticPages: 6,
  chunkSize: 10_000,
  chunks: { tracks: 0, artists: 0, playlists: 0 },
};

export async function GET() {
  const res = await fetchSitemapJson<{ summary?: SitemapSummary }>('/api/v1/sitemap-data?kind=summary', 300);
  const summary = res?.summary ?? FALLBACK;
  const locs = summaryToFiles(summary).map(sitemapFileUrl);
  const xml = sitemapIndexXml(locs, new Date().toISOString());
  return new NextResponse(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600',
    },
  });
}
