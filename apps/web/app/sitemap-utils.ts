/**
 * Shared helpers for the paginated sitemap (index + child URL sets).
 *
 * The catalogue is ~584k tracks, well above the 50k URLs one sitemap file may
 * hold, and far too many to fetch through the public list route (which sorts
 * by featured/created and warms the resolver queue). Every child file is
 * generated on demand from /api/v1/sitemap-data in fixed chunks of CHUNK_SIZE
 * URLs and cached by the route handler.
 */
import { serverApiBase } from './server-api-base';

export const WEB_BASE = (process.env.NEXT_PUBLIC_WEB_URL ?? 'https://kanzhe.ir').replace(/\/+$/, '');
export const CHUNK_SIZE = 10_000;
export const PAGE_SIZE = 5_000;
export type SitemapKind = 'tracks' | 'artists' | 'playlists';
export type SitemapFile = { kind: 'static' } | { kind: SitemapKind; chunk: number };

export interface SitemapRow {
  id: string;
  slug?: string;
  updatedAt?: string;
}

export interface SitemapSummary {
  tracks: number;
  artists: number;
  playlists: number;
  staticPages: number;
  chunkSize: number;
  chunks: { tracks: number; artists: number; playlists: number };
}

export const STATIC_PAGES: Array<{
  url: string;
  changeFrequency: 'daily' | 'monthly' | 'yearly';
  priority: number;
}> = [
  { url: `${WEB_BASE}/`, changeFrequency: 'daily', priority: 1.0 },
  { url: `${WEB_BASE}/albums`, changeFrequency: 'daily', priority: 0.8 },
  { url: `${WEB_BASE}/archive`, changeFrequency: 'daily', priority: 0.8 },
  { url: `${WEB_BASE}/podcasts`, changeFrequency: 'daily', priority: 0.7 },
  { url: `${WEB_BASE}/install`, changeFrequency: 'monthly', priority: 0.8 },
  { url: `${WEB_BASE}/privacy`, changeFrequency: 'yearly', priority: 0.2 },
];

export async function fetchSitemapJson<T>(path: string, revalidate: number, timeoutMs = 15_000): Promise<T | null> {
  try {
    const res = await fetch(`${serverApiBase()}${path}`, {
      signal: AbortSignal.timeout(timeoutMs),
      next: { revalidate },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function parseSitemapFile(raw: string): SitemapFile | null {
  if (raw === 'static.xml') return { kind: 'static' };
  const match = /^(tracks|artists|playlists)-(\d+)\.xml$/.exec(raw);
  if (!match) return null;
  const chunk = Number(match[2]);
  if (!Number.isSafeInteger(chunk) || chunk < 0) return null;
  return { kind: match[1] as SitemapKind, chunk };
}

export function sitemapFileUrl(file: SitemapFile): string {
  const name = file.kind === 'static' ? 'static' : `${file.kind}-${file.chunk}`;
  return `${WEB_BASE}/sitemaps/${name}.xml`;
}

export function trackUrl(row: SitemapRow): string {
  // A slug is the readable, linkable address; the id is only a fallback.
  return `${WEB_BASE}/track/${encodeURIComponent(row.slug ?? row.id)}`;
}

export function artistUrl(row: SitemapRow): string {
  return `${WEB_BASE}/artist/${encodeURIComponent(row.slug ?? row.id)}`;
}

export function playlistUrl(row: SitemapRow): string {
  return `${WEB_BASE}/playlist/${encodeURIComponent(row.id)}`;
}

export function urlEntry(loc: string, opts: { lastmod?: string; changefreq?: string; priority?: number } = {}): string {
  let out = `  <url><loc>${escapeXml(loc)}</loc>`;
  if (opts.lastmod) out += `<lastmod>${escapeXml(opts.lastmod)}</lastmod>`;
  if (opts.changefreq) out += `<changefreq>${opts.changefreq}</changefreq>`;
  if (opts.priority !== undefined) out += `<priority>${opts.priority.toFixed(2)}</priority>`;
  out += '</url>\n';
  return out;
}

export function urlsetXml(entries: string[]): string {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    entries.join('') +
    '</urlset>\n';
}

export function sitemapIndexXml(locs: string[], lastmod: string): string {
  const body = locs
    .map((loc) => `  <sitemap><loc>${escapeXml(loc)}</loc><lastmod>${escapeXml(lastmod)}</lastmod></sitemap>\n`)
    .join('');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    body +
    '</sitemapindex>\n';
}

export function summaryToFiles(summary: SitemapSummary): SitemapFile[] {
  const files: SitemapFile[] = [{ kind: 'static' }];
  const add = (kind: SitemapKind) => {
    for (let chunk = 0; chunk < summary.chunks[kind]; chunk += 1) files.push({ kind, chunk });
  };
  add('artists');
  add('playlists');
  add('tracks');
  return files;
}
