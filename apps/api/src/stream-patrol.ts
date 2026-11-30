import fs from 'node:fs';
import { prisma } from './db';
import { probeStream } from './lib';
import { searchJioSaavn } from './discover';

/**
 * Stream health patrol.
 *
 * Chart ingestion adds rows faster than anyone can click "scan" in the panel, and
 * every one of those rows is stored `hasMeasuredStream: false` on purpose — the
 * flag is a promise that somebody checked. This is that somebody: the same loop
 * the admin route runs, extracted so a scheduled job can run it daily.
 */

export interface PatrolOptions {
  /** How many tracks to look at this pass. */
  limit?: number;
  /** Only rows never confirmed (the default for the scheduled pass). */
  onlyUnmeasured?: boolean;
  /** Replace a dead stream by searching JioSaavn for the same artist + title. */
  autoRepair?: boolean;
}

export interface PatrolRow {
  id: string;
  title: string;
  artist: string;
  status: 'healthy' | 'dead' | 'repaired';
  newStreamUrl?: string;
}

export interface PatrolResult {
  scanned: number;
  healthy: number;
  dead: number;
  repaired: number;
  results: PatrolRow[];
}

export async function scanStreamHealth(options: PatrolOptions = {}): Promise<PatrolResult> {
  const take = Math.min(Math.max(Number(options.limit) || 20, 1), 100);
  const autoRepair = options.autoRepair ?? false;
  const where = options.onlyUnmeasured ? { hasMeasuredStream: false } : {};

  const tracks = await prisma.track.findMany({
    where,
    select: {
      id: true,
      title: true,
      artistName: true,
      streamUrl: true,
      sourceUrl: true,
      source: true,
      duration: true,
      qualityBitrate: true,
    },
    take,
    orderBy: { createdAt: 'desc' },
  });

  let healthy = 0;
  let dead = 0;
  let repaired = 0;
  const results: PatrolRow[] = [];

  for (const track of tracks) {
    let isOk = false;
    if (track.streamUrl.startsWith('/api/v1/media/') || track.streamUrl.startsWith('/media/')) {
      isOk = Boolean(track.sourceUrl && fs.existsSync(track.sourceUrl));
    } else if (track.streamUrl.startsWith('/')) {
      // Our own resolver paths are relative; probe them through the loopback so the
      // call does not depend on how the API happens to be reachable from outside.
      const base = process.env.JAMIO_INTERNAL_BASE ?? `http://127.0.0.1:${process.env.PORT ?? 4001}`;
      isOk = await probeStream(`${base}${track.streamUrl}`).catch(() => false);
    } else if (track.streamUrl.startsWith('http://') || track.streamUrl.startsWith('https://')) {
      isOk = await probeStream(track.streamUrl).catch(() => false);
    }

    if (isOk) {
      healthy += 1;
      await prisma.track.update({ where: { id: track.id }, data: { hasMeasuredStream: true } }).catch(() => {});
      results.push({ id: track.id, title: track.title, artist: track.artistName, status: 'healthy' });
      continue;
    }

    let didRepair = false;
    if (autoRepair) {
      try {
        const matches = await searchJioSaavn(`${track.artistName} ${track.title}`, 3);
        for (const match of matches) {
          if (!match.streamUrl) continue;
          if (!(await probeStream(match.streamUrl).catch(() => false))) continue;
          const candidateSourceId = `jiosaavn-${match.id}`;
          const conflict = await prisma.track.findUnique({ where: { sourceId: candidateSourceId }, select: { id: true } });
          await prisma.track
            .update({
              where: { id: track.id },
              data: {
                streamUrl: match.streamUrl,
                hasMeasuredStream: true,
                duration: match.duration || track.duration,
                qualityBitrate: match.bitrate || track.qualityBitrate,
                source: 'JIOSAAVN',
                ...(conflict && conflict.id !== track.id ? {} : { sourceId: candidateSourceId }),
              },
            })
            .catch(() => {});
          repaired += 1;
          didRepair = true;
          results.push({ id: track.id, title: track.title, artist: track.artistName, status: 'repaired', newStreamUrl: match.streamUrl });
          break;
        }
      } catch {
        // A failed repair lookup is not a reason to fail the pass.
      }
    }

    if (!didRepair) {
      dead += 1;
      await prisma.track.update({ where: { id: track.id }, data: { hasMeasuredStream: false } }).catch(() => {});
      results.push({ id: track.id, title: track.title, artist: track.artistName, status: 'dead' });
    }
  }

  return { scanned: tracks.length, healthy, dead, repaired, results };
}
