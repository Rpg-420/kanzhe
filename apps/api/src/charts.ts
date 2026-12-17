import { prisma } from './db';
import { resolveOrCreateArtist } from './lib/artist-match';
import { buildTrackSearchText, foldConsonants } from './lib/search-core';
import { slugify } from './lib';
import { resolverStreamUrl } from './discover';
import { findTrackByIdentity } from './lib/track-identity';

/**
 * Chart ingestion — catalogue growth that does not depend on a Persian music site.
 *
 * Three providers, deliberately different in kind:
 *   - Deezer / iTunes: metadata only. Their audio is a 30-second preview to any
 *     keyless client, so the stream URL points at our resolver and nothing
 *     demo-like is ever stored.
 *   - Audius: the trending endpoint serves complete tracks (302 -> storage,
 *     206 audio/mpeg), so the stream URL is the real file and nothing resolves.
 *
 * Rows whose audio was not verified during ingest stay `hasMeasuredStream: false`
 * so the stream-health patrol confirms them; the flag is never guessed.
 */

export interface ChartSyncResult {
  source: string;
  seen: number;
  saved: number;
  playlist: { id: string; title: string; trackCount: number } | null;
}

interface ItunesEntry {
  'im:name'?: { label?: string };
  'im:artist'?: { label?: string };
  'im:image'?: Array<{ label?: string }>;
  category?: { attributes?: { label?: string; term?: string } };
  id?: { attributes?: { 'im:id'?: string } };
}

interface DeezerChartTrack {
  id?: number;
  title?: string;
  duration?: number;
  artist?: { name?: string };
  album?: { title?: string; cover_medium?: string; cover_big?: string };
}

interface AudiusTrack {
  id?: string;
  title?: string;
  duration?: number;
  genre?: string;
  user?: { name?: string; handle?: string };
  artwork?: Record<string, string>;
}

export interface ChartItem {
  title: string;
  artistName: string;
  duration: number;
  coverUrl: string;
  streamUrl: string;
  albumTitle?: string | null;
  /** Provider genre/mood, when it has one. Drives the genre rails. */
  genre?: string | null;
  source: string;
  sourceId: string | null;
}

const USER_AGENT = 'JamioMusic/0.1 (+https://github.com/jamiomusic)';
const AUDIUS_APP = 'jamio';

