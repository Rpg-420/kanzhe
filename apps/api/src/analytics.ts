import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { zonedMidnight, zonedParts } from './telegram-recap';
import { fillCountDays, growth } from './analytics-growth';
import { csvCell } from './lib';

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

interface RangeBounds {
  fromParts: { y: number; m: number; d: number };
  toParts: { y: number; m: number; d: number };
  fromKey: string;
  toKey: string;
  days: number;
  start: Date;
  end: Date;
  prevStart: Date;
  prevFromKey: string;
  prevToKey: string;
}

function isoDayKey(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function parseIsoDay(raw: unknown): { y: number; m: number; d: number } | null {
  if (typeof raw !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
  if (y < 2000 || y > 2100) return null;
  return { y, m, d };
}

/**
 * Turn the requested Tehran calendar range into half-open instants plus the
 * immediately preceding window of the same length. Defaults to the last 30 days
 * including today; spans over a year are refused so a single read stays cheap.
 */
export function resolveRange(query: { from?: unknown; to?: unknown }): RangeBounds | { error: string } {
  const nowDate = new Date();
  const p = zonedParts(nowDate, ANALYTICS_TZ);
  const toParts = query.to !== undefined && query.to !== '' ? parseIsoDay(query.to) : { y: p.year, m: p.month, d: p.day };
  if (!toParts) return { error: 'تاریخ پایان معتبر نیست.' };
  const defaultFrom = new Date(Date.UTC(toParts.y, toParts.m - 1, toParts.d - 29));
  const fromParts = query.from !== undefined && query.from !== ''
    ? parseIsoDay(query.from)
    : { y: defaultFrom.getUTCFullYear(), m: defaultFrom.getUTCMonth() + 1, d: defaultFrom.getUTCDate() };
  if (!fromParts) return { error: 'تاریخ شروع معتبر نیست.' };
  const days = Math.round((Date.UTC(toParts.y, toParts.m - 1, toParts.d) - Date.UTC(fromParts.y, fromParts.m - 1, fromParts.d)) / DAY) + 1;
  if (days < 1) return { error: 'تاریخ شروع باید پیش از پایان باشد.' };
  if (days > 366) return { error: 'بازهٔ گزارش حداکثر ۳۶۶ روز است.' };
  const prevFromRaw = new Date(Date.UTC(fromParts.y, fromParts.m - 1, fromParts.d - days));
  const prevToRaw = new Date(Date.UTC(fromParts.y, fromParts.m - 1, fromParts.d - 1));
  return {
    fromParts,
    toParts,
    fromKey: isoDayKey(fromParts.y, fromParts.m, fromParts.d),
    toKey: isoDayKey(toParts.y, toParts.m, toParts.d),
    days,
    start: zonedMidnight(fromParts.y, fromParts.m, fromParts.d, ANALYTICS_TZ),
    end: zonedMidnight(toParts.y, toParts.m, toParts.d + 1, ANALYTICS_TZ),
    prevStart: zonedMidnight(prevFromRaw.getUTCFullYear(), prevFromRaw.getUTCMonth() + 1, prevFromRaw.getUTCDate(), ANALYTICS_TZ),
    prevFromKey: isoDayKey(prevFromRaw.getUTCFullYear(), prevFromRaw.getUTCMonth() + 1, prevFromRaw.getUTCDate()),
    prevToKey: isoDayKey(prevToRaw.getUTCFullYear(), prevToRaw.getUTCMonth() + 1, prevToRaw.getUTCDate()),
  };
}

/** Everything the range card and its CSV export need, from real tables. */
async function computeRange(bounds: RangeBounds) {
  const { start, end, prevStart, fromKey, toKey, days } = bounds;
  const [plays, listenersRow, newUsers, prevPlays, prevListenersRow, prevNewUsers, topRows, topArtists, sourceRows, dayRows] = await Promise.all([
    prisma.playEvent.count({ where: { playedAt: { gte: start, lt: end } } }),
    prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(DISTINCT "userId")::int AS n
      FROM "PlayEvent"
      WHERE "playedAt" >= ${start} AND "playedAt" < ${end} AND "userId" IS NOT NULL
    `,
    prisma.user.count({ where: { createdAt: { gte: start, lt: end } } }),
    prisma.playEvent.count({ where: { playedAt: { gte: prevStart, lt: start } } }),
    prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(DISTINCT "userId")::int AS n
      FROM "PlayEvent"
      WHERE "playedAt" >= ${prevStart} AND "playedAt" < ${start} AND "userId" IS NOT NULL
    `,
    prisma.user.count({ where: { createdAt: { gte: prevStart, lt: start } } }),
    prisma.playEvent.groupBy({
      by: ['trackId'],
      where: { playedAt: { gte: start, lt: end } },
      _count: true,
      orderBy: { _count: { trackId: 'desc' } },
      take: 10,
    }),
    prisma.$queryRaw<Array<{ name: string; plays: number; tracks: number }>>`
      SELECT t."artistName" AS name, COUNT(p.id)::int AS plays, COUNT(DISTINCT t.id)::int AS tracks
      FROM "PlayEvent" p
      JOIN "Track" t ON t.id = p."trackId"
      WHERE p."playedAt" >= ${start} AND p."playedAt" < ${end}
      GROUP BY 1
      ORDER BY plays DESC
      LIMIT 10
    `,
    prisma.$queryRaw<Array<{ source: string; plays: number; tracks: number }>>`
      SELECT t.source AS source, COUNT(p.id)::int AS plays, COUNT(DISTINCT t.id)::int AS tracks
      FROM "PlayEvent" p
      JOIN "Track" t ON t.id = p."trackId"
      WHERE p."playedAt" >= ${start} AND p."playedAt" < ${end}
      GROUP BY 1
      ORDER BY plays DESC
    `,
    prisma.$queryRaw<Array<{ day: string; plays: number }>>`
      SELECT to_char((("playedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tehran')::date, 'YYYY-MM-DD') AS day, COUNT(*)::int AS plays
      FROM "PlayEvent"
      WHERE "playedAt" >= ${start} AND "playedAt" < ${end}
      GROUP BY 1
      ORDER BY 1
    `,
  ]);

  const topIds = topRows.map((r) => r.trackId);
  const topTracksRaw = topIds.length
    ? await prisma.track.findMany({
        where: { id: { in: topIds } },
        select: { id: true, title: true, artistName: true, coverUrl: true },
      })
    : [];
  const trackById = new Map(topTracksRaw.map((t) => [t.id, t]));
  const topTracks = topRows.flatMap((row) => {
    const track = trackById.get(row.trackId);
    return track ? [{ ...track, plays: row._count }] : [];
  });

  const playsByDay = new Map(dayRows.map((row) => [row.day, Number(row.plays)]));
  const byDay: Array<{ day: string; plays: number }> = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(Date.UTC(bounds.fromParts.y, bounds.fromParts.m - 1, bounds.fromParts.d + i));
    const key = isoDayKey(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    byDay.push({ day: key, plays: playsByDay.get(key) ?? 0 });
  }

  const listeners = Number(listenersRow[0]?.n ?? 0);
  const prevListeners = Number(prevListenersRow[0]?.n ?? 0);
  return {
    from: fromKey,
    to: toKey,
    days,
    previous: { from: bounds.prevFromKey, to: bounds.prevToKey },
    totals: { plays, listeners, newUsers },
    previousTotals: { plays: prevPlays, listeners: prevListeners, newUsers: prevNewUsers },
    growth: {
      plays: growth(plays, prevPlays),
      listeners: growth(listeners, prevListeners),
      newUsers: growth(newUsers, prevNewUsers),
    },
    topTracks,
    topArtists: topArtists.map((row) => ({ name: row.name, plays: Number(row.plays), tracks: Number(row.tracks) })),
    sources: sourceRows.map((row) => ({ source: row.source, plays: Number(row.plays), tracks: Number(row.tracks) })),
    byDay,
  };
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

  /**
   * Custom window analytics: pick any Tehran calendar range (default 30 days),
   * compare it with the immediately preceding window of the same length, and
   * rank tracks/artists/sources inside that window only.
   */
  app.get('/api/v1/admin/analytics/range', async (req, reply) => {
    if (!(await requirePermission(req, 'analytics', 'read'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }
    const query = (req.query ?? {}) as { from?: string; to?: string };
    const bounds = resolveRange(query);
    if ('error' in bounds) return reply.code(400).send({ error: bounds.error });
    return computeRange(bounds);
  });

  /** CSV of the same range report, so a monthly review can leave the panel intact. */
  app.get('/api/v1/admin/analytics/export', async (req, reply) => {
    if (!(await requirePermission(req, 'analytics', 'read'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }
    const query = (req.query ?? {}) as { from?: string; to?: string };
    const bounds = resolveRange(query);
    if ('error' in bounds) return reply.code(400).send({ error: bounds.error });
    const data = await computeRange(bounds);
    const lines: string[] = [];
    lines.push(['metric', 'current', 'previous'].map(csvCell).join(','));
    lines.push(['plays', data.totals.plays, data.previousTotals.plays].map(csvCell).join(','));
    lines.push(['listeners', data.totals.listeners, data.previousTotals.listeners].map(csvCell).join(','));
    lines.push(['newUsers', data.totals.newUsers, data.previousTotals.newUsers].map(csvCell).join(','));
    lines.push('');
    lines.push(['day', 'plays'].map(csvCell).join(','));
    for (const d of data.byDay) lines.push([d.day, d.plays].map(csvCell).join(','));
    lines.push('');
    lines.push(['rank', 'trackId', 'title', 'artistName', 'plays'].map(csvCell).join(','));
    data.topTracks.forEach((t, i) => lines.push([i + 1, t.id, t.title, t.artistName, t.plays].map(csvCell).join(',')));
    lines.push('');
    lines.push(['rank', 'artistName', 'plays', 'tracks'].map(csvCell).join(','));
    data.topArtists.forEach((a, i) => lines.push([i + 1, a.name, a.plays, a.tracks].map(csvCell).join(',')));
    lines.push('');
    lines.push(['source', 'plays', 'tracks'].map(csvCell).join(','));
    for (const s of data.sources) lines.push([s.source, s.plays, s.tracks].map(csvCell).join(','));
    const csv = '\uFEFF' + lines.join('\r\n');
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="analytics-${data.from}-${data.to}.csv"`)
      .send(csv);
  });
}
