/**
 * «آرشیو هات» — one hot list shared by the site, the mobile app and the
 * Telegram/Bale bots: the most-played public tracks (PlayEvent counts), with the
 * newest public tracks filling any gap so the list is never short.
 * GET /api/v1/hot?limit=20
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';

export interface HotTrack {
  id: string;
  slug: string;
  title: string;
  artistName: string;
  coverUrl: string | null;
  duration: number;
  playCount: number;
}

const sel = { id: true, slug: true, title: true, artistName: true, coverUrl: true, duration: true } as const;

export async function getHotTracks(limit = 20): Promise<HotTrack[]> {
  const n = Math.min(Math.max(1, Math.floor(limit) || 20), 50);
  const hot = await prisma.playEvent
    .groupBy({ by: ['trackId'], _count: { _all: true }, orderBy: { _count: { trackId: 'desc' } }, take: n })
    .catch(() => [] as Array<{ trackId: string; _count: { _all: number } }>);
  const ids = hot.map((h) => h.trackId);
  const counts = new Map(hot.map((h) => [h.trackId, h._count._all]));
  const rows = ids.length > 0
    ? await prisma.track.findMany({ where: { id: { in: ids }, hiddenFromPublic: false }, select: sel }).catch(() => [])
    : [];
  const ordered: HotTrack[] = ids
    .map((id) => rows.find((r) => r.id === id))
    .filter((r): r is (typeof rows)[number] => Boolean(r))
    .map((r) => ({ ...r, playCount: counts.get(r.id) ?? 0 }));
  if (ordered.length >= n) return ordered;
  const more = await prisma.track
    .findMany({
      where: { hiddenFromPublic: false, id: { notIn: ordered.map((o) => o.id) } },
      orderBy: { createdAt: 'desc' },
      take: n - ordered.length,
      select: sel,
    })
    .catch(() => []);
  return [...ordered, ...more.map((m) => ({ ...m, playCount: 0 }))];
}

export async function registerHotArchiveRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/hot', async (req) => {
    const q = (req.query ?? {}) as { limit?: string };
    const limit = Number(q.limit) || 20;
    const tracks = await getHotTracks(limit);
    return { ok: true, tracks };
  });
}
