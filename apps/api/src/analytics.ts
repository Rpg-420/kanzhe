import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';

/**
 * Admin analytics (docs/ADMIN.md). Every number is a real aggregate over the
 * tables the player writes — no estimated or fabricated series. The panel asks
 * once and renders cards, a 14-day sparkline and two leaderboards.
 *
 * Read-only and gated on the `analytics` ACL module. A role without it gets the
 * same 403 shape as the rest of the admin surface.
 */

const DAY = 24 * 3600 * 1000;

function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Fill gaps so the chart has one point per day, not just the days with plays. */
function fillDays(rows: Array<{ day: string; plays: number }>, days: number): Array<{ day: string; plays: number }> {
  const byDay = new Map(rows.map((r) => [r.day, Number(r.plays)]));
  const out: Array<{ day: string; plays: number }> = [];
  const today = startOfToday();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getTime() - i * DAY);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    out.push({ day: key, plays: byDay.get(key) ?? 0 });
  }
  return out;
}

export async function registerAnalyticsRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/analytics', async (req, reply) => {
    if (!(await requirePermission(req, 'analytics', 'read'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }

    const now = Date.now();
    const today = startOfToday();
    const last7d = new Date(now - 7 * DAY);
    const last30d = new Date(now - 30 * DAY);
    const last14d = new Date(today.getTime() - 13 * DAY);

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
      prisma.playEvent.groupBy({
        by: ['userId'],
        where: { playedAt: { gte: last7d }, userId: { not: null } },
        _count: true,
      }),
      prisma.playEvent.groupBy({
        by: ['trackId'],
        where: { playedAt: { gte: last30d } },
        _count: true,
        orderBy: { _count: { trackId: 'desc' } },
        take: 10,
      }),
      prisma.$queryRaw<Array<{ day: string; plays: number }>>`
        SELECT to_char(date_trunc('day', "playedAt"), 'YYYY-MM-DD') AS day, COUNT(*)::int AS plays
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
      activeUsers7d: activeUsers.length,
      topTracks: rankedTracks,
      topArtists: topArtists.map((row) => ({ ...row, plays: Number(row.plays), tracks: Number(row.tracks) })),
      sources,
      byDay: fillDays(byDayRows.map((row) => ({ day: row.day, plays: Number(row.plays) })), 14),
    };
  });

  /** Retention & Engagement Insights: prime-time hours, like-to-play ratio, top followed artists. */
  app.get('/api/v1/admin/analytics/retention', async (req, reply) => {
    if (!(await requirePermission(req, 'analytics', 'read'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }

    const [hourRows, engagedRows, topFollowed] = await Promise.all([
      prisma.$queryRaw<Array<{ hour: number; plays: number }>>`
        SELECT EXTRACT(HOUR FROM "playedAt")::int AS hour, COUNT(*)::int AS plays
        FROM "PlayEvent"
        GROUP BY 1
        ORDER BY 1
      `,
      prisma.$queryRaw<Array<{ id: string; title: string; artistName: string; plays: number; likes: number }>>`
        SELECT
          t.id,
          t.title,
          t."artistName",
          COUNT(DISTINCT p.id)::int AS plays,
          COUNT(DISTINCT l."userId")::int AS likes
        FROM "Track" t
        LEFT JOIN "PlayEvent" p ON p."trackId" = t.id
        LEFT JOIN "Like" l ON l."trackId" = t.id
        GROUP BY t.id
        HAVING COUNT(DISTINCT p.id) > 0
        ORDER BY (COUNT(DISTINCT l."userId")::float / GREATEST(COUNT(DISTINCT p.id), 1)) DESC, COUNT(DISTINCT p.id) DESC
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
