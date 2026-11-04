/**
 * Public profiles, listener follows and the activity feed.
 *
 * A profile is always resolvable (a shared link must not 404 for a private
 * person), but likes and play history are opt-in via `User.showActivity`.
 * Everything below reads real rows: no follower or activity number is invented.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';

const ACTIVITY_WINDOW_DAYS = 90;
const PUBLIC_PLAYLIST_LIMIT = 12;
const FEED_LIMIT = 50;

type Viewer = Awaited<ReturnType<typeof userFromRequest>>;

function profileCounts(userId: string) {
  return Promise.all([
    prisma.userFollow.count({ where: { followingId: userId } }),
    prisma.userFollow.count({ where: { followerId: userId } }),
    prisma.playlist.count({ where: { ownerId: userId, isPublic: true, items: { some: {} } } }),
  ]);
}

/** Top tracks/artists from the user's real PlayEvents in the recent window. */
async function activityFor(userId: string) {
  const since = new Date(Date.now() - ACTIVITY_WINDOW_DAYS * 24 * 3600 * 1000);
  const events = await prisma.playEvent.findMany({
    where: { userId, playedAt: { gte: since } },
    orderBy: { playedAt: 'desc' },
    take: 1000,
    select: {
      trackId: true,
      track: { select: { id: true, title: true, artistName: true, artistId: true, coverUrl: true, duration: true } },
    },
  });

  const byTrack = new Map<string, { track: (typeof events)[number]['track']; plays: number }>();
  const byArtist = new Map<string, number>();
  for (const event of events) {
    if (!event.track) continue;
    const current = byTrack.get(event.trackId);
    byTrack.set(event.trackId, { track: event.track, plays: (current?.plays ?? 0) + 1 });
    byArtist.set(event.track.artistName, (byArtist.get(event.track.artistName) ?? 0) + 1);
  }

  return {
    windowDays: ACTIVITY_WINDOW_DAYS,
    topTracks: [...byTrack.values()].sort((a, b) => b.plays - a.plays).slice(0, 5),
    topArtists: [...byArtist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, plays]) => ({ name, plays })),
  };
}