/** Find-or-create the system playlist that mirrors a chart, then replace its items. */
async function upsertChartPlaylist(
  autoKind: string,
  title: string,
  description: string,
  trackIds: string[],
): Promise<{ id: string; title: string; trackCount: number } | null> {
  const uniqueTrackIds = [...new Set(trackIds)];
  if (uniqueTrackIds.length === 0) return null;
  const owner =
    (await prisma.user.findFirst({ where: { role: 'superadmin' }, orderBy: { createdAt: 'asc' }, select: { id: true } })) ??
    (await prisma.user.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } }));
  if (!owner) return null;

  const cover = await prisma.track.findUnique({ where: { id: uniqueTrackIds[0] }, select: { coverUrl: true } });
  const lockId = [...`chart:${autoKind}`].reduce((hash, ch) => (hash * 31 + ch.charCodeAt(0)) | 0, 0);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockId})`;
    const existing = await tx.playlist.findFirst({ where: { isAuto: true, autoKind }, select: { id: true } });
    const playlist = existing
      ? await tx.playlist.update({
          where: { id: existing.id },
          data: { title, description, isPublic: true, coverUrl: cover?.coverUrl ?? null },
          select: { id: true },
        })
      : await tx.playlist.create({
          data: {
            ownerId: owner.id,
            title,
            description,
            isPublic: true,
            isAuto: true,
            autoKind,
            coverUrl: cover?.coverUrl ?? null,
          },
          select: { id: true },
        });

    // A full run replaces the item set (a chart rotates, and stale entries would
    // drift). A smaller run must NOT: a manual limit of 5 used to truncate the rail
    // from 50 items to 5, which is a data loss disguised as a refresh.
    const currentItems = await tx.playlistItem.findMany({ where: { playlistId: playlist.id }, select: { trackId: true } });
    const known = new Set(currentItems.map((item) => item.trackId));
    const fresh = uniqueTrackIds.filter((trackId) => !known.has(trackId));

    if (uniqueTrackIds.length >= currentItems.length) {
      await tx.playlistItem.deleteMany({ where: { playlistId: playlist.id } });
      await tx.playlistItem.createMany({
        data: uniqueTrackIds.map((trackId, position) => ({ playlistId: playlist.id, trackId, position })),
        skipDuplicates: true,
      });
    } else if (fresh.length > 0) {
      await tx.playlistItem.createMany({
        data: fresh.map((trackId, index) => ({ playlistId: playlist.id, trackId, position: currentItems.length + index })),
        skipDuplicates: true,
      });
    }

    const total = Math.max(currentItems.length, uniqueTrackIds.length);
    return { id: playlist.id, title, trackCount: total };
  });
}

/**
 * Persist one chart row. Identity is (title, artistName) — the same key the
 * crawler and the admin import use — so a track that already exists keeps its
 * own stream URL and is merely linked into the playlist.
 */
async function importChartItem(item: ChartItem): Promise<{ id: string; created: boolean } | null> {
  const artist = await resolveOrCreateArtist(item.artistName).catch(() => null);
  if (!artist) return null;

  // Case-insensitive: the same song arrives as "Tame Impala" from one provider and
  // "tame impala" from another, and the unique index compares bytes.
  const existing = await findTrackByIdentity(prisma, item.title, artist.name);
  if (existing) {
    // A row imported before this provider carried a genre stays genre-less, which
    // keeps the genre rails empty. Fill the gap without touching anything else.
    if (item.genre) {
      await prisma.track
        .updateMany({ where: { id: existing.id, genre: null }, data: { genre: item.genre } })
        .catch(() => {});
    }
    return { id: existing.id, created: false };
  }

  const created = await prisma.track
    .create({
      data: {
        slug: `${slugify(`${artist.name}-${item.title}`, item.source.slice(0, 2).toLowerCase())}-${Date.now().toString(36)}`,
        title: item.title,
        artistName: artist.name,
        artistId: artist.id,
        albumTitle: item.albumTitle ?? null,
        genre: item.genre?.trim() || null,
        coverUrl: item.coverUrl,
        streamUrl: item.streamUrl,
        duration: Math.max(0, Math.round(item.duration || 0)),
        qualityBitrate: 192,
        source: item.source,
        sourceId: item.sourceId,
        hasMeasuredStream: false,
        searchText: buildTrackSearchText(item.title, artist.name),
        searchFold: foldConsonants(`${item.title} ${artist.name}`),
      },
      select: { id: true },
    })
    .catch(() => null);
  return created ? { id: created.id, created: true } : null;
}

async function persistChart(
  autoKind: string,
  playlistTitle: string,
  description: string,
  items: ChartItem[],
): Promise<Pick<ChartSyncResult, 'seen' | 'saved' | 'playlist'>> {
  let saved = 0;
  const trackIds: string[] = [];
  for (const item of items) {
    if (!item.title || !item.artistName) continue;
    const row = await importChartItem(item);
    if (!row) continue;
    trackIds.push(row.id);
    if (row.created) saved += 1;
  }
  const playlist = await upsertChartPlaylist(autoKind, playlistTitle, description, trackIds).catch(() => null);
  return { seen: items.length, saved, playlist };
}

/* ------------------------------ parsing ---------------------------------- */
/*
 * The mapping from provider JSON to a row is the part that breaks when a
 * provider changes shape, so it is pure and unit-tested without a network.
 */

export function parseDeezerChart(payload: { data?: DeezerChartTrack[] } | null): ChartItem[] {
  const rows = Array.isArray(payload?.data) ? payload!.data! : [];
  const items: ChartItem[] = [];
  for (const row of rows) {
    const title = (row.title ?? '').trim();
    const artistName = (row.artist?.name ?? '').trim();
    if (!title || !artistName) continue;
    items.push({
      title,
      artistName,
      duration: Number(row.duration) || 0,
      coverUrl: row.album?.cover_big ?? row.album?.cover_medium ?? '',
      albumTitle: (row.album?.title ?? '').trim() || null,
      // Deezer only ever exposes a 30-second preview to a keyless client.
      streamUrl: resolverStreamUrl(artistName, title),
      source: 'DEEZER',
      sourceId: typeof row.id === 'number' ? `deezer-chart-${row.id}` : null,
    });
  }
  return items;
}

export function parseItunesChart(payload: { feed?: { entry?: ItunesEntry[] } } | null): ChartItem[] {
  const rows = Array.isArray(payload?.feed?.entry) ? payload!.feed!.entry! : [];
  const items: ChartItem[] = [];
  for (const row of rows) {
    const title = (row['im:name']?.label ?? '').trim();
    const artistName = (row['im:artist']?.label ?? '').trim();
    if (!title || !artistName) continue;
    // The image array is ordered smallest -> largest; the last entry is the biggest.
    const images = Array.isArray(row['im:image']) ? row['im:image'] : [];
    items.push({
      title,
      artistName,
      duration: 0,
      coverUrl: (images[images.length - 1]?.label ?? '').trim(),
      genre: (row.category?.attributes?.label ?? row.category?.attributes?.term ?? '').trim() || null,
      streamUrl: resolverStreamUrl(artistName, title),
      source: 'ITUNES',
      sourceId: row.id?.attributes?.['im:id'] ? `itunes-chart-${row.id.attributes['im:id']}` : null,
    });
  }
  return items;
}

export function parseAudiusTrending(payload: { data?: AudiusTrack[] } | null): ChartItem[] {
  const rows = Array.isArray(payload?.data) ? payload!.data! : [];
  const items: ChartItem[] = [];
  for (const row of rows) {
    const title = (row.title ?? '').trim();
    const artistName = (row.user?.name ?? row.user?.handle ?? '').trim();
    const id = (row.id ?? '').trim();
    const genre = (row.genre ?? '').trim();
    if (!title || !artistName || !id) continue;
    // Trending mixes podcast episodes into the music list; they are not tracks.
    if (genre.toLowerCase() === 'podcasts') continue;
    items.push({
      title,
      artistName,
      duration: Number(row.duration) || 0,
      coverUrl: row.artwork?.['480x480'] ?? row.artwork?.['150x150'] ?? '',
      genre: genre || null,
      streamUrl: `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(id)}/stream?app_name=${AUDIUS_APP}`,
      source: 'AUDIUS',
      sourceId: id,
    });
  }
  return items;
}


/**
 * Chart fetch with two attempts, then the EU relay.
 *
 * Measured from the production box: the first two connections to Apple's RSS
 * host commonly die with `UND_ERR_CONNECT_TIMEOUT` and the third answers 200 —
 * i.e. the network, not the provider. A single attempt turned that into a red
 * «chart.sync FAILED» every day. Audius additionally answers 403 to Iranian
 * addresses while the relay host gets 200, so the relay is the correct second
 * path there rather than a nicety.
 */
async function fetchChartJson<T>(url: string, label: string): Promise<T> {
  let lastErr: unknown;
  // Three attempts: truncated JSON bodies happen on this link too, and a partial
  // body is exactly what "Unterminated string in JSON" means.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`${label} answered ${res.status}`);
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err;
    }
  }
  const relayBase = process.env.EU_RELAY_URL?.trim().replace(/\/relay\/?$/, '');
  const relaySecret = process.env.EU_RELAY_SECRET?.trim();
  if (relayBase && relaySecret) {
    const res = await fetch(`${relayBase}/relay?url=${encodeURIComponent(url)}`, {
      headers: { 'x-relay-secret': relaySecret, accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`${label} via relay answered ${res.status}`);
    return (await res.json()) as T;
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/* ------------------------------- Deezer ---------------------------------- */

export async function syncDeezerChart(limit = 50): Promise<ChartSyncResult> {
  const take = Math.min(Math.max(1, Math.floor(limit)), 100);
  const payload = await fetchChartJson<{ data?: DeezerChartTrack[] } | null>(
    `https://api.deezer.com/chart/0/tracks?limit=${take}`,
    'Deezer chart',
  );
  const items = parseDeezerChart(payload);
  // Never persist an empty chart: upsertChartPlaylist would replace a healthy
  // playlist with nothing after one bad response.
  if (items.length === 0) throw new Error('Deezer chart returned no rows');

  const r = await persistChart(
    'chart_deezer',
    'برترین‌های جهانی این هفته',
    'چارت جهانی Deezer؛ متادیتا از منبع، صدا از زنجیرهٔ خودمان — بدون نسخهٔ دمو',
    items,
  );
  return { source: 'DEEZER', ...r };
}

