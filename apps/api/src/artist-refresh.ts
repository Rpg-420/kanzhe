/**
 * Artist watchlist: import what the followed artists released, without a human.
 *
 * The platform already stores `ArtistFollow` rows — a user tapping «دنبال» on an
 * artist — but nothing consumed them, so following an artist changed nothing
 * except a button state. This job turns that relationship into catalogue growth:
 * it searches YouTube for each watched artist's recent uploads and imports only
 * videos the catalogue has never seen.
 *
 * Fallback: on a fresh instance with no follows it uses the artists people
 * actually play (PlayEvent), so the job is never a no-op for a new deployment.
 */
import { prisma } from './db';
import { searchYtdlp } from './ytdlp-worker';
import { resolveOrCreateArtist } from './lib/artist-match';
import { resolveAndMirrorCover } from './covers';
import { slugify } from './lib';
import { buildTrackSearchText } from './lib/search-core';
import { enqueueWarm } from './warm-queue';

export interface ArtistRefreshOptions {
  /** How many artists one run covers. */
  artistsPerRun?: number;
  /** Search results considered per artist. */
  perArtist?: number;
  /** Stop starting new work after this many seconds. */
  budgetSeconds?: number;
}

export interface ArtistRefreshResult {
  artists: string[];
  imported: number;
  skipped: number;
  failed: number;
  perArtist: Array<{ artist: string; imported: number; skipped: number; failed: number; errors?: string[] }>;
}

function looksLikeJunk(title: string, artist: string): boolean {
  if (artist.trim().toLowerCase() === 'unknown artist') return true;
  if (!/[a-zA-Z\u0600-\u06FF]{2,}/.test(title)) return true;
  if (/^(track|untitled|audio|song)\s*\d+$/i.test(title)) return true;
  if (/\b(free instrumental|royalty free|no copyright)\b/i.test(title)) return true;
  if (/\b(full album|compilation|playlist|1 hour|10 hours)\b/i.test(title)) return true;
  return false;
}

/** Watched artists, most-followed first, with a play-count fallback. */
async function pickArtists(limit: number): Promise<Array<{ id: string; name: string }>> {
  const followed = await prisma.artistFollow
    // No `take: limit` here: cutting the FOLLOW list to the per-run limit first
    // meant the rotation below could only ever reorder the same handful of
    // artists, and a large follow list never got past its most-followed head.
    .groupBy({ by: ['artistId'], _count: { artistId: true }, orderBy: { _count: { artistId: 'desc' } }, take: 2000 })
    .catch(() => [] as Array<{ artistId: string; _count: { artistId: number } }>);
  if (followed.length > 0) {
    const rows = await prisma.artist.findMany({
      where: { id: { in: followed.map((f) => f.artistId) } },
      select: { id: true, name: true },
      // Rotate: the artist refreshed longest ago goes first, so a follow list larger
      // than the per-run limit is eventually covered end to end.
      orderBy: [{ checkedAt: { sort: 'asc', nulls: 'first' } }],
      take: limit,
    });
    return rows;
  }
  // PlayEvent has no artist column, so the most-played *tracks* are rolled up to
  // their artists instead of guessing at a relation that does not exist.
  const played = await prisma.playEvent
    .groupBy({ by: ['trackId'], _count: { trackId: true }, orderBy: { _count: { trackId: 'desc' } }, take: limit * 4 })
    .catch(() => [] as Array<{ trackId: string; _count: { trackId: number } }>);
  if (played.length === 0) {
    return prisma.artist.findMany({ select: { id: true, name: true }, take: limit });
  }
  const tracks = await prisma.track.findMany({
    where: { id: { in: played.map((p) => p.trackId) } },
    select: { artistId: true },
  });
  const unique = [...new Set(tracks.map((t) => t.artistId).filter((id): id is string => Boolean(id)))].slice(0, limit);
  if (unique.length === 0) {
    return prisma.artist.findMany({ select: { id: true, name: true }, take: limit });
  }
  return prisma.artist.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
}

