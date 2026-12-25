import fs from 'node:fs';
import { prisma } from './db';
import { hotUrlForObject } from './storage/serve';
import { probeStreamDetails } from './lib';
import { resolutionKeyFor } from './lib/resolution-key';
import { searchJioSaavn, sourceIdPrefix } from './discover';

/**
 * Stream health patrol.
 *
 * Chart ingestion adds rows faster than anyone can click "scan" in the panel, and
 * every one of those rows is stored `hasMeasuredStream: false` on purpose — the
 * flag is a promise that somebody checked. This is that somebody: the same loop
 * the admin route runs, extracted so a scheduled job can run it daily.
 *
 * A third outcome exists beside healthy/dead: a resolver URL (`/discover/...`) is
 * only meaningful at play time and resolving it here costs 20-40 s and can fail
 * transiently, so the patrol never calls such a row dead. It probes the cached
 * resolution when one exists and otherwise leaves the row for the stream route,
 * which marks a track measured the moment it actually serves its audio.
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
  status: 'healthy' | 'dead' | 'unchecked' | 'repaired';
  newStreamUrl?: string;
}

export interface PatrolResult {
  scanned: number;
  healthy: number;
  dead: number;
  unchecked: number;
  repaired: number;
  results: PatrolRow[];
}

// Must match stream.ts's LOCAL_MEDIA_PREFIX: stream.ts answers 403 for any
// other root-relative target (including legacy `/media/...` rows).
export const LOCAL_PREFIXES = ['/api/v1/media/'];
const RESOLVER_PREFIX = '/api/v1/discover/';

/** The direct URL behind a resolver path, when the cache already knows one. */
async function cachedResolutionFor(streamUrl: string): Promise<string | null> {
  const query = resolutionKeyFor(streamUrl);
  if (!query) return null;
  const row = await prisma.streamResolution
    .findUnique({ where: { query }, select: { streamUrl: true } })
    .catch(() => null);
  return row?.streamUrl ?? null;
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
      mediaObjectId: true,
    },
    take,
    // Never-probed rows first, then the least recently probed: a row that keeps
    // failing rotates to the back of the queue instead of being retried forever
    // while older rows are never reached.
    orderBy: options.onlyUnmeasured
      ? [{ lastProbedAt: { sort: 'asc', nulls: 'first' } }]
      : [{ createdAt: 'desc' }],
  });

  let healthy = 0;
  let dead = 0;
  let unchecked = 0;
  let repaired = 0;
  const results: PatrolRow[] = [];

  for (const track of tracks) {
    const probedAt = new Date();
    let isOk = false;
    let totalBytes: number | null = null;
    let unknown = false;

    if (track.mediaObjectId && (await hotUrlForObject(track.mediaObjectId))) {
      // A READY Hot replica is served by the download host: the patrol must not
      // probe it through the origin (that would spend origin bandwidth on bytes
      // the player never fetches from here).
      isOk = true;
    } else if (LOCAL_PREFIXES.some((prefix) => track.streamUrl.startsWith(prefix))) {
      isOk = Boolean(track.sourceUrl && fs.existsSync(track.sourceUrl));
    } else if (track.streamUrl.startsWith(RESOLVER_PREFIX)) {
      const direct = await cachedResolutionFor(track.streamUrl);
      if (!direct) {
        unknown = true;
      } else {
        const details = await probeStreamDetails(direct).catch(() => null);
        isOk = Boolean(details?.ok);
        totalBytes = details?.totalBytes ?? null;
      }
    } else if (track.streamUrl.startsWith('http://') || track.streamUrl.startsWith('https://')) {
      const details = await probeStreamDetails(track.streamUrl).catch(() => null);
      isOk = Boolean(details?.ok);
      totalBytes = details?.totalBytes ?? null;
    }

    if (unknown) {
      // Not a failure: nothing has resolved this yet, and the stream route will
      // record the truth the first time somebody actually plays it.
      unchecked += 1;
      await prisma.track.update({ where: { id: track.id }, data: { lastProbedAt: probedAt } }).catch(() => {});
      results.push({ id: track.id, title: track.title, artist: track.artistName, status: 'unchecked' });
      continue;
    }

    if (isOk) {
      healthy += 1;
      // A provider that reports no duration (Apple's feed) still gets one here: the
      // probe knows the byte size and these sources serve CBR audio, so size over
      // bitrate is the real length — the same estimate the crawler uses.
      const bitrate = track.qualityBitrate && track.qualityBitrate > 0 ? track.qualityBitrate : 192;
      const estimated = !track.duration && totalBytes ? Math.round(totalBytes / (bitrate * 125)) : 0;
      await prisma.track
        .update({
          where: { id: track.id },
          data: { hasMeasuredStream: true, lastProbedAt: probedAt, ...(estimated > 0 ? { duration: estimated } : {}) },
        })
        .catch(() => {});
      results.push({ id: track.id, title: track.title, artist: track.artistName, status: 'healthy' });
      continue;
    }

    let didRepair = false;
    if (autoRepair) {
      try {
        const matches = await searchJioSaavn(`${track.artistName} ${track.title}`, 3);
        for (const match of matches) {
          if (!match.streamUrl) continue;
          if (!(await probeStreamDetails(match.streamUrl).catch(() => null))?.ok) continue;
          const candidateSourceId = `${sourceIdPrefix('JIOSAAVN')}-${match.id}`;
          const conflict = await prisma.track.findUnique({ where: { sourceId: candidateSourceId }, select: { id: true } });
          if (conflict && conflict.id !== track.id) continue;
          await prisma.track
            .update({
              where: { id: track.id },
              data: {
                streamUrl: match.streamUrl,
                hasMeasuredStream: true,
                lastProbedAt: probedAt,
                duration: match.duration || track.duration,
                qualityBitrate: match.bitrate || track.qualityBitrate,
                source: 'JIOSAAVN',
                sourceId: candidateSourceId,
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
      await prisma.track
        .update({ where: { id: track.id }, data: { hasMeasuredStream: false, lastProbedAt: probedAt } })
        .catch(() => {});
      results.push({ id: track.id, title: track.title, artist: track.artistName, status: 'dead' });
    }
  }

  return { scanned: tracks.length, healthy, dead, unchecked, repaired, results };
}

/**
 * Warm the resolver cache for rows that would otherwise start cold.
 *
 * A chart row stores a resolver path, and the first play of a cold row waits for
 * the whole resolve (a search, then a probe of each candidate) — measured at 20-40
 * seconds of silence after the user pressed play. Warming a handful per day means
 * the rail people actually tap is already resolved, and the cost stays bounded.
 */
export async function warmPendingStreams(limit = 5): Promise<{ warmed: number; failed: number; skipped: number }> {
  const budget = Math.min(Math.max(Number(limit) || 0, 0), 20);
  if (budget === 0) return { warmed: 0, failed: 0, skipped: 0 };
  const base = process.env.KANZHE_INTERNAL_BASE ?? `http://127.0.0.1:${process.env.PORT ?? 4001}`;

  const rows = await prisma.track.findMany({
    where: { hasMeasuredStream: false, streamUrl: { startsWith: RESOLVER_PREFIX } },
    select: { id: true, streamUrl: true },
    orderBy: [{ lastProbedAt: { sort: 'asc', nulls: 'first' } }],
    take: budget * 4,
  });

  let warmed = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of rows) {
    if (warmed >= budget) break;
    if (await cachedResolutionFor(row.streamUrl)) {
      skipped += 1;
      continue;
    }
    try {
      const res = await fetch(`${base}${row.streamUrl}`, {
        headers: { Range: 'bytes=0-2047' },
        signal: AbortSignal.timeout(60_000),
      });
      const ok = res.status === 200 || res.status === 206;
      // The resolver writes its cache as soon as it starts serving, so the body can
      // be dropped: this call exists for its side effect, not its bytes.
      try {
        await res.body?.cancel();
      } catch {
        /* already closed */
      }
      if (ok) warmed += 1;
      else failed += 1;
      await prisma.track.update({ where: { id: row.id }, data: { lastProbedAt: new Date() } }).catch(() => {});
    } catch {
      failed += 1;
    }
  }
  return { warmed, failed, skipped };
}
