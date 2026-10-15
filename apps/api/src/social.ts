import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';

/** Follow-radar: فالو هنرمند → اعلانهای ریلیز از جدول واقعی Track، بدون عدد ساختگی. */
export async function registerSocialRoutes(app: FastifyInstance) {
  async function me(req: { headers: Record<string, string | string[] | undefined> }) {
    return userFromRequest(req);
  }

  app.post('/api/v1/artists/:id/follow', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const artist = await prisma.artist.findUnique({ where: { id } });
    if (!artist) return reply.code(404).send({ error: 'not found' });
    await prisma.artistFollow.upsert({
      where: { userId_artistId: { userId: user.id, artistId: id } },
      update: {},
      create: { userId: user.id, artistId: id },
    });
    return { ok: true, artist: artist.name };
  });

  app.delete('/api/v1/artists/:id/follow', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    await prisma.artistFollow.deleteMany({ where: { userId: user.id, artistId: id } });
    return { ok: true };
  });

  app.get('/api/v1/follows', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const follows = await prisma.artistFollow.findMany({
      where: { userId: user.id },
      include: { artist: { select: { id: true, name: true, avatarUrl: true } } },
      orderBy: { since: 'desc' },
    });
    return { artists: follows.map((f) => f.artist) };
  });

  /** Release radar: new tracks (last 14 days) by followed artists. */
  app.get('/api/v1/notifications', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const since = new Date(Date.now() - 14 * 24 * 3600 * 1000);
    const follows = await prisma.artistFollow.findMany({ where: { userId: user.id }, select: { artistId: true } });
    if (follows.length === 0) return { notifications: [], note: 'هنرمندها را فالو کن تا ریلیزهایشان اینجا بیاید' };
    const tracks = await prisma.track.findMany({
      where: { artistId: { in: follows.map((f) => f.artistId) }, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    return {
      notifications: tracks.map((t) => ({
        type: 'release' as const,
        artistName: t.artistName,
        title: t.title,
        trackId: t.id,
        coverUrl: t.coverUrl,
        at: t.createdAt,
      })),
    };
  });
}
