import type { MetadataRoute } from 'next';

export const dynamic = 'force-dynamic';

const WEB_BASE = (process.env.NEXT_PUBLIC_WEB_URL ?? 'https://kanzhe.ir').replace(/\/+$/, '');
// Keep in step with apps/api's default port (4001) and next.config.mjs rewrites.
const API_BASE = (process.env.API_INTERNAL_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:4001').replace(/\/+$/, '');

async function fetchJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      signal: AbortSignal.timeout(4000),
      next: { revalidate: 300 },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();
  const entries: MetadataRoute.Sitemap = [
    { url: `${WEB_BASE}/`, lastModified: now, changeFrequency: 'daily', priority: 1.0 },
    { url: `${WEB_BASE}/albums`, lastModified: now, changeFrequency: 'daily', priority: 0.8 },
    { url: `${WEB_BASE}/archive`, lastModified: now, changeFrequency: 'daily', priority: 0.8 },
    { url: `${WEB_BASE}/podcasts`, lastModified: now, changeFrequency: 'daily', priority: 0.7 },
    { url: `${WEB_BASE}/install`, lastModified: now, changeFrequency: 'monthly', priority: 0.8 },
  ];

  // Paginate the catalogue with a modest ceiling: a fixed 10-page slice silently
  // dropped everything past 1000 tracks, while an unbounded loop could crawl the
  // whole archive on every request. 3000 covers the catalogue with 5 pages per
  // round; the loop stops at the first short page.
  const PAGE = 100;
  const MAX_TRACKS = 3000;
  const ROUND = 5;
  const trackList: Array<{ id: string; slug?: string; updatedAt?: string }> = [];
  for (let offset = 0; offset < MAX_TRACKS; offset += PAGE * ROUND) {
    const offsets = Array.from(
      { length: Math.min(ROUND, Math.ceil((MAX_TRACKS - offset) / PAGE)) },
      (_, i) => offset + i * PAGE,
    );
    const pages = await Promise.all(
      offsets.map((o) => fetchJson<{ tracks?: Array<{ id: string; slug?: string; updatedAt?: string }> }>(
        `/api/v1/tracks?limit=${PAGE}&offset=${o}`,
      )),
    );
    let reachedEnd = false;
    for (const page of pages) {
      const rows = page?.tracks ?? [];
      trackList.push(...rows);
      if (rows.length < PAGE) { reachedEnd = true; break; }
    }
    if (reachedEnd) break;
  }
  const seenTracks = new Set<string>();
  const tracksRes = {
    tracks: trackList.filter((t) => (seenTracks.has(t.id) ? false : (seenTracks.add(t.id), true))),
  };
  const [artistsRes, playlistsRes] = await Promise.all([
    fetchJson<{ artists?: { slug: string }[] }>('/api/v1/artists?limit=150'),
    fetchJson<{ playlists?: { id: string }[] }>('/api/v1/playlists/public'),
  ]);

  for (const t of tracksRes?.tracks ?? []) {
    entries.push({
      // A slug is the readable, linkable address; the id is only a fallback.
      url: `${WEB_BASE}/track/${encodeURIComponent(t.slug ?? t.id)}`,
      lastModified: t.updatedAt ? new Date(t.updatedAt) : now,
      changeFrequency: 'weekly',
      priority: 0.7,
    });
  }

  for (const a of artistsRes?.artists ?? []) {
    entries.push({
      url: `${WEB_BASE}/artist/${encodeURIComponent(a.slug)}`,
      lastModified: now,
      changeFrequency: 'weekly',
      priority: 0.75,
    });
  }

  for (const p of playlistsRes?.playlists ?? []) {
    entries.push({
      url: `${WEB_BASE}/playlist/${encodeURIComponent(p.id)}`,
      lastModified: now,
      changeFrequency: 'weekly',
      priority: 0.65,
    });
  }

  return entries;
}