export async function registerUserRoutes(app: FastifyInstance) {
  const viewerOf = (req: { headers: Record<string, string | string[] | undefined> }): Promise<Viewer> => userFromRequest(req);

  app.get('/api/v1/users/:id', async (req, reply) => {
    const viewer = await viewerOf(req);
    const { id } = req.params as { id: string };
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });

    const [[followers, following, publicPlaylists], isFollowing] = await Promise.all([
      profileCounts(user.id),
      viewer
        ? prisma.userFollow.findUnique({ where: { followerId_followingId: { followerId: viewer.id, followingId: user.id } } })
        : Promise.resolve(null),
    ]);

    const playlists = await prisma.playlist.findMany({
      where: { ownerId: user.id, isPublic: true, items: { some: {} } },
      orderBy: { updatedAt: 'desc' },
      take: PUBLIC_PLAYLIST_LIMIT,
      include: {
        items: {
          orderBy: { position: 'asc' },
          take: 3,
          include: { track: { select: { id: true, title: true, artistName: true, coverUrl: true } } },
        },
        _count: { select: { items: true } },
      },
    });

    return {
      user: {
        id: user.id,
        displayName: user.displayName,
        joinedAt: user.createdAt,
        showActivity: user.showActivity,
        counts: { followers, following, publicPlaylists },
      },
      playlists,
      activity: user.showActivity ? await activityFor(user.id) : null,
      isFollowing: Boolean(isFollowing),
      isMe: viewer?.id === user.id,
    };
  });

  app.get('/api/v1/users/:id/followers', async (req, reply) => {
    const { id } = req.params as { id: string };
    const user = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!user) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    const rows = await prisma.userFollow.findMany({
      where: { followingId: id },
      orderBy: { since: 'desc' },
      take: 100,
      include: { follower: { select: { id: true, displayName: true } } },
    });
    return { users: rows.map((row) => ({ ...row.follower, since: row.since })) };
  });

  app.get('/api/v1/users/:id/following', async (req, reply) => {
    const { id } = req.params as { id: string };
    const user = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!user) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    const rows = await prisma.userFollow.findMany({
      where: { followerId: id },
      orderBy: { since: 'desc' },
      take: 100,
      include: { following: { select: { id: true, displayName: true } } },
    });
    return { users: rows.map((row) => ({ ...row.following, since: row.since })) };
  });

  app.post('/api/v1/users/:id/follow', async (req, reply) => {
    const viewer = await viewerOf(req);
    if (!viewer) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    if (id === viewer.id) return reply.code(400).send({ error: 'نمی‌توانی خودت را دنبال کنی.' });
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    await prisma.userFollow.upsert({
      where: { followerId_followingId: { followerId: viewer.id, followingId: id } },
      update: {},
      create: { followerId: viewer.id, followingId: id },
    });
    return { ok: true, following: true };
  });

  app.delete('/api/v1/users/:id/follow', async (req, reply) => {
    const viewer = await viewerOf(req);
    if (!viewer) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    await prisma.userFollow.deleteMany({ where: { followerId: viewer.id, followingId: id } });
    return { ok: true, following: false };
  });

  /** Opt in/out of publishing likes and plays on the public profile + feed. */
  app.put('/api/v1/me/activity', async (req, reply) => {
    const viewer = await viewerOf(req);
    if (!viewer) return reply.code(401).send({ error: 'unauthenticated' });
    const body = (req.body ?? {}) as { showActivity?: unknown };
    if (typeof body.showActivity !== 'boolean') return reply.code(400).send({ error: 'showActivity باید true یا false باشد.' });
    await prisma.user.update({ where: { id: viewer.id }, data: { showActivity: body.showActivity } });
    return { ok: true, showActivity: body.showActivity };
  });

  /**
   * Feed: public playlists from everyone you follow, plus likes/plays from the
   * people who opted in. A private account contributes playlists only.
   */
  app.get('/api/v1/feed', async (req, reply) => {
    const viewer = await viewerOf(req);
    if (!viewer) return reply.code(401).send({ error: 'unauthenticated' });

    const follows = await prisma.userFollow.findMany({
      where: { followerId: viewer.id },
      select: { followingId: true },
    });
    if (follows.length === 0) return { items: [], following: 0 };

    const ids = follows.map((row) => row.followingId);
    const sharers = await prisma.user.findMany({ where: { id: { in: ids }, showActivity: true }, select: { id: true } });
    const sharerIds = sharers.map((row) => row.id);

    const [playlists, likes, plays] = await Promise.all([
      prisma.playlist.findMany({
        where: { ownerId: { in: ids }, isPublic: true, items: { some: {} } },
        orderBy: { updatedAt: 'desc' },
        take: FEED_LIMIT,
        include: {
          owner: { select: { id: true, displayName: true } },
          items: { orderBy: { position: 'asc' }, take: 1, include: { track: { select: { id: true, title: true, artistName: true, coverUrl: true } } } },
          _count: { select: { items: true } },
        },
      }),
      sharerIds.length
        ? prisma.like.findMany({
            where: { userId: { in: sharerIds } },
            orderBy: { createdAt: 'desc' },
            take: FEED_LIMIT,
            include: {
              user: { select: { id: true, displayName: true } },
              track: { select: { id: true, title: true, artistName: true, coverUrl: true, duration: true } },
            },
          })
        : [],
      sharerIds.length
        ? prisma.playEvent.findMany({
            where: { userId: { in: sharerIds }, playedAt: { gte: new Date(Date.now() - 30 * 24 * 3600 * 1000) } },
            orderBy: { playedAt: 'desc' },
            take: FEED_LIMIT,
            distinct: ['userId', 'trackId'],
            include: {
              user: { select: { id: true, displayName: true } },
              track: { select: { id: true, title: true, artistName: true, coverUrl: true, duration: true } },
            },
          })
        : [],
    ]);

    const items = [
      ...playlists.map((playlist) => ({
        type: 'playlist' as const,
        at: playlist.updatedAt.toISOString(),
        user: playlist.owner,
        playlist: {
          id: playlist.id,
          title: playlist.title,
          description: playlist.description,
          coverUrl: playlist.items[0]?.track.coverUrl ?? null,
          trackCount: playlist._count.items,
          preview: playlist.items[0]?.track ?? null,
        },
      })),
      ...likes.map((like) => ({
        type: 'like' as const,
        at: like.createdAt.toISOString(),
        user: like.user,
        track: like.track,
      })),
      ...plays.flatMap((play) =>
        play.user
          ? [{
              type: 'play' as const,
              at: play.playedAt.toISOString(),
              user: play.user,
              track: play.track,
            }]
          : [],
      ),
    ]
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, FEED_LIMIT);

    return { items, following: ids.length };
  });
}
