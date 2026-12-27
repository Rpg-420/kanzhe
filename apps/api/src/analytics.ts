import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { zonedMidnight, zonedParts } from './telegram-recap';
import { fillCountDays, growth } from './analytics-growth';

/**
 * Admin analytics (docs/ADMIN.md). Every number is a real aggregate over the
 * tables the player writes — no estimated or fabricated series. The panel asks
 * once and renders cards, a 14-day sparkline and two leaderboards.
 *
 * Read-only and gated on the `analytics` ACL module. A role without it gets the
 * same 403 shape as the rest of the admin surface.
 */

const DAY = 24 * 3600 * 1000;
/** Every analytics bucket uses the listeners' calendar (Asia/Tehran). */
const ANALYTICS_TZ = 'Asia/Tehran';

function startOfToday(now: Date = new Date()): Date {
  const p = zonedParts(now, ANALYTICS_TZ);
  return zonedMidnight(p.year, p.month, p.day, ANALYTICS_TZ);
}

/** Fill gaps so the chart has one point per day, not just the days with plays. */
function fillDays(
  rows: Array<{ day: string; plays: number }>,
  days: number,
  now: Date = new Date(),
): Array<{ day: string; plays: number }> {
  const byDay = new Map(rows.map((r) => [r.day, Number(r.plays)]));
  const out: Array<{ day: string; plays: number }> = [];
  const p = zonedParts(now, ANALYTICS_TZ);
  for (let i = days - 1; i >= 0; i -= 1) {
    // Calendar arithmetic on normalized UTC components, so day keys match the
    // Tehran calendar used by the SQL bucketing below.
    const d = new Date(Date.UTC(p.year, p.month - 1, p.day - i));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    out.push({ day: key, plays: byDay.get(key) ?? 0 });
  }
  return out;
}