export async function refreshArtists(opts: ArtistRefreshOptions = {}): Promise<ArtistRefreshResult> {
  const perRun = Math.max(1, Math.min(Number(opts.artistsPerRun) || 6, 40));
  const perArtist = Math.max(1, Math.min(Number(opts.perArtist) || 4, 12));
  const deadline = Date.now() + Math.max(30, Number(opts.budgetSeconds) || 600) * 1000;

  const artists = await pickArtists(perRun);
  const result: ArtistRefreshResult = { artists: artists.map((a) => a.name), imported: 0, skipped: 0, failed: 0, perArtist: [] };

  for (const artist of artists) {
    if (Date.now() >= deadline) break;
    // Stamp the rotation cursor before the work: an artist whose search throws must
    // still move to the back of the queue, or it blocks the list forever.
    await prisma.artist.update({ where: { id: artist.id }, data: { checkedAt: new Date() } }).catch(() => undefined);
    const errors: string[] = [];
    let importedHere = 0;
    let skippedHere = 0;
    let failedHere = 0;

    let hits: Array<{ id: string; url: string; title?: string; artist?: string; duration?: number; coverUrl?: string }> = [];
    try {
      hits = await searchYtdlp(`${artist.name} new song`, Math.max(perArtist, 6));
    } catch (err) {
      failedHere += 1;
      errors.push(`search: ${(err as Error)?.message ?? String(err)}`);
    }

    const seen = new Set<string>();
    for (const hit of hits) {
      if (Date.now() >= deadline) break;
      const videoId = String(hit.id ?? '').replace(/^yt-/, '');
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) continue;
      const title = String(hit.title ?? '').trim().replace(/\s*\|\s*official.*$/i, '');
      const seconds = Math.round(Number(hit.duration) || 0);
      if (!title || seconds < 45 || seconds > 900) continue;
      if (looksLikeJunk(title, artist.name)) continue;
      const sourceId = `youtube-${videoId}`;
      if (seen.has(sourceId)) continue;
      seen.add(sourceId);

      const dup = await prisma.track.findUnique({ where: { sourceId }, select: { id: true } }).catch(() => null);
      if (dup) { skippedHere += 1; continue; }

      const row = await resolveOrCreateArtist(artist.name);
      if (!row) { failedHere += 1; continue; }
      const byName = await prisma.track.findUnique({
        where: { title_artistName: { title, artistName: row.name } },
        select: { id: true },
      }).catch(() => null);
      if (byName) { skippedHere += 1; continue; }

      const cover = await resolveAndMirrorCover(hit.coverUrl, row.name, title, 5000).catch(() => null);
      const streamUrl = `/api/v1/discover/yt-stream/${encodeURIComponent(videoId)}`;
      try {
        await prisma.track.create({
          data: {
            slug: `${slugify(`${row.name}-${title}`, 'youtube')}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            title,
            artistName: row.name,
            artistId: row.id,
            albumTitle: null,
            genre: null,
            coverUrl: cover ?? (hit.coverUrl && /^https?:\/\//i.test(hit.coverUrl) ? hit.coverUrl : '/icon.svg'),
            streamUrl,
            duration: seconds,
            qualityBitrate: 128,
            source: 'YOUTUBE',
            sourceId,
            hasMeasuredStream: false,
            searchText: buildTrackSearchText(title, row.name),
          },
        });
        enqueueWarm(streamUrl);
        importedHere += 1;
      } catch (err) {
        if ((err as { code?: string })?.code === 'P2002') skippedHere += 1;
        else failedHere += 1;
      }
    }

    result.imported += importedHere;
    result.skipped += skippedHere;
    result.failed += failedHere;
    result.perArtist.push({ artist: artist.name, imported: importedHere, skipped: skippedHere, failed: failedHere, errors });
  }

  return result;
}