/* -------------------------------- iTunes --------------------------------- */

/**
 * Apple's marketing RSS feed needs no key and carries artwork plus a store id, but
 * no duration. The row keeps duration 0 and the crawler's size/bitrate estimate
 * fills it on the first stream-health pass — a truthful zero beats an invented
 * length.
 */
export async function syncItunesChart(limit = 50, country = 'us'): Promise<ChartSyncResult> {
  const take = Math.min(Math.max(1, Math.floor(limit)), 100);
  const cc = country.trim().toLowerCase().slice(0, 2) || 'us';
  const payload = await fetchChartJson<{ feed?: { entry?: ItunesEntry[] } } | null>(
    `https://itunes.apple.com/${encodeURIComponent(cc)}/rss/topsongs/limit=${take}/json`,
    'iTunes chart',
  );
  const items = parseItunesChart(payload);
  if (items.length === 0) throw new Error('iTunes chart returned no rows');

  const r = await persistChart(
    `chart_itunes_${cc}`,
    'برترین‌های اپل موزیک',
    'چارت Apple Music؛ متادیتا از منبع، صدا از زنجیرهٔ خودمان — بدون نسخهٔ دمو',
    items,
  );
  return { source: 'ITUNES', ...r };
}

/* -------------------------------- Audius --------------------------------- */

