import { prisma } from '../src/db';
import { resolveOrCreateArtist } from '../src/lib/artist-match';
import { buildTrackSearchText } from '../src/lib/search-core';
import { findTrackByIdentity } from '../src/lib/track-identity';
import { slugify } from '../src/lib';

/**
 * Bulk import from Audius — the one provider on this host that serves complete
 * tracks rather than 30-second previews, so every row here is playable as stored.
 *
 *   npx tsx scripts/import-audius.ts [perGenre=100] [genres=Electronic,House,...]
 *
 * Trending is pulled per genre across three time windows and deduplicated two
 * ways: by provider id (the same track appears in several windows) and by
 * (title, artist) case-insensitively against the whole catalogue.
 */

const ATTRS = 'app_name=jamio';
const PROVIDER = 'https://discoveryprovider.audius.co';
const MEDIA_HOST = 'https://creatornode2.audius.co';

const DEFAULT_GENRES = [
  'Electronic',
  'Hip-Hop/Rap',
  'Pop',
  'Rock',
  'R&B/Soul',
  'House',
  'Techno',
  'Dubstep',
  'Trap',
  'Latin',
  'Alternative',
  'Jazz',
];

interface AudiusTrack {
  id?: string;
  title?: string;
  duration?: number;
  genre?: string;
  mood?: string;
  permalink?: string;
  user?: { name?: string; handle?: string };
  artwork?: Record<string, string>;
}

const perGenre = Math.min(Math.max(Number(process.argv[2]) || 100, 10), 200);
const genres = (process.argv[3] ? process.argv[3].split(',') : DEFAULT_GENRES).map((g) => g.trim()).filter(Boolean);
const windows = ['week', 'month', 'allTime'] as const;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function trending(genre: string, time: string, limit: number): Promise<AudiusTrack[]> {
  const url = `${PROVIDER}/v1/tracks/trending?${ATTRS}&genre=${encodeURIComponent(genre)}&time=${time}&limit=${limit}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) {
      console.log(`  ! ${genre}/${time}: HTTP ${res.status}`);
      return [];
    }
    const payload = (await res.json()) as { data?: AudiusTrack[] };
    return Array.isArray(payload.data) ? payload.data : [];
  } catch (err) {
    console.log(`  ! ${genre}/${time}: ${(err as Error).message}`);
    return [];
  }
}

const owner =
  (await prisma.user.findFirst({ where: { role: 'superadmin' }, orderBy: { createdAt: 'asc' }, select: { id: true } })) ??
  (await prisma.user.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } }));

const before = await prisma.track.count();
let created = 0;
let existed = 0;
let failed = 0;

for (const genre of genres) {
  const seen = new Set<string>();
  const rows: Array<{ id: string; item: AudiusTrack }> = [];

  for (const time of windows) {
    const page = await trending(genre, time, perGenre);
    for (const item of page) {
      const id = (item.id ?? '').trim();
      if (!id || seen.has(id)) continue;
      if ((item.genre ?? '').toLowerCase() === 'podcasts') continue;
      if (!(item.title ?? '').trim()) continue;
      seen.add(id);
      rows.push({ id, item });
    }
    await sleep(400);
  }

  let genreCreated = 0;
  const trackIds: string[] = [];
  for (const { id, item } of rows) {
    const title = (item.title ?? '').trim();
    const artistName = (item.user?.name ?? item.user?.handle ?? '').trim();
    if (!title || !artistName) continue;

    const dup = await prisma.track.findFirst({ where: { sourceId: id }, select: { id: true } }).catch(() => null);
    if (dup) {
      trackIds.push(dup.id);
      existed += 1;
      continue;
    }
    const byName = await findTrackByIdentity(prisma, title, artistName);
    if (byName) {
      trackIds.push(byName.id);
      existed += 1;
      continue;
    }

    const artist = await resolveOrCreateArtist(artistName).catch(() => null);
    if (!artist) {
      failed += 1;
      continue;
    }

    const track = await prisma.track
      .create({
        data: {
          slug: `aud-${id}`,
          title,
          artistName: artist.name,
          artistId: artist.id,
          genre: (item.genre ?? genre).trim() || null,
          coverUrl: item.artwork?.['480x480'] ?? item.artwork?.['150x150'] ?? '',
          // The real file: the endpoint answers 302 -> storage -> 206 audio/mpeg.
          streamUrl: `${PROVIDER}/v1/tracks/${encodeURIComponent(id)}/stream?${ATTRS}`,
          sourceUrl: item.permalink ? `https://audius.co${item.permalink}` : null,
          duration: Math.max(0, Math.round(Number(item.duration) || 0)),
          qualityBitrate: 192,
          source: 'AUDIUS',
          sourceId: id,
          hasMeasuredStream: false,
          searchText: buildTrackSearchText(title, artist.name),
        },
        select: { id: true },
      })
      .catch(() => null);
    if (!track) {
      failed += 1;
      continue;
    }
    trackIds.push(track.id);
    created += 1;
    genreCreated += 1;
  }

  // One public rail per genre, refreshed to the tracks just gathered.
  if (owner && trackIds.length > 0) {
    const kind = `audius_${slugify(genre, 'genre')}`;
    const currentItems = await prisma.playlistItem.count({ where: { playlist: { isAuto: true, autoKind: kind } } }).catch(() => 0);
    const existingPl = await prisma.playlist.findFirst({ where: { isAuto: true, autoKind: kind }, select: { id: true } });
    const pl =
      existingPl ??
      (await prisma.playlist
        .create({
          data: {
            ownerId: owner.id,
            title: `ترند آدیوس — ${genre}`,
            description: 'ترک‌های کامل از شبکهٔ Audius؛ فایل اصلی، بدون نسخهٔ دمو',
            isPublic: true,
            isAuto: true,
            autoKind: kind,
            coverUrl: (await prisma.track.findUnique({ where: { id: trackIds[0] }, select: { coverUrl: true } }))?.coverUrl ?? null,
          },
          select: { id: true },
        })
        .catch(() => null));
    if (pl && trackIds.length >= currentItems) {
      await prisma.playlistItem.deleteMany({ where: { playlistId: pl.id } });
      await prisma.playlistItem
        .createMany({ data: trackIds.map((trackId, position) => ({ playlistId: pl.id, trackId, position })), skipDuplicates: true })
        .catch(() => {});
    }
  }

  console.log(`${genre.padEnd(12)} found=${String(rows.length).padStart(3)} new=${String(genreCreated).padStart(3)}`);
  await sleep(400);
}

const after = await prisma.track.count();
const bySource = await prisma.track.groupBy({ by: ['source'], _count: { _all: true } });
console.log(`\ncreated=${created} existed=${existed} failed=${failed} | tracks ${before} -> ${after}`);
console.log('by source:', JSON.stringify(bySource.map((r) => `${r.source}:${r._count._all}`)));
process.exit(0);