export async function registerAnalyticsRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/analytics', async (req, reply) => {
    if (!(await requirePermission(req, 'analytics', 'read'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }

    const nowDate = new Date();
    const now = nowDate.getTime();
    const nowParts = zonedParts(nowDate, ANALYTICS_TZ);
    const today = startOfToday(nowDate);
    const last7d = new Date(now - 7 * DAY);
    const last30d = new Date(now - 30 * DAY);
    const last14d = zonedMidnight(nowParts.year, nowParts.month, nowParts.day - 13, ANALYTICS_TZ);

    const [
      users,
      tracks,
      artists,
      playlists,
      rooms,
      plays,
      playsToday,
      plays7d,
      plays30d,
      activeUsers,
      topRows,
      byDayRows,
      topArtists,
      sourceTracks,
      sourcePlays,
      follows,
      newUsers7d,
      newUsersPrev7d,
      playsPrev7d,
      newUserDayRows,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.track.count(),
      prisma.artist.count(),
      prisma.playlist.count(),
      prisma.room.count(),
      prisma.playEvent.count(),
      prisma.playEvent.count({ where: { playedAt: { gte: today } } }),
      prisma.playEvent.count({ where: { playedAt: { gte: last7d } } }),
      prisma.playEvent.count({ where: { playedAt: { gte: last30d } } }),
      prisma.$queryRaw<Array<{ n: number }>>`
        SELECT COUNT(DISTINCT "userId")::int AS n
        FROM "PlayEvent"
        WHERE "playedAt" >= ${last7d} AND "userId" IS NOT NULL
      `,
      prisma.playEvent.groupBy({
        by: ['trackId'],
        where: { playedAt: { gte: last30d } },
        _count: true,
        orderBy: { _count: { trackId: 'desc' } },
        take: 10,
      }),
      prisma.$queryRaw<Array<{ day: string; plays: number }>>`
        SELECT to_char((("playedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tehran')::date, 'YYYY-MM-DD') AS day, COUNT(*)::int AS plays
        FROM "PlayEvent"
        WHERE "playedAt" >= ${last14d}
        GROUP BY 1
        ORDER BY 1
      `,
      prisma.$queryRaw<Array<{ name: string; plays: number; tracks: number }>>`
        SELECT t."artistName" AS name, COUNT(p.id)::int AS plays, COUNT(DISTINCT t.id)::int AS tracks
        FROM "PlayEvent" p
        JOIN "Track" t ON t.id = p."trackId"
        WHERE p."playedAt" >= ${last30d}
        GROUP BY 1
        ORDER BY plays DESC
        LIMIT 10
      `,
      prisma.track.groupBy({ by: ['source'], _count: true }),
      prisma.$queryRaw<Array<{ source: string; plays: number }>>`
        SELECT t.source AS source, COUNT(p.id)::int AS plays
        FROM "PlayEvent" p
        JOIN "Track" t ON t.id = p."trackId"
        WHERE p."playedAt" >= ${last30d}
        GROUP BY 1
        ORDER BY plays DESC
      `,
      prisma.userFollow.count(),
      // Growth compares the trailing 7 days with the 7 days before them.
      prisma.user.count({ where: { createdAt: { gte: last7d } } }),
      prisma.user.count({ where: { createdAt: { gte: new Date(now - 14 * DAY), lt: last7d } } }),
      prisma.playEvent.count({ where: { playedAt: { gte: new Date(now - 14 * DAY), lt: last7d } } }),
      prisma.$queryRaw<Array<{ day: string; count: number }>>`
        SELECT to_char((("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tehran')::date, 'YYYY-MM-DD') AS day, COUNT(*)::int AS count
        FROM "User"
        WHERE "createdAt" >= ${last14d}
        GROUP BY 1
        ORDER BY 1
      `,
    ]);

    // `findMany({ in })` does not preserve the groupBy ranking, so rebuild it.
    const topIds = topRows.map((r) => r.trackId);
    const topTracks = topIds.length
      ? await prisma.track.findMany({
          where: { id: { in: topIds } },
          select: { id: true, title: true, artistName: true, coverUrl: true },
        })
      : [];
    const topById = new Map(topTracks.map((t) => [t.id, t]));
    const rankedTracks = topRows.flatMap((row) => {
      const track = topById.get(row.trackId);
      return track ? [{ ...track, plays: row._count }] : [];
    });

    const playsBySource = new Map(sourcePlays.map((row) => [row.source, Number(row.plays)]));
    const sources = sourceTracks
      .map((row) => ({
        source: row.source,
        tracks: row._count,
        plays: playsBySource.get(row.source) ?? 0,
      }))
      .sort((a, b) => b.plays - a.plays || b.tracks - a.tracks);

    return {
      totals: { users, tracks, artists, playlists, rooms, plays, follows },
      windows: { today: playsToday, last7d: plays7d, last30d: plays30d },
      activeUsers7d: Number(activeUsers[0]?.n ?? 0),
      topTracks: rankedTracks,
      topArtists: topArtists.map((row) => ({ ...row, plays: Number(row.plays), tracks: Number(row.tracks) })),
      sources,
      byDay: fillDays(byDayRows.map((row) => ({ day: row.day, plays: Number(row.plays) })), 14, nowDate),
      newUsers7d,
      newUsersByDay: fillCountDays(
        newUserDayRows.map((row) => ({ day: row.day, count: Number(row.count) })),
        14,
        nowParts,
      ),
      growth: {
        plays: growth(plays7d, playsPrev7d),
        newUsers: growth(newUsers7d, newUsersPrev7d),
      },
    };
  });

  /** Retention & Engagement Insights: prime-time hours, like-to-play ratio, top followed artists. */
  app.get('/api/v1/admin/analytics/retention', async (req, reply) => {
    if (!(await requirePermission(req, 'analytics', 'read'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }

    const [hourRows, engagedRows, topFollowed] = await Promise.all([
      prisma.$queryRaw<Array<{ hour: number; plays: number }>>`
        SELECT EXTRACT(HOUR FROM (("playedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tehran'))::int AS hour, COUNT(*)::int AS plays
        FROM "PlayEvent"
        GROUP BY 1
        ORDER BY 1
      `,
      // Aggregate plays and likes independently before joining so the result is
      // not a plays x likes Cartesian product per track.
      prisma.$queryRaw<Array<{ id: string; title: string; artistName: string; plays: number; likes: number }>>`
        WITH plays AS (
          SELECT "trackId", COUNT(*)::int AS plays
          FROM "PlayEvent"
          GROUP BY "trackId"
        ),
        likes AS (
          SELECT "trackId", COUNT(DISTINCT "userId")::int AS likes
          FROM "Like"
          GROUP BY "trackId"
        )
        SELECT
          t.id,
          t.title,
          t."artistName",
          p.plays,
          COALESCE(l.likes, 0) AS likes
        FROM plays p
        JOIN "Track" t ON t.id = p."trackId"
        LEFT JOIN likes l ON l."trackId" = t.id
        WHERE p.plays > 0
        ORDER BY (COALESCE(l.likes, 0)::float / GREATEST(p.plays, 1)) DESC, p.plays DESC
        LIMIT 10
      `,
      prisma.artist.findMany({
        select: {
          id: true,
          name: true,
          slug: true,
          _count: { select: { follows: true, tracks: true } },
        },
        orderBy: { follows: { _count: 'desc' } },
        take: 10,
      }),
    ]);

    const byHour = Array.from({ length: 24 }, (_, hour) => {
      const hit = hourRows.find((r) => Number(r.hour) === hour);
      return { hour, plays: hit ? Number(hit.plays) : 0 };
    });

    const engagementTop = engagedRows.map((row) => {
      const plays = Number(row.plays);
      const likes = Number(row.likes);
      return {
        id: row.id,
        title: row.title,
        artistName: row.artistName,
        plays,
        likes,
        likeRatioPercent: plays > 0 ? Math.min(100, Math.round((likes / plays) * 100)) : 0,
      };
    });

    return {
      byHour,
      engagementTop,
      topFollowedArtists: topFollowed.map((a) => ({
        id: a.id,
        name: a.name,
        slug: a.slug,
        followers: a._count.follows,
        tracks: a._count.tracks,
      })),
    };
  });
}
