import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { parseRadioJavanAlbum, rjStream } from '@jamiomusic/sourcer';
import { slugify } from '../src/lib';

/**
 * Fill the album archive from Radio Javan's own album pages.
 *
 * Songs are the wrong unit for an archive: an artist with six albums looked like an
 * artist with one long list of tracks, because a *song* page only names its album
 * when that album has one, and most Iranian releases are singles. Album pages do
 * carry the album id, its cover and its membership, so the crawl starts at the
 * artist, lists their albums, and assigns every song on each album to it.
 *
 *   npx tsx scripts/import-albums.ts [artists] [concurrency=3] [--no-add]
 *
 * `--no-add` only groups tracks already in the catalogue; without it, album
 * members that are missing are probed and imported.
 */
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const addMissing = !process.argv.includes('--no-add');
/** Walk artists with no tracks yet — their albums are the point. */
const includeEmpty = process.argv.includes('--all');
const artistsLimit = Math.max(1, Number(args[0] ?? 300));
/** Walk the list in windows: a second run continues where the first stopped. */
const artistsSkip = Math.max(0, Number(args[2] ?? 0));
const concurrency = Math.max(1, Math.min(6, Number(args[1] ?? 3)));

const COOKIE = process.env.JAMIO_IMPORT_COOKIE ?? '';
const UA =
  process.env.JAMIO_IMPORT_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const db = new PrismaClient();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const get = async (url: string): Promise<string | null> => {
  try {
    const res = await fetch(url, {
      headers: { Cookie: COOKIE, 'User-Agent': UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
};

/** A HEAD on the file the player would stream — never store an unproven URL. */
const probe = async (url: string): Promise<boolean> => {
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': UA, Referer: 'https://play.radiojavan.com/' },
      signal: AbortSignal.timeout(20_000),
    });
    return res.ok && Number(res.headers.get('content-length') ?? 0) > 200_000;
  } catch {
    return false;
  }
};

const albumLinks = (html: string): string[] =>
  [...new Set([...html.matchAll(/\/album\/([a-z0-9-]+)/g)].map((m) => m[1]!))].filter(Boolean);

/** Album pages emit trailing-hyphen slugs (`…-key-`) for ids that no longer exist. */
const tidySlug = (slug: string): string => slug.replace(/-+$/, '').replace(/^-+/, '');

const songLinks = (html: string): string[] =>
  [...new Set([...html.matchAll(/\/song\/([a-z0-9-]+)/g)].map((m) => tidySlug(m[1]!)))]
    .filter((slug) => slug.length > 2 && /[a-z]/.test(slug));

async function ensureArtist(name: string): Promise<string> {
  const found = await db.artist.findFirst({ where: { name }, select: { id: true } });
  if (found) return found.id;
  const base = slugify(name, 'artist');
  let slug = base;
  for (let i = 2; i < 40; i += 1) {
    const taken = await db.artist.findFirst({ where: { slug }, select: { id: true } });
    if (!taken) break;
    slug = `${base}-${i}`;
  }
  const created = await db.artist.create({ data: { name, slug } });
  return created.id;
}

interface Counters {
  albums: number;
  grouped: number;
  added: number;
}

async function importAlbum(albumSlug: string, counters: Counters): Promise<void> {
  const url = `https://play.radiojavan.com/album/${albumSlug}`;
  const html = await get(url);
  if (!html) return;
  const meta = parseRadioJavanAlbum(html);
  if (!meta.title) return;
  const artistName = meta.artist ?? '';
  const artistId = artistName ? await ensureArtist(artistName) : null;
  counters.albums += 1;

  const songs = songLinks(html);
  for (const songSlug of songs) {
    const sourceId = `rj-${songSlug}`;
    const existing = await db.track.findFirst({ where: { sourceId }, select: { id: true, albumTitle: true, coverUrl: true } });
    if (existing) {
      if (existing.albumTitle !== meta.title) {
        await db.track.update({
          where: { id: existing.id },
          data: {
            albumTitle: meta.title,
            ...(artistId && !existing.coverUrl && meta.cover ? { coverUrl: meta.cover } : {}),
          },
        });
        counters.grouped += 1;
      }
      continue;
    }
    if (!addMissing) continue;

    let streamUrl: string;
    try {
      streamUrl = rjStream(songSlug);
    } catch {
      // A slug the player itself would reject is not a track.
      continue;
    }
    if (!(await probe(streamUrl))) continue;
    // The title lives on the song page, not the album page; the slug is a
    // readable stand-in and the next enrichment pass replaces it.
    const title = songSlug.replace(new RegExp(`^${slugify(artistName, 'x')}-`), '').replace(/-/g, ' ');
    try {
      const slug = `rj-${songSlug}`.slice(0, 120);
      await db.track.create({
        data: {
          slug,
          title: title || songSlug,
          artistName,
          ...(artistId ? { artistId } : {}),
          albumTitle: meta.title,
          coverUrl: meta.cover ?? null,
          streamUrl,
          source: 'radiojavan',
          sourceId,
          sourceUrl: `https://play.radiojavan.com/song/${songSlug}`,
          duration: 0,
        },
      });
      counters.added += 1;
    } catch {
      /* a duplicate or a constraint we already handled elsewhere */
    }
    await sleep(280);
  }
}

async function main(): Promise<void> {
  // `--all` walks artists the catalogue has NO tracks for, which is the other half
  // of the archive: an artist that exists but plays nothing is worse than a gap.
  const artists = await db.artist.findMany({
    // With --all, skip artists that already have credits: after the credit split a
  // featured artist owns rows through TrackArtist and would be walked every window.
  where: includeEmpty
    ? { tracks: { none: {} }, credits: { none: {} } }
    : { tracks: { some: { source: 'radiojavan' } } },
    select: { name: true, slug: true, _count: { select: { tracks: true } } },
    orderBy: includeEmpty ? { tracks: { _count: 'asc' } } : { tracks: { _count: 'desc' } },
    skip: artistsSkip,
    take: artistsLimit,
  });
  console.log(`artists to walk: ${artists.length} (from ${artistsSkip}) | add missing tracks: ${addMissing} | concurrency ${concurrency}`);

  const counters: Counters = { albums: 0, grouped: 0, added: 0 };
  let cursor = 0;

  const worker = async () => {
    while (cursor < artists.length) {
      const artist = artists[cursor];
      cursor += 1;
      if (!artist) continue;
      const html = await get(`https://play.radiojavan.com/artist/${artist.slug}`);
      if (!html) {
        await sleep(400);
        continue;
      }
      for (const albumSlug of albumLinks(html)) {
        await importAlbum(albumSlug, counters);
      }
      if (cursor % 5 === 0) {
        console.log(`  … ${cursor}/${artists.length} artists | ${counters.albums} albums | ${counters.grouped} grouped | ${counters.added} added`);
      }
      await sleep(300);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));

  const withAlbum = await db.track.count({ where: { albumTitle: { not: null } } });
  const albums = await db.track.groupBy({ by: ['albumTitle'], where: { albumTitle: { not: null } }, _count: true });
  console.log(`albums seen ${counters.albums} | tracks grouped ${counters.grouped} | tracks added ${counters.added}`);
  console.log(`catalogue: ${withAlbum} tracks in albums, ${albums.length} distinct albums`);
}

try {
  await main();
} finally {
  await db.$disconnect();
}
