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
export async function mergeTracks(keepId: string, mergeIds: string[], opts: { dryRun?: boolean } = {}) {
  const ids = [...new Set(mergeIds)].filter((id) => id && id !== keepId);
  if (!keepId || ids.length === 0) return null;
  const keep = await prisma.track.findUnique({ where: { id: keepId } });
  const merged = await prisma.track.findMany({ where: { id: { in: ids } } });
  if (!keep || merged.length === 0) return null;
  const mergedIds = merged.map((m) => m.id);

  if (opts.dryRun) {
    const [plays, likes, playlistItems, roomQueue, profileLikes, profilePlays, variants, downloads] = await Promise.all([
      prisma.playEvent.count({ where: { trackId: { in: mergedIds } } }),
      prisma.like.count({ where: { trackId: { in: mergedIds } } }),
      prisma.playlistItem.count({ where: { trackId: { in: mergedIds } } }),
      prisma.roomQueueItem.count({ where: { trackId: { in: mergedIds } } }),
      prisma.profileLike.count({ where: { trackId: { in: mergedIds } } }),
      prisma.profilePlay.count({ where: { trackId: { in: mergedIds } } }),
      prisma.trackVariant.count({ where: { trackId: { in: mergedIds } } }),
      prisma.downloadTask.count({ where: { trackId: { in: mergedIds } } }),
    ]);
    return {
      keep: { id: keep.id, title: keep.title, artistName: keep.artistName },
      merged: merged.length,
      dryRun: true,
      moved: { plays, likes, playlistItems, roomQueue, profileLikes, profilePlays, variants, downloads },
    };
  }

  // One transaction: a failure halfway through used to leave half the
  // references moved and the rest cascade-deleted when the row went away.
  const moved = await prisma.$transaction(async (tx) => {
    let plays = 0, likes = 0, items = 0, rooms = 0, profileLikes = 0, profilePlays = 0, variants = 0, downloads = 0;
    for (const id of mergedIds) {
      plays += (await tx.playEvent.updateMany({ where: { trackId: id }, data: { trackId: keepId } })).count;

      const mLikes = await tx.like.findMany({ where: { trackId: id } });
      for (const l of mLikes) {
        const exists = await tx.like.findUnique({ where: { userId_trackId: { userId: l.userId, trackId: keepId } } });
        if (exists) await tx.like.delete({ where: { userId_trackId: { userId: l.userId, trackId: id } } });
        else await tx.like.update({ where: { userId_trackId: { userId: l.userId, trackId: id } }, data: { trackId: keepId } });
      }
      likes += mLikes.length;

      const mItems = await tx.playlistItem.findMany({ where: { trackId: id } });
      for (const it of mItems) {
        const exists = await tx.playlistItem.findUnique({ where: { playlistId_trackId: { playlistId: it.playlistId, trackId: keepId } } });
        if (exists) await tx.playlistItem.delete({ where: { id: it.id } });
        else await tx.playlistItem.update({ where: { id: it.id }, data: { trackId: keepId } });
      }
      items += mItems.length;

      // Family profiles hang off the track with the same composite unique; a
      // plain cascade delete silently erased a member's likes and history.
      const mProfileLikes = await tx.profileLike.findMany({ where: { trackId: id } });
      for (const l of mProfileLikes) {
        const exists = await tx.profileLike.findUnique({ where: { profileId_trackId: { profileId: l.profileId, trackId: keepId } } });
        if (exists) await tx.profileLike.delete({ where: { profileId_trackId: { profileId: l.profileId, trackId: id } } });
        else await tx.profileLike.update({ where: { profileId_trackId: { profileId: l.profileId, trackId: id } }, data: { trackId: keepId } });
      }
      profileLikes += mProfileLikes.length;

      profilePlays += (await tx.profilePlay.updateMany({ where: { trackId: id }, data: { trackId: keepId } })).count;

      const mVariants = await tx.trackVariant.findMany({ where: { trackId: id } });
      for (const v of mVariants) {
        const exists = await tx.trackVariant.findUnique({ where: { trackId_url: { trackId: keepId, url: v.url } } });
        if (exists) await tx.trackVariant.delete({ where: { id: v.id } });
        else await tx.trackVariant.update({ where: { id: v.id }, data: { trackId: keepId } });
      }
      variants += mVariants.length;

      rooms += (await tx.roomQueueItem.updateMany({ where: { trackId: id }, data: { trackId: keepId } })).count;
      downloads += (await tx.downloadTask.updateMany({ where: { trackId: id }, data: { trackId: keepId } })).count;

      await tx.track.delete({ where: { id } });
    }
    return { plays, likes, playlistItems: items, roomQueue: rooms, profileLikes, profilePlays, variants, downloads };
  });

  return {
    keep: { id: keep.id, title: keep.title, artistName: keep.artistName },
    merged: merged.length,
    dryRun: false,
    moved,
  };
}

export function registerDuplicateRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/duplicates', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { clusters: await detectDuplicates() };
  });

  app.post('/api/v1/admin/duplicates/merge', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { keepId, mergeIds, dryRun } = (req.body ?? {}) as { keepId?: string; mergeIds?: string[]; dryRun?: boolean };
    if (!keepId || !Array.isArray(mergeIds) || mergeIds.length === 0) return reply.code(400).send({ error: 'keepId و mergeIds لازم است.' });
    const result = await mergeTracks(keepId, mergeIds, { dryRun: dryRun === true });
    if (!result) return reply.code(404).send({ error: 'تِرکی برای ادغام پیدا نشد.' });
    // A dry run must not claim the merge happened in the audit trail.
    if (!result.dryRun) await auditFromReq(req, 'track.merge', { type: 'track', id: keepId }, undefined, result);
    return { ok: true, ...result };
  });
}
