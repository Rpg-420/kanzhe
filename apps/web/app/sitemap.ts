import type { MetadataRoute } from 'next';

export const dynamic = 'force-dynamic';

const WEB_BASE = (process.env.NEXT_PUBLIC_WEB_URL ?? 'https://kanzhe.ir').replace(/\/+$/, '');
const API_BASE = (process.env.API_INTERNAL_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:4000').replace(/\/+$/, '');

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

  // The catalogue is far larger than 200 rows; paging keeps every track reachable by
  // search engines instead of only the newest slice.
  const trackPages = await Promise.all(
    [0, 100, 200, 300, 400, 500, 600, 700, 800, 900].map((offset) =>
      fetchJson<{ tracks?: Array<{ id: string; slug?: string; updatedAt?: string }> }>(
        `/api/v1/tracks?limit=100&offset=${offset}`,
      ),
    ),
  );
  const tracksRes = { tracks: trackPages.flatMap((page) => page?.tracks ?? []) };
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
