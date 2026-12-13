/**
 * Blend Playlist Generator — smart collaborative 50-50 mix between two listeners.
 * Aggregates listening history (play events) and liked tracks from both users,
 * computes taste overlap percentage, and generates an interleaved collaborative playlist.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasPersonalWrite } from './acl';
import { publicTrack } from './lib';

export interface BlendResult {
  playlist: {
    id: string;
    title: string;
    description: string | null;
    isPublic: boolean;
    tasteMatchPercent: number;
    sharedTracksCount: number;
    items: Array<{
      id: string;
      position: number;
      track: ReturnType<typeof publicTrack>;
    }>;
  };
  tasteMatchPercent: number;
  sharedTracksCount: number;
}

export function computeTasteMatch(poolA: string[], poolB: string[]): number {
  if (poolA.length === 0 && poolB.length === 0) return 50;
  if (poolA.length === 0 || poolB.length === 0) return 30;

  const setB = new Set(poolB);
  const shared = poolA.filter((id) => setB.has(id));
  const union = new Set([...poolA, ...poolB]).size;

  if (union === 0) return 50;
  const ratio = shared.length / Math.min(poolA.length, poolB.length);
  // Scale gracefully: minimum 25%, maximum 99%
  return Math.min(99, Math.max(25, Math.round(25 + ratio * 74)));
}

export function interleaveBlendTracks(
  shared: string[],
  uniqueA: string[],
  uniqueB: string[],
  fallback: string[],
  maxTotal = 30,
): string[] {
  const result: string[] = [];
  const added = new Set<string>();

  const pushTrack = (id: string) => {
    if (!added.has(id) && result.length < maxTotal) {
      added.add(id);
      result.push(id);
    }
  };

  // 1. Prioritize shared favorites first (up to half maxTotal)
  for (const id of shared) {
    if (result.length >= Math.floor(maxTotal / 2)) break;
    pushTrack(id);
  }

  // 2. Alternating 50-50 mix of user unique favorites
  const maxPairs = Math.max(uniqueA.length, uniqueB.length);
  for (let i = 0; i < maxPairs && result.length < maxTotal; i++) {
    if (i < uniqueA.length) pushTrack(uniqueA[i]!);
    if (i < uniqueB.length) pushTrack(uniqueB[i]!);
  }

  // 3. Fallback fill if libraries are small
  for (const id of fallback) {
    if (result.length >= maxTotal) break;
    pushTrack(id);
  }

  return result;
}

export async function registerBlendRoutes(app: FastifyInstance) {
  app.post('/api/v1/playlists/blend', {
    schema: {
      body: {
        type: 'object',
        required: ['targetUserId'],
        properties: {
          targetUserId: { type: 'string', minLength: 1 },
          title: { type: 'string', maxLength: 100 },
        },
      },
    },
  }, async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'personal:write scope required' });

    const { targetUserId, title } = (req.body ?? {}) as { targetUserId: string; title?: string };

    const rawTarget = targetUserId.trim();
    const targetUser = await prisma.user.findFirst({
      where: { OR: [{ id: rawTarget }, { username: { equals: rawTarget, mode: 'insensitive' } }] },
      select: { id: true, displayName: true, showActivity: true },
    });
    if (!targetUser) {
      return reply.code(404).send({ error: 'کاربر مورد نظر یافت نشد.' });
    }
    if (targetUser.id === user.id) {
      return reply.code(400).send({ error: 'امکان ایجاد Blend با حساب کاربری خودتان وجود ندارد.' });
    }
    // Blending reads the other listener's likes and play history; that is a
    // consent decision the target owns through `showActivity`, so honour it
    // rather than mining an account that never opted in.
    if (!targetUser.showActivity) {
      return reply.code(403).send({ error: 'این کاربر نمایش فعالیت شنیداری‌اش را غیرفعال کرده است.' });
    }

    // 1. Gather User A taste profile (likes + top plays)
    const [likesA, playsA] = await Promise.all([
      prisma.like.findMany({ where: { userId: user.id }, select: { trackId: true }, orderBy: { createdAt: 'desc' }, take: 40 }),
      prisma.playEvent.groupBy({
        by: ['trackId'],
        where: { userId: user.id },
        _count: { trackId: true },
        orderBy: { _count: { trackId: 'desc' } },
        take: 40,
      }),
    ]);

    // 2. Gather User B taste profile
    const [likesB, playsB] = await Promise.all([
      prisma.like.findMany({ where: { userId: targetUser.id }, select: { trackId: true }, orderBy: { createdAt: 'desc' }, take: 40 }),
      prisma.playEvent.groupBy({
        by: ['trackId'],
        where: { userId: targetUser.id },
        _count: { trackId: true },
        orderBy: { _count: { trackId: 'desc' } },
        take: 40,
      }),
    ]);

    // Ordered distinct track IDs
    const poolA = Array.from(new Set([...likesA.map((l) => l.trackId), ...playsA.map((p) => p.trackId)]));
    const poolB = Array.from(new Set([...likesB.map((l) => l.trackId), ...playsB.map((p) => p.trackId)]));

    const setB = new Set(poolB);
    const setA = new Set(poolA);

    const shared = poolA.filter((id) => setB.has(id));
    const uniqueA = poolA.filter((id) => !setB.has(id));
    const uniqueB = poolB.filter((id) => !setA.has(id));

    const tasteMatchPercent = computeTasteMatch(poolA, poolB);

    // Catalog fallback if user libraries are sparse
    let fallbacks: string[] = [];
    if (shared.length + uniqueA.length + uniqueB.length < 15) {
      const topTracks = await prisma.track.findMany({
        where: { hasMeasuredStream: true, hiddenFromPublic: false },
        select: { id: true },
        take: 30,
        orderBy: { createdAt: 'desc' },
      });
      fallbacks = topTracks.map((t) => t.id);
    }

    const blendedTrackIds = interleaveBlendTracks(shared, uniqueA, uniqueB, fallbacks, 30);

    const playlistTitle = title?.trim() || `میکس مشترک ${user.displayName} و ${targetUser.displayName}`;
    const description = `پلی‌لیست ترکیبی هوشمند (Blend) با ${tasteMatchPercent}٪ تشابه سلیقه شنیداری.`;

    // Persist as a collaborative playlist
    const playlist = await prisma.playlist.create({
      data: {
        ownerId: user.id,
        title: playlistTitle,
        description,
        isPublic: false,
        members: {
          create: [{ userId: targetUser.id, role: 'editor' }],
        },
        items: {
          create: blendedTrackIds.map((trackId, idx) => ({
            trackId,
            position: idx + 1,
          })),
        },
      },
      include: {
        items: {
          orderBy: { position: 'asc' },
          include: { track: true },
        },
      },
    });

    return reply.code(201).send({
      playlist: {
        id: playlist.id,
        title: playlist.title,
        description: playlist.description,
        isPublic: playlist.isPublic,
        tasteMatchPercent,
        sharedTracksCount: shared.length,
        items: playlist.items.map((i) => ({
          id: i.id,
          position: i.position,
          track: publicTrack(i.track),
        })),
      },
      tasteMatchPercent,
      sharedTracksCount: shared.length,
    });
  });
}
