import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { auditFromReq } from './audit';
import { requirePermission } from './acl';
import { normalizeFa, skeleton } from './lib/search-core';

/**
 * Duplicate detection + approval queue (docs/ADMIN.md §3 — "merge duplicates,
 * low-confidence approval queue").
 *
 * The archive enforces `@@unique([title, artistName])`, so true identical rows
 * can't exist; what *does* accumulate are spelling/punctuation variants of the
 * same recording ("كتاب‌ها" vs "کتاب ها", "Track (Remastered)" vs "Track"). This
 * groups tracks by the consonant skeleton of title+artist and hands the admin a
 * review list — merging is always an explicit, audited human decision, never
 * automatic.
 */

type TrackRow = {
  id: string;
  title: string;
  artistName: string;
  duration: number;
  source: string;
  qualityBitrate: number;
  hasMeasuredStream: boolean;
  createdAt: Date;
  _count: { playEvents: number; likes: number; playlistItems: number };
};

export type DuplicateCluster = {
  key: string;
  confidence: 'likely';
  tracks: Array<{
    id: string; title: string; artistName: string; duration: number; source: string;
    bitrate: number; hasStream: boolean; plays: number; likes: number; inPlaylists: number; createdAt: Date;
  }>;
};

export async function detectDuplicates(): Promise<DuplicateCluster[]> {
  const tracks = (await prisma.track.findMany({
    select: {
      id: true, title: true, artistName: true, duration: true, source: true,
      qualityBitrate: true, hasMeasuredStream: true, createdAt: true,
      _count: { select: { playEvents: true, likes: true, playlistItems: true } },
    },
    orderBy: { createdAt: 'asc' },
    take: 10000,
  })) as TrackRow[];

  const groups = new Map<string, TrackRow[]>();
  for (const t of tracks) {
    const key = `${skeleton(normalizeFa(t.title))}|${skeleton(normalizeFa(t.artistName))}`;
    if (key === '|') continue; // both sides empty — not a signal
    const g = groups.get(key);
    if (g) g.push(t);
    else groups.set(key, [t]);
  }

  return [...groups.entries()]
    .filter(([, g]) => g.length > 1)
    .map(([key, g]) => ({
      key,
      confidence: 'likely' as const,
      tracks: g.map((t) => ({
        id: t.id, title: t.title, artistName: t.artistName, duration: t.duration, source: t.source,
        bitrate: t.qualityBitrate, hasStream: t.hasMeasuredStream, plays: t._count.playEvents,
        likes: t._count.likes, inPlaylists: t._count.playlistItems, createdAt: t.createdAt,
      })),
    }))
    .sort((a, b) => b.tracks.length - a.tracks.length);
}

/**
 * Merge `mergeIds` into `keepId`: every reference (play events, likes, playlist
 * items, room queues) is re-pointed at the canonical track, honouring the
 * composite uniques, then the merged rows are deleted. Returns a movement report.
 */
export async function mergeTracks(keepId: string, mergeIds: string[]) {
  const ids = [...new Set(mergeIds)].filter((id) => id && id !== keepId);
  if (!keepId || ids.length === 0) return null;
  const keep = await prisma.track.findUnique({ where: { id: keepId } });
  const merged = await prisma.track.findMany({ where: { id: { in: ids } } });
  if (!keep || merged.length === 0) return null;

  let plays = 0, likes = 0, items = 0, rooms = 0;
  for (const m of merged) {
    plays += (await prisma.playEvent.updateMany({ where: { trackId: m.id }, data: { trackId: keepId } })).count;

    const mLikes = await prisma.like.findMany({ where: { trackId: m.id } });
    for (const l of mLikes) {
      const exists = await prisma.like.findUnique({ where: { userId_trackId: { userId: l.userId, trackId: keepId } } });
      if (exists) await prisma.like.delete({ where: { userId_trackId: { userId: l.userId, trackId: m.id } } });
      else await prisma.like.update({ where: { userId_trackId: { userId: l.userId, trackId: m.id } }, data: { trackId: keepId } });
    }
    likes += mLikes.length;

    const mItems = await prisma.playlistItem.findMany({ where: { trackId: m.id } });
    for (const it of mItems) {
      const exists = await prisma.playlistItem.findUnique({ where: { playlistId_trackId: { playlistId: it.playlistId, trackId: keepId } } });
      if (exists) await prisma.playlistItem.delete({ where: { id: it.id } });
      else await prisma.playlistItem.update({ where: { id: it.id }, data: { trackId: keepId } });
    }
    items += mItems.length;

    rooms += (await prisma.roomQueueItem.updateMany({ where: { trackId: m.id }, data: { trackId: keepId } })).count;

    await prisma.downloadTask.updateMany({ where: { trackId: m.id }, data: { trackId: keepId } }).catch(() => null);
    await prisma.track.delete({ where: { id: m.id } });
  }

  return {
    keep: { id: keep.id, title: keep.title, artistName: keep.artistName },
    merged: merged.length,
    moved: { plays, likes, playlistItems: items, roomQueue: rooms },
  };
}

export function registerDuplicateRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/duplicates', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { clusters: await detectDuplicates() };
  });

  app.post('/api/v1/admin/duplicates/merge', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { keepId, mergeIds } = (req.body ?? {}) as { keepId?: string; mergeIds?: string[] };
    if (!keepId || !Array.isArray(mergeIds) || mergeIds.length === 0) return reply.code(400).send({ error: 'keepId و mergeIds لازم است.' });
    const result = await mergeTracks(keepId, mergeIds);
    if (!result) return reply.code(404).send({ error: 'تِرکی برای ادغام پیدا نشد.' });
    await auditFromReq(req, 'track.merge', { type: 'track', id: keepId }, undefined, result);
    return { ok: true, ...result };
  });
}
