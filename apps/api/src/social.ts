import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasPersonalAccess, hasPersonalWrite } from './acl';
import { asBool } from './lib';

/** Follow-radar: فالو هنرمند → اعلانهای ریلیز از جدول واقعی Track، بدون عدد ساختگی. */
export async function registerSocialRoutes(app: FastifyInstance) {
  async function me(req: { headers: Record<string, string | string[] | undefined> }) {
    const user = await userFromRequest(req);
    // A bot key needs the explicit personal:read scope for follow/feed/sync data.
    return user && hasPersonalAccess(user) ? user : null;
  }

  async function writer(req: { headers: Record<string, string | string[] | undefined> }) {
    const user = await userFromRequest(req);
    return user && hasPersonalWrite(user) ? user : null;
  }

  app.post('/api/v1/artists/:id/follow', async (req, reply) => {
    const user = await writer(req);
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
    const user = await writer(req);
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

  // ── DeviceSync ───────────────────────────────────────────────────────────
  /** The latest playback snapshot for this user (null if never pushed). */
  app.get('/api/v1/sync', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const row = await prisma.deviceSync.findUnique({ where: { userId: user.id } });
    if (!row) return { snapshot: null };
    return {
      snapshot: {
        trackId: row.trackId,
        position: row.position,
        playing: row.isPlaying,
        shuffle: row.shuffle,
        repeat: row.repeat,
        queueIds: row.queueIds,
        updatedAt: row.updatedAt.getTime(),
      },
    };
  });

  /** Push this device's playback state so another device can pick it up. */
  app.put('/api/v1/sync', async (req, reply) => {
    const user = await writer(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const data = {
      trackId: typeof body.trackId === 'string' ? body.trackId : null,
      position: typeof body.position === 'number' && Number.isFinite(body.position) ? Math.max(0, body.position) : 0,
      isPlaying: asBool(body.playing),
      shuffle: asBool(body.shuffle),
      repeat: body.repeat === 'all' || body.repeat === 'one' ? body.repeat : 'off',
      queueIds: Array.isArray(body.queueIds) ? (body.queueIds.filter((x) => typeof x === 'string') as string[]).slice(0, 500) : [],
    };
    await prisma.deviceSync.upsert({
      where: { userId: user.id },
      update: data,
      create: { userId: user.id, ...data },
    });
    return { ok: true };
  });
}
