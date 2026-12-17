import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { prisma } from './db';
import { auditFromReq } from './audit';
import { requirePermission } from './acl';
import { asBool } from './lib';
import { normalizeFa, skeleton } from './lib/search-core';
import {
  approvalRequiredNow,
  buildApprovalRequest,
  checkExecutionApproval,
  consumeExecutionApproval,
  proposeDestructiveApproval,
} from './approval-gate';

/** Same quarantine directory the single-track delete route uses. */
const QUARANTINE_DIR = path.resolve(process.cwd(), '.quarantine');
const QUARANTINE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function quarantineFile(id: string): string | null {
  if (!QUARANTINE_ID.test(id)) return null;
  const file = path.resolve(QUARANTINE_DIR, `${id}.json`);
  return file.startsWith(QUARANTINE_DIR + path.sep) ? file : null;
}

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

export type TrackRow = {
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

/** Approval kind for the destructive duplicate-merge route. */
export const DUPLICATE_MERGE_APPROVAL_KIND = 'duplicates.merge';

/**
 * Canonical, DB-free description of a merge — the exact plan an approval is
 * bound to. Mirrors mergeTracks' own normalisation (drop duplicates, blanks and
 * the keep id) and sorts, so the same merge always hashes to the same
 * resourceId regardless of the order mergeIds arrived in.
 */
export function duplicateMergePlan(keepId: string, mergeIds: readonly string[]) {
  return {
    keepId,
    mergeIds: [...new Set(mergeIds)]
      .filter((id) => typeof id === 'string' && id !== '' && id !== keepId)
      .sort(),
  };
}

/**
 * How far two durations may differ and still describe the same recording:
 * 4% of the shorter one, with a 6-second floor. 4% covers the padding a lossy
 * encoder/muxer adds (a 3:12 track routinely lands at 3:12.4, and re-encodes
 * drift by a second), while 6 s keeps a short track tolerant too. A 3:12 studio
 * take and its 5:40 live take fall outside it by a wide margin — the old
 * skeleton-only grouping merged exactly those two.
 */
export function durationWindow(a: number, b: number): number {
  return Math.max(6, Math.round(0.04 * Math.min(a, b)));
}

/**
 * Duration compatibility for clustering. `duration` is seconds and `0` means
 * "unknown" (a row stored before metadata was read, or an unprobed import).
 *
 * A zero on either side keeps the *old* behaviour and stays grouped: an unknown
 * duration is not evidence of a different arrangement, and dropping such a row
 * would hide the pairing most likely to be a broken re-import of the same song.
 */
export function durationsCompatible(a: number, b: number): boolean {
  const known = (n: number) => Number.isFinite(n) && n > 0;
  if (!known(a) || !known(b)) return true;
  return Math.abs(a - b) <= durationWindow(a, b);
}

/** Sort key for clustering: unknown durations first so they group broadly. */
function durationOf(track: TrackRow): number {
  return Number.isFinite(track.duration) && track.duration > 0 ? track.duration : 0;
}

/**
 * Pure clustering half of `detectDuplicates`: group tracks by the consonant
 * skeleton of title+artist, drop rows whose key carries no signal (both sides
 * fold empty), keep only groups of two or more, and order the clusters by size
 * so the biggest suspected-duplicate set is reviewed first. No DB, no I/O —
 * fully unit-testable.
 *
 * Within one skeleton, arrangement length decides: tracks are sorted by duration
 * and each joins the first sub-cluster whose *anchor* (its shortest member —
 * unknown durations sort first and anchor the broadest group) is duration-
 * compatible with it. Anchoring on the first member rather than chaining from
 * the previous one bounds the window, so 200 s, 204 s, 208 s, 212 s cannot all
 * ride one drift chain into a single merge suggestion.
 */
export function clusterDuplicateTracks(tracks: TrackRow[]): DuplicateCluster[] {
  const groups = new Map<string, TrackRow[]>();
  for (const t of tracks) {
    const key = `${skeleton(normalizeFa(t.title))}|${skeleton(normalizeFa(t.artistName))}`;
    if (key === '|') continue; // both sides empty — not a signal
    const g = groups.get(key);
    if (g) g.push(t);
    else groups.set(key, [t]);
  }

  const clusters: DuplicateCluster[] = [];
  const usedKeys = new Set<string>();
  for (const [groupKey, group] of groups) {
    if (group.length < 2) continue;
    const ordered = [...group].sort(
      (a, b) => durationOf(a) - durationOf(b) || a.createdAt.getTime() - b.createdAt.getTime(),
    );
    const subclusters: Array<{ anchor: number; rows: TrackRow[] }> = [];
    for (const track of ordered) {
      const duration = durationOf(track);
      const match = subclusters.find((sub) => durationsCompatible(sub.anchor, duration));
      if (match) match.rows.push(track);
      else subclusters.push({ anchor: duration, rows: [track] });
    }

    for (const sub of subclusters) {
      // A sub-cluster split off from a multi-row skeleton is kept even when it
      // ends up with one member: "same folded title+artist, a different
      // arrangement length" is a finding the reviewer should see, and the panel
      // already counts only clusters with more than one track. A skeleton group
      // with a single row was never a finding at all (skipped above).
      //
      // The skeleton alone no longer identifies a cluster, so the key names the
      // arrangement length too — the panel uses it as a stable row id.
      const base = `${groupKey}#${Math.round(sub.anchor)}`;
      let key = base;
      for (let n = 2; usedKeys.has(key); n += 1) key = `${base}-${n}`;
      usedKeys.add(key);
      clusters.push({
        key,
        confidence: 'likely' as const,
        tracks: sub.rows.map((t) => ({
          id: t.id, title: t.title, artistName: t.artistName, duration: t.duration, source: t.source,
          bitrate: t.qualityBitrate, hasStream: t.hasMeasuredStream, plays: t._count.playEvents,
          likes: t._count.likes, inPlaylists: t._count.playlistItems, createdAt: t.createdAt,
        })),
      });
    }
  }

  return clusters.sort((a, b) => b.tracks.length - a.tracks.length);
}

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

  return clusterDuplicateTracks(tracks);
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
    const [plays, likes, playlistItems, roomQueue, profileLikes, profilePlays, variants, downloads, trackArtists, trackComments, scrobbles, podcastEpisodes, deviceSyncs] = await Promise.all([
      prisma.playEvent.count({ where: { trackId: { in: mergedIds } } }),
      prisma.like.count({ where: { trackId: { in: mergedIds } } }),
      prisma.playlistItem.count({ where: { trackId: { in: mergedIds } } }),
      prisma.roomQueueItem.count({ where: { trackId: { in: mergedIds } } }),
      prisma.profileLike.count({ where: { trackId: { in: mergedIds } } }),
      prisma.profilePlay.count({ where: { trackId: { in: mergedIds } } }),
      prisma.trackVariant.count({ where: { trackId: { in: mergedIds } } }),
      prisma.downloadTask.count({ where: { trackId: { in: mergedIds } } }),
      prisma.trackArtist.count({ where: { trackId: { in: mergedIds } } }),
      prisma.trackComment.count({ where: { trackId: { in: mergedIds } } }),
      prisma.scrobble.count({ where: { trackId: { in: mergedIds } } }),
      prisma.podcastEpisode.count({ where: { trackId: { in: mergedIds } } }),
      prisma.deviceSync.count({ where: { trackId: { in: mergedIds } } }),
    ]);
    return {
      keep: { id: keep.id, title: keep.title, artistName: keep.artistName },
      merged: merged.length,
      dryRun: true,
      moved: {
        plays, likes, playlistItems, roomQueue, profileLikes, profilePlays, variants, downloads,
        trackArtists, trackComments, scrobbles, podcastEpisodes, deviceSyncs,
      },
    };
  }

  // One transaction: a failure halfway through used to leave half the
  // references moved and the rest cascade-deleted when the row went away.
  const moved = await prisma.$transaction(async (tx) => {
    let plays = 0, likes = 0, items = 0, rooms = 0, profileLikes = 0, profilePlays = 0, variants = 0, downloads = 0;
    let trackArtists = 0, trackComments = 0, scrobbles = 0, podcastEpisodes = 0, deviceSyncs = 0;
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
      trackComments += (await tx.trackComment.updateMany({ where: { trackId: id }, data: { trackId: keepId } })).count;
      scrobbles += (await tx.scrobble.updateMany({ where: { trackId: id }, data: { trackId: keepId } })).count;
      podcastEpisodes += (await tx.podcastEpisode.updateMany({ where: { trackId: id }, data: { trackId: keepId } })).count;
      deviceSyncs += (await tx.deviceSync.updateMany({ where: { trackId: id }, data: { trackId: keepId } })).count;

      // TrackArtist has a composite (trackId, artistId) primary key: re-pointing
      // blindly would collide when the canonical row already credits the artist.
      const mCredits = await tx.trackArtist.findMany({ where: { trackId: id } });
      for (const credit of mCredits) {
        const exists = await tx.trackArtist.findUnique({
          where: { trackId_artistId: { trackId: keepId, artistId: credit.artistId } },
        });
        if (exists) {
          await tx.trackArtist.delete({ where: { trackId_artistId: { trackId: id, artistId: credit.artistId } } });
        } else {
          await tx.trackArtist.update({
            where: { trackId_artistId: { trackId: id, artistId: credit.artistId } },
            data: { trackId: keepId },
          });
        }
      }
      trackArtists += mCredits.length;

      // A merge is destructive: keep the full row in the same quarantine the
      // single-track delete uses, so the admin panel can restore it later.
      const file = quarantineFile(id);
      if (file) {
        fs.mkdirSync(QUARANTINE_DIR, { recursive: true });
        const row = merged.find((m) => m.id === id);
        fs.writeFileSync(file, JSON.stringify({ ...row, _quarantinedAt: new Date().toISOString() }, null, 2));
      }

      await tx.track.delete({ where: { id } });
    }
    return {
      plays, likes, playlistItems: items, roomQueue: rooms, profileLikes, profilePlays, variants, downloads,
      trackArtists, trackComments, scrobbles, podcastEpisodes, deviceSyncs,
    };
  });

  return {
    keep: { id: keep.id, title: keep.title, artistName: keep.artistName },
    merged: merged.length,
    dryRun: false,
    quarantinedIds: mergedIds.filter((id) => quarantineFile(id) !== null),
    moved,
  };
}

