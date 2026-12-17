/**
 * Recommendations from real listening history — no fake "trending" rows.
 *
 * The co-play score is deliberately simple and explainable: if many listeners
 * played track A and track B in the same window, B is a candidate when a user
 * has been playing A. Aggregate globally for the public "similar" rail, and
 * scoped to the caller's own history for the personal rail.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasPersonalAccess } from './acl';

export interface PlayRow { userId: string | null; trackId: string; playedAt: Date }

/**
 * Count how often each non-seed track appears in the same user's history as a
 * seed track. A user is counted once per pair no matter how many times they
 * replayed either side, so a single obsessive listener cannot dominate.
 */
export function coPlayScores(seeds: readonly string[], rows: readonly PlayRow[]): Map<string, number> {
  const seedSet = new Set(seeds);
  const seedUsers = new Set<string>();
  for (const row of rows) {
    if (row.userId && seedSet.has(row.trackId)) seedUsers.add(row.userId);
  }
  const scores = new Map<string, number>();
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.userId || !seedUsers.has(row.userId) || seedSet.has(row.trackId)) continue;
    const key = `${row.userId}:${row.trackId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    scores.set(row.trackId, (scores.get(row.trackId) ?? 0) + 1);
  }
  return scores;
}

/** Highest scoring ids first; `exclude` removes already-heard/seed tracks. */
export function rankScores(scores: Map<string, number>, exclude: readonly string[], limit: number): string[] {
  const skip = new Set(exclude);
  return [...scores.entries()]
    .filter(([id, count]) => !skip.has(id) && count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, Math.max(0, Math.min(100, limit)))
    .map(([id]) => id);
}

const TRACK_SELECT = {
  id: true, title: true, artistName: true, coverUrl: true, duration: true,
} as const;

async function hydrate(ids: string[]) {
  const rows = await prisma.track.findMany({ where: { id: { in: ids }, hiddenFromPublic: false }, select: TRACK_SELECT });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id)).filter((row): row is NonNullable<typeof row> => !!row);
}

function clampLimit(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : 25;
  return Number.isFinite(n) ? Math.min(100, Math.max(1, Math.trunc(n))) : 25;
}

export async function registerRecommendationRoutes(app: FastifyInstance) {
  /** Public: tracks often played by listeners of this track. */
  app.get('/api/v1/tracks/:id/similar', async (req, reply) => {
    const { id } = req.params as { id: string };
    // A bogus id answers 404 like the radio endpoints instead of 200 + an empty
    // list, which the client could not tell from "no neighbours yet".
    const seed = await prisma.track.findFirst({ where: { id, hiddenFromPublic: false }, select: { id: true } });
    if (!seed) return reply.code(404).send({ error: 'آهنگ یافت نشد.' });
    const limit = clampLimit((req.query as { limit?: string } | undefined)?.limit);
    const recent = await prisma.playEvent.findMany({
      where: { playedAt: { gte: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) } },
      select: { userId: true, trackId: true, playedAt: true },
      take: 4000,
      orderBy: { playedAt: 'desc' },
    });
    const ids = rankScores(coPlayScores([id], recent as PlayRow[]), [id], limit);
    return { tracks: await hydrate(ids) };
  });

  /** Personal: based on the caller's own recent plays, never another user's. */
  app.get('/api/v1/me/recommendations', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasPersonalAccess(user)) return reply.code(401).send({ error: 'unauthenticated' });
    const limit = clampLimit((req.query as { limit?: string } | undefined)?.limit);
    const mine = await prisma.playEvent.findMany({
      where: { userId: user.id, playedAt: { gte: new Date(Date.now() - 180 * 24 * 60 * 60 * 1000) } },
      select: { trackId: true, playedAt: true },
      take: 100,
      orderBy: { playedAt: 'desc' },
    });
    const seeds = [...new Set(mine.map((row) => row.trackId))].slice(0, 20);
    if (seeds.length === 0) return { tracks: [] };
    const others = await prisma.playEvent.findMany({
      where: {
        userId: { not: user.id },
        playedAt: { gte: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) },
      },
      select: { userId: true, trackId: true, playedAt: true },
      take: 4000,
      orderBy: { playedAt: 'desc' },
    });
    const ids = rankScores(coPlayScores(seeds, others as PlayRow[]), seeds, limit);
    return { tracks: await hydrate(ids) };
  });
}
