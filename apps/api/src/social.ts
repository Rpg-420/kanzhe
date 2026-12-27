import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasAnyAdmin, hasPersonalAccess, hasPersonalWrite } from './acl';
import { audiencesForUser } from './admin-notices';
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
      include: { artist: { select: { id: true, name: true, slug: true, avatarUrl: true } } },
      orderBy: { since: 'desc' },
    });
    return { artists: follows.map((f) => f.artist) };
  });

  /**
   * In-panel announcements plus the release radar (new tracks in the last 14
   * days by followed artists). Admin notices are returned first and are scoped
   * to the caller's audience (all | verified | unverified | admins).
   */
  app.get('/api/v1/notifications', async (req, reply) => {
    const user = await me(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const now = new Date();
    const since = new Date(now.getTime() - 14 * 24 * 3600 * 1000);
    const [follows, profile] = await Promise.all([
      prisma.artistFollow.findMany({ where: { userId: user.id }, select: { artistId: true } }),
      prisma.user.findUnique({
        where: { id: user.id },
        select: { role: true, phoneVerifiedAt: true, emailVerifiedAt: true },
      }),
    ]);
    const audiences = audiencesForUser(
      Boolean(profile?.phoneVerifiedAt || profile?.emailVerifiedAt),
      hasAnyAdmin(profile?.role ?? user.role, user.scopes),
    );
    const notices = await prisma.adminNotice.findMany({
      where: {
        active: true,
        audience: { in: audiences },
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gte: now } }],
      },
      orderBy: { startsAt: 'desc' },
      take: 20,
    }).catch(() => []);
    const tracks = follows.length === 0 ? [] : await prisma.track.findMany({
      where: { artistId: { in: follows.map((f) => f.artistId) }, createdAt: { gte: since }, hiddenFromPublic: false },
      orderBy: { createdAt: 'desc' },
      take: 30,
      include: {
        credits: {
          orderBy: { position: 'asc' },
          include: { artist: { select: { id: true, name: true } } },
        },
      },
    });
    const noticeItems = notices.map((n) => ({
      type: 'notice' as const,
      noticeId: n.id,
      title: n.title,
      body: n.body,
      href: n.href,
      tone: n.tone,
      audience: n.audience,
      at: n.startsAt,
    }));
    const releaseItems = tracks.map((t) => ({
      type: 'release' as const,
      artistName: t.artistName,
      credits: t.credits.map((credit) => ({
        artistId: credit.artistId,
        name: credit.artist.name,
        role: credit.role,
      })),
      title: t.title,
      trackId: t.id,
      coverUrl: t.coverUrl,
      at: t.createdAt,
    }));
    return {
      notifications: [...noticeItems, ...releaseItems],
      ...(follows.length === 0 && noticeItems.length === 0
        ? { note: 'هنرمندها را فالو کن تا ریلیزهایشان اینجا بیاید' }
        : {}),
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
    let trackId: string | null = null;
    if (typeof body.trackId === 'string' && body.trackId.trim()) {
      trackId = body.trackId.trim();
      if (trackId.length > 200) return reply.code(400).send({ error: 'trackId نامعتبر است.' });
      const track = await prisma.track.findUnique({ where: { id: trackId }, select: { id: true } });
      if (!track) return reply.code(404).send({ error: 'ترک پیدا نشد.' });
    }
    const rawQueueIds = Array.isArray(body.queueIds)
      ? (body.queueIds.filter((x) => typeof x === 'string') as string[]).slice(0, 500)
      : [];
    let queueIds = rawQueueIds;
    if (rawQueueIds.length > 0) {
      const existing = await prisma.track.findMany({
        where: { id: { in: rawQueueIds } },
        select: { id: true },
      });
      const valid = new Set(existing.map((t) => t.id));
      queueIds = rawQueueIds.filter((id) => valid.has(id));
    }
    const data = {
      trackId,
      position: typeof body.position === 'number' && Number.isFinite(body.position) ? Math.max(0, body.position) : 0,
      isPlaying: asBool(body.playing),
      shuffle: asBool(body.shuffle),
      repeat: body.repeat === 'all' || body.repeat === 'one' ? body.repeat : 'off',
      queueIds,
    };
    await prisma.deviceSync.upsert({
      where: { userId: user.id },
      update: data,
      create: { userId: user.id, ...data },
    });
    return { ok: true };
  });
}
