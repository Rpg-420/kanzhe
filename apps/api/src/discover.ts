/**
 * Discovery — charts and podcasts (docs/FEATURES.md).
 *
 * Discovery NEVER creates a Track. Deezer charts give a 30-second preview (not
 * archive-worthy) and iTunes gives podcast metadata; both only produce
 * DownloadTask rows. A task becomes playable only after a real streamUrl is
 * attached and passes probeStream. No fake rows, ever.
 */
import type { FastifyInstance } from 'fastify';

export interface DiscoveredItem {
  title: string;
  artist: string;
  kind: 'track' | 'podcast';
  source: 'DEEZER' | 'ITUNES';
  externalId: string;
  coverUrl?: string;
  /** Podcast feed URL, when the provider exposes one. */
  feedUrl?: string;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'JamioMusic/0.6 (+self-hosted)' } });
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  return (await res.json()) as T;
}

/** Deezer global top tracks — a discovery rail, not a library. */
export async function fetchDeezerChart(limit = 30): Promise<DiscoveredItem[]> {
  const data = await getJson<{
    data?: Array<{ id: number; title: string; artist?: { name: string }; album?: { cover_medium?: string } }>;
  }>(`https://api.deezer.com/chart/0/tracks?limit=${Math.min(Math.max(limit, 1), 100)}`);
  return (data.data ?? []).map((t) => ({
    title: t.title,
    artist: t.artist?.name ?? 'Unknown Artist',
    kind: 'track' as const,
    source: 'DEEZER' as const,
    externalId: String(t.id),
    coverUrl: t.album?.cover_medium,
  }));
}

/** iTunes podcast search (Persian-friendly — pass a Persian term). */
export async function searchItunesPodcasts(term: string, limit = 20): Promise<DiscoveredItem[]> {
  const url = `https://itunes.apple.com/search?media=podcast&term=${encodeURIComponent(term)}&limit=${Math.min(Math.max(limit, 1), 50)}`;
  const data = await getJson<{
    results?: Array<{ collectionId: number; collectionName: string; artistName: string; artworkUrl100?: string; feedUrl?: string }>;
  }>(url);
  return (data.results ?? []).map((p) => ({
    title: p.collectionName,
    artist: p.artistName,
    kind: 'podcast' as const,
    source: 'ITUNES' as const,
    externalId: String(p.collectionId),
    coverUrl: p.artworkUrl100,
    feedUrl: p.feedUrl,
  }));
}

export async function registerDiscoverRoutes(app: FastifyInstance) {
  app.get('/api/v1/discover/tracks', async (req, reply) => {
    const { limit } = (req.query ?? {}) as { limit?: string };
    try {
      return { items: await fetchDeezerChart(Number(limit) || 30) };
    } catch (err) {
      return reply.code(502).send({ error: 'دریافت چارت Deezer نشد', detail: (err as Error)?.message });
    }
  });

  app.get('/api/v1/discover/podcasts', async (req, reply) => {
    const { q, limit } = (req.query ?? {}) as { q?: string; limit?: string };
    if (!q?.trim()) return reply.code(400).send({ error: 'پارامتر q لازم است' });
    try {
      return { items: await searchItunesPodcasts(q.trim(), Number(limit) || 20) };
    } catch (err) {
      return reply.code(502).send({ error: 'جستوجوی iTunes نشد', detail: (err as Error)?.message });
    }
  });
}
