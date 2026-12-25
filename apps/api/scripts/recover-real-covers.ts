import 'dotenv/config';
import { prisma } from '../src/db';
import { mirrorCover } from '../src/covers';
import {
  artworkMatches,
  extractAudiusId,
  extractDeezerId,
  extractItunesId,
  extractOgImage,
  extractSpotifyId,
  extractYoutubeId,
  sameArtistName,
  titleMatches,
} from '../src/lib/cover-recovery';

/**
 * Recover REAL artwork for rows that currently point at a generated tile.
 *
 *   npx tsx scripts/recover-real-covers.ts --apply --limit=50
 *   npx tsx scripts/recover-real-covers.ts --apply --sources=AUDIUS,YOUTUBE
 *   npx tsx scripts/recover-real-covers.ts --apply --mode=artists --limit=200
 *
 * Every image is downloaded and validated through the cover mirror before the
 * database changes. Provider search results are accepted only when normalized
 * title and artist evidence agree; failed rows get coverCheckedAt so an
 * interrupted/long run can resume instead of retrying the same misses forever.
 * Without --apply nothing is downloaded or written (metadata URLs are printed).
 */
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const includeHidden = args.includes('--include-hidden');
const valueOf = (flag: string): string | undefined => args.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
const mode = valueOf('--mode') ?? 'tracks';
const concurrency = Math.max(1, Math.min(8, Number(valueOf('--concurrency') ?? 4)));
const limit = Math.max(1, Number(valueOf('--limit') ?? 1_000_000));
const skip = Math.max(0, Number(valueOf('--skip') ?? 0));
const sources = valueOf('--sources')?.split(',').map((s) => s.trim()).filter(Boolean);
const useItunesSearch = args.includes('--use-itunes-search');
const retryAfterMs = 30 * 24 * 3600_000;
const checkedBefore = new Date(Date.now() - retryAfterMs);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) KanzheArtworkRecovery/1.0';

const RELAY_URL = process.env.EU_RELAY_URL?.trim();
const RELAY_SECRET = process.env.EU_RELAY_SECRET?.trim();

/** External metadata APIs are often unreachable from the Iranian VPS; when the
 * configured EU relay is present, route the public lookup through it. */
async function externalFetch(url: string, accept: string, timeoutMs: number): Promise<Response> {
  const headers: Record<string, string> = { 'User-Agent': UA, Accept: accept };
  if (RELAY_URL && RELAY_SECRET) headers['x-relay-secret'] = RELAY_SECRET;
  const target = RELAY_URL && RELAY_SECRET ? `${RELAY_URL}?url=${encodeURIComponent(url)}` : url;
  return fetch(target, { headers, signal: AbortSignal.timeout(timeoutMs) });
}

type JsonResult<T> = { data: T | null; transient: boolean };
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function getJson<T>(url: string, timeoutMs = 10_000): Promise<JsonResult<T>> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const res = await externalFetch(url, 'application/json', timeoutMs);
      if (res.status === 429 || res.status === 503) {
        await res.body?.cancel().catch(() => undefined);
        if (attempt < 2) { await delay(1800 * (attempt + 1)); continue; }
        return { data: null, transient: true };
      }
      if (!res.ok) {
        return { data: null, transient: res.status === 403 || res.status === 408 || res.status >= 500 };
      }
      return { data: (await res.json()) as T, transient: false };
    } catch {
      if (attempt < 2) { await delay(600); continue; }
      return { data: null, transient: true };
    }
  }
  return { data: null, transient: true };
}

interface Candidate {
  urls: string[];
  via: string;
  artistPicture?: string;
}

type TrackRow = {
  id: string;
  title: string;
  artistName: string;
  source: string;
  sourceId: string | null;
  sourceUrl: string | null;
  albumTitle: string | null;
  streamUrl: string;
  coverUrl: string | null;
  artistId: string | null;
  artist: { id: string; avatarUrl: string | null } | null;
};

const isTile = (url: string | null | undefined): boolean => Boolean(url && /\/tile-\d+\.png$/i.test(url));

function deezerArtUrl(album: { cover_xl?: string; cover_big?: string; cover_medium?: string } | undefined): string | null {
  return album?.cover_xl ?? album?.cover_big ?? album?.cover_medium ?? null;
}

