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
import { hasPersonalAccess, hasPersonalWrite } from './acl';

const ACTIVITY_WINDOW_DAYS = 90;
const PUBLIC_PLAYLIST_LIMIT = 12;
const FEED_LIMIT = 50;
const FOLLOW_DEFAULT_LIMIT = 50;
const FOLLOW_MAX_LIMIT = 100;

function followPageLimit(raw: unknown): number {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return FOLLOW_DEFAULT_LIMIT;
  const parsed = Number(raw);
  return parsed > 0 ? Math.min(parsed, FOLLOW_MAX_LIMIT) : FOLLOW_DEFAULT_LIMIT;
}

type Viewer = Awaited<ReturnType<typeof userFromRequest>>;

function profileCounts(userId: string) {
  return Promise.all([
    prisma.userFollow.count({ where: { followingId: userId } }),
    prisma.userFollow.count({ where: { followerId: userId } }),
    prisma.playlist.count({
      where: {
        ownerId: userId,
        isPublic: true,
        items: { some: { track: { hiddenFromPublic: false } } },
      },
    }),
  ]);
}

/** Top tracks/artists from the user's real PlayEvents in the recent window. */
async function activityFor(userId: string) {
  const since = new Date(Date.now() - ACTIVITY_WINDOW_DAYS * 24 * 3600 * 1000);
  const events = await prisma.playEvent.findMany({
    where: {
      userId,
      playedAt: { gte: since },
      track: { hiddenFromPublic: false },
    },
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

export interface ListenerBadge {
  id: string;
  icon: string;
  title: string;
  description: string;
  unlocked: boolean;
  progress: number;
  target: number;
}

/** Real listener milestones computed from the user's PlayEvent ledger. */
async function badgesFor(userId: string): Promise<ListenerBadge[]> {
  const events = await prisma.playEvent.findMany({
    where: { userId },
    select: {
      playedAt: true,
      track: { select: { artistName: true, duration: true } },
    },
    // Newest first: the take cap is a bounded read, and without an order the
    // 5000 rows were an arbitrary (in practice oldest) slice, so a long-time
    // listener's recent plays never reached the milestone maths.
    orderBy: { playedAt: 'desc' },
    take: 5000,
  });

  const totalPlays = events.length;
  const distinctArtists = new Set(events.map((e) => e.track?.artistName).filter(Boolean)).size;
  const nightPlays = events.filter((e) => {
    const h = e.playedAt.getHours();
    return h >= 0 && h < 5;
  }).length;
  const totalMinutes = Math.floor(events.reduce((acc, e) => acc + (e.track?.duration ?? 0), 0) / 60);

  return [
    {
      id: 'first_play',
      icon: '🎵',
      title: 'اولین نت',
      description: 'پخش اولین قطعه در رادیو کانژه',
      unlocked: totalPlays >= 1,
      progress: Math.min(totalPlays, 1),
      target: 1,
    },
    {
      id: 'night_owl',
      icon: '🦉',
      title: 'شب‌زنده‌دار',
      description: 'پخش ۵ قطعه بین نیمه‌شب تا ۵ صبح',
      unlocked: nightPlays >= 5,
      progress: Math.min(nightPlays, 5),
      target: 5,
    },
    {
      id: 'artist_explorer',
      icon: '🧭',
      title: 'کاشف ۵۰ هنرمند',
      description: 'گوش دادن به ۵۰ هنرمند متفاوت',
      unlocked: distinctArtists >= 50,
      progress: Math.min(distinctArtists, 50),
      target: 50,
    },
    {
      id: 'collector_100',
      icon: '🔥',
      title: 'شنونده پرشور',
      description: 'ثبت ۱۰۰ پخش در آرشیو',
      unlocked: totalPlays >= 100,
      progress: Math.min(totalPlays, 100),
      target: 100,
    },
    {
      id: 'marathon_1000m',
      icon: '⏱️',
      title: '۱۰۰۰ دقیقه موسیقی',
      description: 'بیش از ۱۰۰۰ دقیقه گوش دادن به موسیقی',
      unlocked: totalMinutes >= 1000,
      progress: Math.min(totalMinutes, 1000),
      target: 1000,
    },
  ];
}

export async function registerUserRoutes(app: FastifyInstance) {
  const viewerOf = async (req: { headers: Record<string, string | string[] | undefined> }): Promise<Viewer> => {
    const user = await userFromRequest(req);
    return user && hasPersonalAccess(user) ? user : null;
  };

  const writerOf = async (req: { headers: Record<string, string | string[] | undefined> }): Promise<Viewer> => {
    const viewer = await viewerOf(req);
    return viewer && hasPersonalWrite(viewer) ? viewer : null;
  };
  const readerOf = async (req: { headers: Record<string, string | string[] | undefined> }): Promise<Viewer> => {
    const viewer = await viewerOf(req);
    return viewer && hasPersonalAccess(viewer) ? viewer : null;
  };

  // Every route below reads thousands of PlayEvent rows per anonymous hit, so
  // each one carries its own limiter instead of riding the global cap.
  app.get('/api/v1/users/:id', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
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
      where: {
        ownerId: user.id,
        isPublic: true,
        items: { some: { track: { hiddenFromPublic: false } } },
      },
      orderBy: { updatedAt: 'desc' },
      take: PUBLIC_PLAYLIST_LIMIT,
      include: {
        items: {
          where: { track: { hiddenFromPublic: false } },
          orderBy: { position: 'asc' },
          take: 3,
          include: { track: { select: { id: true, title: true, artistName: true, coverUrl: true } } },
        },
        _count: { select: { items: { where: { track: { hiddenFromPublic: false } } } } },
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
      playlists: playlists.map((playlist) => ({
        id: playlist.id, title: playlist.title, description: playlist.description,
        coverUrl: playlist.coverUrl, isPublic: playlist.isPublic,
        ownerId: playlist.ownerId, createdAt: playlist.createdAt, updatedAt: playlist.updatedAt,
        items: playlist.items, _count: playlist._count,
      })),
      activity: user.showActivity ? await activityFor(user.id) : null,
      badges: user.showActivity || viewer?.id === user.id ? await badgesFor(user.id) : [],
      isFollowing: Boolean(isFollowing),
      isMe: viewer?.id === user.id,
    };
  });

  /** Listener achievement badges (public when showActivity is enabled, or for self). */
  app.get('/api/v1/users/:id/badges', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const viewer = await viewerOf(req);
    const { id } = req.params as { id: string };
    const user = await prisma.user.findUnique({ where: { id }, select: { id: true, showActivity: true } });
    if (!user) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    if (!user.showActivity && viewer?.id !== user.id) {
      return { private: true, badges: [] };
    }
    return { private: false, badges: await badgesFor(user.id) };
  });

  /** Personal live radio station: latest & recent tracks played by this user. */
  app.get('/api/v1/users/:id/radio', async (req, reply) => {
    const viewer = await viewerOf(req);
    const { id } = req.params as { id: string };
    const user = await prisma.user.findUnique({
      where: { id },
      select: { id: true, displayName: true, showActivity: true },
    });
    if (!user) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    const allowed = user.showActivity || viewer?.id === user.id;
    if (!allowed) {
      return { user: { id: user.id, displayName: user.displayName, showActivity: false }, nowPlaying: null, recentTracks: [] };
    }
    const events = await prisma.playEvent.findMany({
      where: { userId: user.id, track: { hiddenFromPublic: false } },
      orderBy: { playedAt: 'desc' },
      take: 25,
      include: {
        track: {
          select: { id: true, title: true, artistName: true, coverUrl: true, streamUrl: true, duration: true, genre: true },
        },
      },
    });
    const seen = new Set<string>();
    const recentTracks: Array<NonNullable<(typeof events)[number]['track']> & { playedAt: string }> = [];
    for (const ev of events) {
      if (!ev.track || seen.has(ev.track.id)) continue;
      seen.add(ev.track.id);
      recentTracks.push({ ...ev.track, playedAt: ev.playedAt.toISOString() });
      if (recentTracks.length >= 10) break;
    }
    const latest = events[0];
    const isLive = Boolean(latest && Date.now() - latest.playedAt.getTime() <= 10 * 60_000);
    return {
      user: { id: user.id, displayName: user.displayName, showActivity: true },
      nowPlaying: recentTracks[0] ? { ...recentTracks[0], isLive } : null,
      recentTracks,
    };
  });

  app.get('/api/v1/users/:id/followers', async (req, reply) => {
    const { id } = req.params as { id: string };
    const viewer = await viewerOf(req);
    const user = await prisma.user.findUnique({ where: { id }, select: { id: true, showActivity: true } });
    if (!user) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    // showActivity === false means the user hid their listening activity; who
    // follows them is the same kind of fact and used to leak anyway.
    if (!user.showActivity && viewer?.id !== user.id) return { users: [], nextCursor: null, private: true };
    const query = (req.query ?? {}) as Record<string, unknown>;
    const limit = followPageLimit(query.limit);
    if (query.cursor !== undefined && (typeof query.cursor !== 'string' || !query.cursor)) {
      return reply.code(400).send({ error: 'Invalid cursor.' });
    }
    const cursor = typeof query.cursor === 'string' ? query.cursor : null;
    if (cursor) {
      const anchor = await prisma.userFollow.findUnique({
        where: { followerId_followingId: { followerId: cursor, followingId: id } },
        select: { followerId: true },
      });
      if (!anchor) return reply.code(400).send({ error: 'Invalid cursor.' });
    }
    const rows = await prisma.userFollow.findMany({
      where: { followingId: id },
      orderBy: [{ since: 'desc' }, { followerId: 'asc' }],
      ...(cursor ? { cursor: { followerId_followingId: { followerId: cursor, followingId: id } }, skip: 1 } : {}),
      take: limit + 1,
      include: { follower: { select: { id: true, displayName: true } } },
    });
    const page = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    return {
      users: page.map((row) => ({ ...row.follower, since: row.since })),
      nextCursor: hasMore && page.length > 0 ? page[page.length - 1]!.followerId : null,
    };
  });

  app.get('/api/v1/users/:id/following', async (req, reply) => {
    const { id } = req.params as { id: string };
    const viewer = await viewerOf(req);
    const user = await prisma.user.findUnique({ where: { id }, select: { id: true, showActivity: true } });
    if (!user) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    if (!user.showActivity && viewer?.id !== user.id) return { users: [], nextCursor: null, private: true };
    const query = (req.query ?? {}) as Record<string, unknown>;
    const limit = followPageLimit(query.limit);
    if (query.cursor !== undefined && (typeof query.cursor !== 'string' || !query.cursor)) {
      return reply.code(400).send({ error: 'Invalid cursor.' });
    }
    const cursor = typeof query.cursor === 'string' ? query.cursor : null;
    if (cursor) {
      const anchor = await prisma.userFollow.findUnique({
        where: { followerId_followingId: { followerId: id, followingId: cursor } },
        select: { followingId: true },
      });
      if (!anchor) return reply.code(400).send({ error: 'Invalid cursor.' });
    }
    const rows = await prisma.userFollow.findMany({
      where: { followerId: id },
      orderBy: [{ since: 'desc' }, { followingId: 'asc' }],
      ...(cursor ? { cursor: { followerId_followingId: { followerId: id, followingId: cursor } }, skip: 1 } : {}),
      take: limit + 1,
      include: { following: { select: { id: true, displayName: true } } },
    });
    const page = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    return {
      users: page.map((row) => ({ ...row.following, since: row.since })),
      nextCursor: hasMore && page.length > 0 ? page[page.length - 1]!.followingId : null,
    };
  });

  app.post('/api/v1/users/:id/follow', async (req, reply) => {
    const viewer = await writerOf(req);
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
    const viewer = await writerOf(req);
    if (!viewer) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    await prisma.userFollow.deleteMany({ where: { followerId: viewer.id, followingId: id } });
    return { ok: true, following: false };
  });

  /** Opt in/out of publishing likes and plays on the public profile + feed. */
  app.put('/api/v1/me/activity', async (req, reply) => {
    const viewer = await writerOf(req);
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
    const viewer = await readerOf(req);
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
        where: {
          ownerId: { in: ids },
          isPublic: true,
          items: { some: { track: { hiddenFromPublic: false } } },
        },
        orderBy: { updatedAt: 'desc' },
        take: FEED_LIMIT,
        include: {
          owner: { select: { id: true, displayName: true } },
          items: {
            where: { track: { hiddenFromPublic: false } },
            orderBy: { position: 'asc' },
            take: 1,
            include: { track: { select: { id: true, title: true, artistName: true, coverUrl: true } } },
          },
          _count: { select: { items: { where: { track: { hiddenFromPublic: false } } } } },
        },
      }),
      sharerIds.length
        ? prisma.like.findMany({
            where: { userId: { in: sharerIds }, track: { hiddenFromPublic: false } },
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
            where: {
              userId: { in: sharerIds },
              playedAt: { gte: new Date(Date.now() - 30 * 24 * 3600 * 1000) },
              track: { hiddenFromPublic: false },
            },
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