export function registerDuplicateRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/duplicates', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { clusters: await detectDuplicates() };
  });

  app.post('/api/v1/admin/duplicates/merge', async (req, reply) => {
    const admin = await requirePermission(req, 'tracks', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { keepId, mergeIds, dryRun, approvalId } = (req.body ?? {}) as {
      keepId?: string; mergeIds?: string[]; dryRun?: unknown; approvalId?: unknown;
    };
    if (!keepId || !Array.isArray(mergeIds) || mergeIds.length === 0) return reply.code(400).send({ error: 'keepId و mergeIds لازم است.' });
    const plan = duplicateMergePlan(keepId, mergeIds);
    if (plan.mergeIds.length === 0) return reply.code(400).send({ error: 'ادغام نیاز به حداقل یک آهنگ متفاوت دارد.' });

    const isDryRun = asBool(dryRun, false);
    let consumedApprovalId: string | undefined;
    let pendingApprovalId: string | undefined;

    // A dry run writes nothing, so previewing a merge never needs approval.
    // A real merge follows the same propose → approve → echo-approvalId flow.
    if (!isDryRun && (await approvalRequiredNow())) {
      const expected = buildApprovalRequest(DUPLICATE_MERGE_APPROVAL_KIND, plan);
      if (!approvalId) {
        const approval = await proposeDestructiveApproval(DUPLICATE_MERGE_APPROVAL_KIND, plan, admin.id);
        await auditFromReq(req, 'track.merge.proposal', undefined, undefined, undefined, {
          approvalId: approval.id, kind: DUPLICATE_MERGE_APPROVAL_KIND, resourceId: approval.resourceId, plan,
        });
        return reply.code(202).send({
          requiresApproval: true,
          approvalId: approval.id,
          status: approval.status,
          kind: DUPLICATE_MERGE_APPROVAL_KIND,
          plan,
        });
      }
      const gate = await checkExecutionApproval(approvalId, admin.id, {
        kind: DUPLICATE_MERGE_APPROVAL_KIND,
        hash: expected.hash,
      });
      if (!gate.ok) return reply.code(gate.status).send({ error: gate.error });
      // Consume only after mergeTracks returns a real result: a 404 from a
      // missing/empty plan must not burn the operator's approval.
      pendingApprovalId = gate.approvalId;
    }

    const result = await mergeTracks(plan.keepId, plan.mergeIds, { dryRun: isDryRun });
    if (!result) return reply.code(404).send({ error: 'تِرکی برای ادغام پیدا نشد.' });
    if (pendingApprovalId) {
      if (!(await consumeExecutionApproval(pendingApprovalId))) {
        return reply.code(409).send({ error: 'تأییدیه قبلاً استفاده شده است.' });
      }
      consumedApprovalId = pendingApprovalId;
    }
    // A dry run must not claim the merge happened in the audit trail.
    if (!result.dryRun) await auditFromReq(req, 'track.merge', { type: 'track', id: plan.keepId }, undefined, result, {
      approvalId: consumedApprovalId,
    });
    return { ok: true, ...result };
  });
}
