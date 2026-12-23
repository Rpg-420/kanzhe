/** Automatic discovery rails: on-this-day (Persian calendar) and forgotten gems. */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';

const faDate = (d: Date) => {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', { timeZone: 'Asia/Tehran', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  return { y: get('year'), m: get('month'), d: get('day') };
};

export async function registerSocialRailsRoutes(app: FastifyInstance): Promise<void> {
  /** "یک سال پیش امروز" — tracks added on this Persian calendar day in earlier years. */
  app.get('/api/v1/rails/on-this-day', async () => {
    const now = faDate(new Date());
    const rows = await prisma.track.findMany({
      where: { hiddenFromPublic: false, createdAt: { lt: new Date(Date.now() - 300 * 86400_000) } },
      select: { id: true, title: true, artistName: true, albumTitle: true, coverUrl: true, duration: true, releaseYear: true, createdAt: true },
      orderBy: { createdAt: 'desc' }, take: 20000,
    });
    const tracks = rows.filter((r) => {
      const p = faDate(r.createdAt);
      return p.m === now.m && p.d === now.d && p.y < now.y;
    }).slice(0, 40).map(({ createdAt: _c, ...t }) => t);
    return { rail: 'on-this-day', today: now, count: tracks.length, tracks };
  });

  /** "جواهرات فراموش‌شده" — liked tracks nobody has played in the last 90 days. */
  app.get('/api/v1/rails/forgotten-gems', async () => {
    const since = new Date(Date.now() - 90 * 86400_000);
    const [recent, liked] = await Promise.all([
      prisma.playEvent.groupBy({ by: ['trackId'], where: { playedAt: { gte: since } }, _count: { _all: true } }),
      prisma.like.groupBy({ by: ['trackId'], _count: { _all: true }, orderBy: { _count: { trackId: 'desc' } }, take: 300 }),
    ]);
    const recentIds = new Set(recent.map((r) => r.trackId));
    const candidates = liked.map((l) => l.trackId).filter((id) => !recentIds.has(id)).slice(0, 40);
    const fallbackIds = candidates.length === 0 ? liked.slice(0, 40).map((l) => l.trackId) : [];
    const ids = candidates.length ? candidates : fallbackIds;
    const rows = ids.length ? await prisma.track.findMany({
      where: { id: { in: ids }, hiddenFromPublic: false },
      select: { id: true, title: true, artistName: true, albumTitle: true, coverUrl: true, duration: true, releaseYear: true },
    }) : [];
    const order = new Map(ids.map((id, i) => [id, i]));
    const tracks = rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)).slice(0, 30);
    return { rail: 'forgotten-gems', since: since.toISOString(), count: tracks.length, tracks };
  });

  /** Share clip descriptor: 15s preview around 30% of the track + cover + optional lyric line. */
  app.get('/api/v1/share/clip/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const t = await prisma.track.findFirst({
      where: { id, hiddenFromPublic: false },
      select: { id: true, title: true, artistName: true, albumTitle: true, coverUrl: true, duration: true, syncedLyrics: true },
    });
    if (!t) return reply.code(404).send({ error: 'not found' });
    const dur = Math.max(0, t.duration || 0);
    const startSeconds = Math.max(0, Math.round(dur * 0.3));
    const line = t.syncedLyrics
      ? (t.syncedLyrics.split(/\r?\n/).map((l) => l.replace(/^\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*/, '').trim()).find(Boolean) ?? null)
      : null;
    return {
      track: { id: t.id, title: t.title, artistName: t.artistName, albumTitle: t.albumTitle, coverUrl: t.coverUrl, duration: dur },
      clip: { startSeconds, durationSeconds: 15, lyricLine: line },
      shareUrl: `${(process.env.PUBLIC_ORIGIN || 'https://kanzhe.ir').replace(/\/+$/, '')}/track/${t.id}`,
    };
  });
}