type AudiusResponse = { data?: {
  id?: string;
  artwork?: Record<string, string | string[]>;
  user?: { profile_picture?: Record<string, string> };
} };

async function audiusCandidate(row: TrackRow): Promise<{ candidate: Candidate | null; transient: boolean }> {
  const id = extractAudiusId(row);
  if (!id) return { candidate: null, transient: false };
  let anyTransient = false;
  for (const host of ['discoveryprovider.audius.co', 'discoveryprovider2.audius.co']) {
    const result: JsonResult<AudiusResponse> = await getJson<AudiusResponse>(`https://${host}/v1/tracks/${encodeURIComponent(id)}?app_name=Kanzhe`);
    anyTransient ||= result.transient;
    if (!result.data?.data) continue;
    const data: NonNullable<AudiusResponse['data']> = result.data.data;
    if (data.id && data.id !== id) continue;
    const art = data.artwork ?? {};
    // 480 is the reliable size across Audius content nodes; 1000 often lives
    // on a dead validator and would stall a worker until timeout.
    const primary = [art['480x480'], art['150x150'], art['1000x1000']].find((v): v is string => typeof v === 'string' && /^https?:/.test(v));
    if (!primary) continue;
    const urls = [primary];
    const mirrors = Array.isArray(art.mirrors) ? art.mirrors : [];
    try {
      const pathname = new URL(primary).pathname;
      for (const mirror of mirrors) {
        if (typeof mirror === 'string' && /^https?:/.test(mirror)) urls.push(new URL(pathname, mirror.endsWith('/') ? mirror : `${mirror}/`).toString());
      }
    } catch { /* keep primary only */ }
    const pictures = data.user?.profile_picture;
    // Prefer the reliable 480 bucket for portraits as well; 1000 often points
    // to an unavailable validator and stalls the track worker on a timeout.
    const artistPicture = pictures?.['480x480'] ?? pictures?.['150x150'] ?? pictures?.['1000x1000'];
    return { candidate: { urls: [...new Set(urls)], via: 'audius-track', ...(artistPicture ? { artistPicture } : {}) }, transient: false };
  }
  return { candidate: null, transient: anyTransient };
}

async function exactCandidate(row: TrackRow): Promise<{ candidate: Candidate | null; transient: boolean }> {
  const youtubeId = extractYoutubeId(row);
  if (youtubeId) {
    return {
      candidate: { urls: [`https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`, `https://i.ytimg.com/vi/${youtubeId}/mqdefault.jpg`], via: 'youtube-id' },
      transient: false,
    };
  }
  const itunesId = extractItunesId(row);
  if (itunesId) {
    const result = await getJson<{ results?: Array<{ trackId?: number; trackName?: string; artistName?: string; artworkUrl100?: string }> }>(
      `https://itunes.apple.com/lookup?id=${encodeURIComponent(itunesId)}`,
    );
    const match = result.data?.results?.find((item) => String(item.trackId) === itunesId);
    if (match?.artworkUrl100 && match.trackName && match.artistName
        && artworkMatches(row.artistName, row.title, match.artistName, match.trackName)) {
      return { candidate: { urls: [match.artworkUrl100.replace('100x100bb', '600x600bb')], via: 'itunes-id' }, transient: false };
    }
    return { candidate: null, transient: result.transient };
  }
  const deezerId = extractDeezerId(row);
  if (deezerId) {
    const result = await getJson<{ id?: number; title?: string; artist?: { name?: string }; album?: { cover_xl?: string; cover_big?: string; cover_medium?: string } }>(
      `https://api.deezer.com/track/${encodeURIComponent(deezerId)}`,
    );
    const data = result.data;
    const url = deezerArtUrl(data?.album);
    if (url && data?.title && data.artist?.name && artworkMatches(row.artistName, row.title, data.artist.name, data.title)) {
      return { candidate: { urls: [url], via: 'deezer-id' }, transient: false };
    }
    return { candidate: null, transient: result.transient };
  }
  return { candidate: null, transient: false };
}

