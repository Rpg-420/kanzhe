/**
 * Archive-on-play for resolver / remote tracks.
 *
 * When `audio-cache` has just warmed a playable local file for a non-local track
 * (resolver rows, remote hosts), the same bytes are content-addressed and
 * ingressed into the archive (MediaObject + PENDING replicas for Hot/Master) so
 * the next play can be served directly from Hot/CDN instead of being resolved
 * and relayed through the origin again.
 *
 * Best-effort by design: it never throws into the stream path and skips silently
 * when no storage backend is configured (the default install).
 */
import fsp from 'node:fs/promises';
import { audioCachePath } from '../audio-cache';
import { prisma } from '../db';
import { ingestAudioFile, defaultIngestBackends, type IngestBackends } from './ingest';
import { syncReplicaRow } from './worker';

const MIN_ARCHIVABLE_BYTES = 64 * 1024;
const inFlight = new Set<string>();

export interface ArchiveResult {
  result: 'archived' | 'skipped' | 'no-backend' | 'no-file' | 'failed';
  objectId?: string;
  reason?: string;
}

export async function archiveCachedAudioForTrack(
  trackId: string,
  cacheKey: string,
  opts: { backends?: IngestBackends; upload?: boolean } = {},
): Promise<ArchiveResult> {
  if (inFlight.has(trackId)) return { result: 'skipped', reason: 'already in flight' };
  inFlight.add(trackId);
  try {
    const track = await prisma.track.findUnique({
      where: { id: trackId },
      select: { id: true, mediaObjectId: true, streamUrl: true },
    });
    if (!track) return { result: 'skipped', reason: 'unknown track' };
    if (track.mediaObjectId) return { result: 'skipped', reason: 'already archived' };
    // Local-file rows are ingested by the migration pipeline, not on play.
    if (track.streamUrl.startsWith('/api/v1/media/')) return { result: 'skipped', reason: 'local track' };

    const backends = opts.backends ?? defaultIngestBackends();
    if (!backends.hot && !backends.master) return { result: 'no-backend' };

    const cachedPath = audioCachePath(cacheKey, 'mp3');
    const st = await fsp.stat(cachedPath).catch(() => null);
    if (!st?.isFile() || st.size < MIN_ARCHIVABLE_BYTES) return { result: 'no-file' };

    const ingested = await ingestAudioFile({ filePath: cachedPath, trackId, backends });
    if (opts.upload !== false) {
      const map: Record<string, typeof backends.hot> = {};
      if (backends.hot) map[backends.hot.name] = backends.hot;
      if (backends.master) map[backends.master.name] = backends.master;
      for (const replica of ingested.replicas) {
        if (replica.status === 'READY') continue;
        await syncReplicaRow(replica.id, { backends: map, sourcePath: cachedPath });
      }
    }
    return { result: 'archived', objectId: ingested.objectId };
  } catch (err) {
    return { result: 'failed', reason: (err as Error)?.message?.slice(0, 200) };
  } finally {
    inFlight.delete(trackId);
  }
}