/**
 * Audius trending. Unlike the other two providers this one serves the whole
 * track, so the stream URL is the genuine file and nothing needs resolving.
 */
export async function syncAudiusTrending(limit = 25): Promise<ChartSyncResult> {
  const take = Math.min(Math.max(1, Math.floor(limit)), 100);
  const url = new URL('https://discoveryprovider.audius.co/v1/tracks/trending');
  url.searchParams.set('app_name', AUDIUS_APP);
  url.searchParams.set('limit', String(take));
  const payload = await fetchChartJson<{ data?: AudiusTrack[] } | null>(url.toString(), 'Audius trending');
  const items = parseAudiusTrending(payload);
  if (items.length === 0) throw new Error('Audius trending returned no rows');

  const r = await persistChart(
    'chart_audius',
    'ترند آدیوس (جهانی)',
    'ترک‌های کامل از شبکهٔ Audius؛ فایل اصلی، بدون نسخهٔ دمو',
    items,
  );
  return { source: 'AUDIUS', ...r };
}

/** Run one provider by name — the job type and the admin route both use this. */
export async function syncChart(source: string, limit = 50): Promise<ChartSyncResult> {
  const key = String(source ?? '').trim().toLowerCase();
  if (key === 'deezer') return syncDeezerChart(limit);
  if (key === 'itunes') return syncItunesChart(limit);
  if (key === 'audius') return syncAudiusTrending(limit);
  throw new Error(`unknown chart source: ${source}`);
}

export const CHART_SOURCES = ['deezer', 'itunes', 'audius'] as const;