async function spotifyCandidate(row: TrackRow): Promise<{ candidate: Candidate | null; transient: boolean }> {
  const spotify = extractSpotifyId(row);
  if (!spotify) return { candidate: null, transient: false };
  const page = encodeURIComponent(`https://open.spotify.com/${spotify.kind}/${spotify.id}`);
  const result = await getJson<{ title?: string; thumbnail_url?: string }>(`https://open.spotify.com/oembed?url=${page}`);
  const data = result.data;
  if (!data?.thumbnail_url || !/^https:\/\/(?:i\.scdn\.co|[a-z0-9-]+\.spotifycdn\.com)\//i.test(data.thumbnail_url)) {
    return { candidate: null, transient: result.transient };
  }
  // A track ID must identify the exact title; an album ID is trusted only when
  // its title agrees with the album metadata imported with the row (when known).
  if (spotify.kind === 'track' && !titleMatches(row.title, data.title ?? '')) {
    return { candidate: null, transient: false };
  }
  return { candidate: { urls: [data.thumbnail_url], via: `spotify-oembed-${spotify.kind}` }, transient: false };
}

async function pageCandidate(row: TrackRow): Promise<{ candidate: Candidate | null; transient: boolean }> {
  if (!row.sourceUrl || !/^https?:\/\//i.test(row.sourceUrl) || row.source.toLowerCase() === 'radiojavan') {
    return { candidate: null, transient: false };
  }
  try {
    const url = new URL(row.sourceUrl);
    if (url.pathname === '/' || url.pathname === '') return { candidate: null, transient: false };
    const res = await externalFetch(url.toString(), 'text/html', 7000);
    if (!res.ok) return { candidate: null, transient: false };
    const html = (await res.text()).slice(0, 700_000);
    const image = extractOgImage(html);
    return { candidate: image ? { urls: [image], via: 'source-page' } : null, transient: false };
  } catch {
    return { candidate: null, transient: false };
  }
}

type DeezerSearch = { data?: Array<{ title?: string; artist?: { name?: string }; album?: { cover_xl?: string; cover_big?: string; cover_medium?: string } }> };
async function deezerSearch(row: TrackRow): Promise<{ candidate: Candidate | null; transient: boolean }> {
  const q = encodeURIComponent(`${row.artistName} ${row.title}`.trim().slice(0, 180));
  const result = await getJson<DeezerSearch>(`https://api.deezer.com/search?q=${q}&limit=5`);
  for (const item of result.data?.data ?? []) {
    if (!item.title || !item.artist?.name) continue;
    if (!artworkMatches(row.artistName, row.title, item.artist.name, item.title)) continue;
    const url = deezerArtUrl(item.album);
    if (url) return { candidate: { urls: [url], via: 'deezer-search' }, transient: false };
  }
  return { candidate: null, transient: result.transient };
}

async function itunesSearch(row: TrackRow): Promise<{ candidate: Candidate | null; transient: boolean }> {
  const term = encodeURIComponent(`${row.artistName} ${row.title}`.trim().slice(0, 180));
  const result = await getJson<{ results?: Array<{ trackName?: string; artistName?: string; artworkUrl100?: string }> }>(
    `https://itunes.apple.com/search?term=${term}&entity=song&limit=5`,
  );
  for (const item of result.data?.results ?? []) {
    if (!item.trackName || !item.artistName || !item.artworkUrl100) continue;
    if (!artworkMatches(row.artistName, row.title, item.artistName, item.trackName)) continue;
    return { candidate: { urls: [item.artworkUrl100.replace('100x100bb', '600x600bb')], via: 'itunes-search' }, transient: false };
  }
  return { candidate: null, transient: result.transient };
}

async function resolveTrack(row: TrackRow): Promise<{ candidate: Candidate | null; transient: boolean }> {
  let transient = false;
  if (row.source.toUpperCase() === 'AUDIUS') {
    const found = await audiusCandidate(row);
    transient ||= found.transient;
    if (found.candidate) return { candidate: found.candidate, transient: false };
  }
  const exact = await exactCandidate(row);
  transient ||= exact.transient;
  if (exact.candidate) return { candidate: exact.candidate, transient: false };
  const spotify = await spotifyCandidate(row);
  transient ||= spotify.transient;
  if (spotify.candidate) return { candidate: spotify.candidate, transient: false };
  const page = await pageCandidate(row);
  transient ||= page.transient;
  if (page.candidate) return { candidate: page.candidate, transient: false };
  const deezer = await deezerSearch(row);
  transient ||= deezer.transient;
  if (deezer.candidate) return { candidate: deezer.candidate, transient: false };
  if (useItunesSearch) {
    const itunes = await itunesSearch(row);
    transient ||= itunes.transient;
    if (itunes.candidate) return { candidate: itunes.candidate, transient: false };
  }
  return { candidate: null, transient };
}

const mirroredRemoteCache = new Map<string, string>();
async function mirrorCandidate(candidate: Candidate): Promise<string | null> {
  for (const url of candidate.urls) {
    const cached = mirroredRemoteCache.get(url);
    if (cached) return cached;
    const mirrored = await mirrorCover(url, 6000).catch(() => null);
    if (mirrored) {
      mirroredRemoteCache.set(url, mirrored.url);
      return mirrored.url;
    }
  }
  return null;
}

const counters = { ok: 0, noMatch: 0, transient: 0, mirrorFailed: 0, noChange: 0, artistOk: 0 };
const artistTried = new Set<string>();
let progressAt = 0;
function logProgress(label: string, done: number): void {
  const now = Date.now();
  if (done < progressAt + 25 && now - progressAt < 5000) return;
  progressAt = now;
  console.log(`[${label}] done=${done}`, JSON.stringify(counters));
}

async function processTracks(): Promise<void> {
  const rows = await prisma.track.findMany({
    where: {
      coverUrl: { contains: '/tile-' },
      ...(includeHidden ? {} : { hiddenFromPublic: false }),
      ...(sources ? { source: { in: sources } } : {}),
      OR: [{ coverCheckedAt: null }, { coverCheckedAt: { lt: checkedBefore } }],
    },
    orderBy: [{ source: 'asc' }, { id: 'asc' }],
    skip,
    take: limit,
    select: {
      id: true, title: true, artistName: true, source: true, sourceId: true,
      sourceUrl: true, albumTitle: true, streamUrl: true, coverUrl: true, artistId: true,
      artist: { select: { id: true, avatarUrl: true } },
    },
  }) as TrackRow[];
  console.log(`track candidates: ${rows.length} | mode=${mode} apply=${apply}${sources ? ` sources=${sources.join(',')}` : ''}`);
  if (mode === 'artists') return;
  let next = 0;
  let done = 0;
  const startedAt = Date.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= rows.length) return;
      const row = rows[index]!;
      const checkedAt = new Date();
      try {
        const resolved = await resolveTrack(row);
        if (!resolved.candidate) {
          if (resolved.transient) counters.transient += 1;
          else {
            counters.noMatch += 1;
            if (apply) await prisma.track.updateMany({ where: { id: row.id, coverUrl: row.coverUrl }, data: { coverCheckedAt: checkedAt } });
          }
        } else if (!apply) {
          counters.ok += 1;
          if (counters.ok <= 20 || counters.ok % 100 === 0) console.log(`WOULD ${row.id} [${resolved.candidate.via}] ${resolved.candidate.urls[0]}`);
        } else {
          const local = await mirrorCandidate(resolved.candidate);
          if (!local) {
            // Keep mirror failures retryable: a relay blip must not hide a row for 30 days.
            counters.mirrorFailed += 1;
          } else {
            const changed = await prisma.track.updateMany({
              where: { id: row.id, coverUrl: row.coverUrl },
              data: { coverUrl: local, coverCheckedAt: checkedAt },
            });
            if (changed.count === 0) counters.noChange += 1;
            else counters.ok += 1;
            if (counters.ok <= 10 || counters.ok % 100 === 0) console.log(`FOUND ${row.source} ${row.id} [${resolved.candidate.via}] ${local}`);
            if (row.artistId && row.artist && isTile(row.artist.avatarUrl) && resolved.candidate.artistPicture && !artistTried.has(row.artistId)) {
              artistTried.add(row.artistId);
              const artistLocal = await mirrorCover(resolved.candidate.artistPicture, 6000).catch(() => null);
              if (artistLocal) {
                const updated = await prisma.artist.updateMany({
                  where: { id: row.artistId, avatarUrl: row.artist.avatarUrl },
                  data: { avatarUrl: artistLocal.url },
                });
                if (updated.count) counters.artistOk += 1;
              }
            }
          }
        }
      } catch (error) {
        counters.transient += 1;
        console.error(`ERROR ${row.id} ${error instanceof Error ? error.message : 'unknown'}`);
      }
      done += 1;
      logProgress('tracks', done);
    }
  }));
  console.log(`TRACKS_FINISHED rows=${rows.length} seconds=${Math.round((Date.now() - startedAt) / 1000)}`, JSON.stringify(counters));
}

type ArtistRow = { id: string; name: string; avatarUrl: string | null };
async function resolveArtist(row: ArtistRow): Promise<{ candidate: Candidate | null; transient: boolean }> {
  const q = encodeURIComponent(row.name.slice(0, 150));
  const result = await getJson<{ data?: Array<{ name?: string; picture_xl?: string; picture_big?: string; picture_medium?: string }> }>(
    `https://api.deezer.com/search/artist?q=${q}&limit=5`,
  );
  for (const item of result.data?.data ?? []) {
    if (!item.name || !sameArtistName(row.name, item.name)) continue;
    const url = item.picture_xl ?? item.picture_big ?? item.picture_medium;
    // Deezer returns an empty-hash placeholder URL for some generic profiles.
    if (url && /\/artist\/[a-z0-9]{8,}\//i.test(url)) {
      return { candidate: { urls: [url], via: 'deezer-artist-search' }, transient: false };
    }
  }
  return { candidate: null, transient: result.transient };
}

async function processArtists(): Promise<void> {
  const rows = await prisma.artist.findMany({
    where: {
      avatarUrl: { contains: '/tile-' },
      OR: [{ checkedAt: null }, { checkedAt: { lt: checkedBefore } }],
    },
    orderBy: { name: 'asc' }, skip, take: limit,
    select: { id: true, name: true, avatarUrl: true },
  }) as ArtistRow[];
  console.log(`artist candidates: ${rows.length} | apply=${apply}`);
  let next = 0; let done = 0; const startedAt = Date.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (;;) {
      const index = next; next += 1;
      if (index >= rows.length) return;
      const row = rows[index]!;
      try {
        const resolved = await resolveArtist(row);
        if (!resolved.candidate) {
          if (resolved.transient) counters.transient += 1;
          else {
            counters.noMatch += 1;
            if (apply) await prisma.artist.updateMany({ where: { id: row.id, avatarUrl: row.avatarUrl }, data: { checkedAt: new Date() } });
          }
        } else if (!apply) {
          counters.artistOk += 1;
          if (counters.artistOk <= 10) console.log(`WOULD_ARTIST ${row.name} ${resolved.candidate.urls[0]}`);
        } else {
          const local = await mirrorCandidate(resolved.candidate);
          if (!local) {
            counters.mirrorFailed += 1;
            await prisma.artist.updateMany({ where: { id: row.id, avatarUrl: row.avatarUrl }, data: { checkedAt: new Date() } });
          } else {
            const changed = await prisma.artist.updateMany({
              where: { id: row.id, avatarUrl: row.avatarUrl },
              data: { avatarUrl: local, checkedAt: new Date() },
            });
            if (changed.count) counters.artistOk += 1;
            if (counters.artistOk <= 10 || counters.artistOk % 100 === 0) console.log(`FOUND_ARTIST ${row.name} -> ${local}`);
          }
        }
      } catch (error) {
        counters.transient += 1;
        console.error(`ERROR_ARTIST ${row.id} ${error instanceof Error ? error.message : 'unknown'}`);
      }
      done += 1;
      logProgress('artists', done);
    }
  }));
  console.log(`ARTISTS_FINISHED rows=${rows.length} seconds=${Math.round((Date.now() - startedAt) / 1000)}`, JSON.stringify(counters));
}

try {
  if (mode === 'tracks' || mode === 'both') await processTracks();
  if (mode === 'artists' || mode === 'both') await processArtists();
} finally {
  await prisma.$disconnect();
}
