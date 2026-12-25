import 'dotenv/config';
import os from 'node:os';
import path from 'node:path';
import { prisma } from '../src/db';
import { probeStreamDetails } from '../src/lib';
import { persist } from '../src/sourcer';
import {
  parseRadioJavanEpisode,
  parseRadioJavanPost,
  parseRadioJavanShow,
  rjPodcastStream,
  rjStream,
} from '@kanzhe/sourcer';

/**
 * Bulk import straight from Radio Javan's own sitemap.
 *
 * `https://www.radiojavan.com/sitemap_play.xml` (7 MB, ~36k URLs) lists every
 * song, artist, podcast show and podcast episode the site publishes. Everything
 * below is derived from that list plus each page's OpenGraph tags — no private
 * endpoint is reverse-engineered, and the audio URL is the same pattern the
 * player itself builds.
 *
 * Requires the operator session in `apps/api/.env`:
 *   KANZHE_IMPORT_COOKIE=…   KANZHE_IMPORT_USER_AGENT=…
 *
 * Usage:
 *   npx tsx scripts/import-radiojavan.ts sitemap            # refresh the cache + counts
 *   npx tsx scripts/import-radiojavan.ts artists 5000        # create artist rows
 *   npx tsx scripts/import-radiojavan.ts songs 400           # import N songs (resumable)
 *   npx tsx scripts/import-radiojavan.ts podcasts 200 60     # shows, episodes per show
 */
const COOKIE = process.env.KANZHE_IMPORT_COOKIE ?? '';
const UA =
  process.env.KANZHE_IMPORT_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CACHE = path.join(os.tmpdir(), 'kanzhe-rj-sitemap.json');
/**
 * Songs the media host answers "Not found" for. A large part of the older
 * catalogue has no file behind `mp3_320.mp3`, and because those rows never get a
 * sourceId they were retried at the head of every batch — so each run re-probed
 * the same dead slugs and advanced only by the number that happened to work.
 */
const DEAD = path.join(os.tmpdir(), 'kanzhe-rj-dead.json');
const DELAY_MS = 350;

interface SitemapIndex {
  fetchedAt: string;
  songs: string[];
  artists: string[];
  shows: string[];
  episodes: string[];
  other: string[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string, attempts = 3): Promise<string | null> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(url, {
        headers: { Cookie: COOKIE, 'User-Agent': UA, Accept: 'text/html,application/xml' },
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) {
        console.warn(`  ${res.status} ${url}`);
        return null;
      }
      return await res.text();
    } catch (err) {
      if (i === attempts - 1) console.warn(`  failed ${url}: ${(err as Error).message.slice(0, 60)}`);
      await sleep(600 * (i + 1));
    }
  }
  return null;
}

async function loadSitemap(force = false): Promise<SitemapIndex> {
  if (!force) {
    try {
      const cached = JSON.parse(await (await import('node:fs/promises')).readFile(CACHE, 'utf8')) as SitemapIndex;
      // A day-old index is fine: the sitemap is a catalogue of what exists, not a feed.
      if (Date.now() - Date.parse(cached.fetchedAt) < 24 * 3600_000 && cached.songs.length > 0) return cached;
    } catch {
      /* no usable cache */
    }
  }
  const xml = await get('https://www.radiojavan.com/sitemap_play.xml');
  if (!xml) throw new Error('could not download the Radio Javan sitemap');
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1] as string);
  const index: SitemapIndex = { fetchedAt: new Date().toISOString(), songs: [], artists: [], shows: [], episodes: [], other: [] };
  for (const url of urls) {
    if (/\/song\//.test(url)) index.songs.push(url);
    else if (/\/podcast\/show\//.test(url)) index.shows.push(url);
    else if (/\/podcast\//.test(url)) index.episodes.push(url);
    else if (/\/artist\//.test(url)) index.artists.push(url);
    else index.other.push(url);
  }
  const fs = await import('node:fs/promises');
  await fs.writeFile(CACHE, JSON.stringify(index), 'utf8');
  return index;
}

const titleCase = (slug: string) =>
  slug
    .split('-')
    .map((part) => (part.length <= 2 && part === part.toLowerCase() ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');

async function readDead(): Promise<Set<string>> {
  try {
    const raw = JSON.parse(await (await import('node:fs/promises')).readFile(DEAD, 'utf8')) as string[];
    return new Set(raw);
  } catch {
    return new Set();
  }
}

async function writeDead(dead: Set<string>): Promise<void> {
  const fs = await import('node:fs/promises');
  await fs.writeFile(DEAD, JSON.stringify([...dead]), 'utf8');
}

async function importSongs(limit: number): Promise<void> {
  const index = await loadSitemap();
  const dead = await readDead();
  const known = new Set(
    (
      await prisma.track.findMany({
        where: { sourceId: { startsWith: 'rj-' } },
        select: { sourceId: true },
      })
    ).map((r) => r.sourceId as string),
  );
  const slugOf = (u: string) => (u.split('/').pop() ?? '').replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
  const pending = index.songs
    .filter((u) => !known.has(`rj-${u.split('/').pop()}`) && !dead.has(slugOf(u)))
    .slice(0, limit);
  console.log(
    `songs in sitemap: ${index.songs.length} | already imported: ${known.size} | known-unavailable: ${dead.size} | this run: ${pending.length}`,
  );

  let saved = 0;
  let skipped = 0;
  let cursor = 0;
  const worker = async () => {
    while (cursor < pending.length) {
      const url = pending[cursor];
      cursor += 1;
      if (!url) continue;
      const html = await get(url);
      await sleep(DELAY_MS);
      if (!html) {
        skipped += 1;
        continue;
      }
      const post = parseRadioJavanPost(html, url);
      if (!post) {
        skipped += 1;
        dead.add(slugOf(url));
        continue;
      }
      // Sitemap slugs are editorial and occasionally malformed
      // ("koorosh-khooneye-man-"); the media host only serves a clean slug, so
      // trim the edges and skip whatever still fails validation instead of
      // aborting a 600-item run on item 7.
      const cleanSlug = post.slug.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
      if (!cleanSlug) {
        skipped += 1;
        continue;
      }
      // The sitemap carries ids the player rejects (trailing hyphens) and rjStream
      // throws on them; one such id used to abort a 600-song run on item 7.
      try {
        rjStream(cleanSlug);
      } catch {
        skipped += 1;
        dead.add(cleanSlug);
        continue;
      }
      try {
        // The probe gate inside persist() is what keeps an unplayable row out of
        // the catalogue; a 404 here is a track the network no longer hosts.
        const ok = await persist({
          title: post.title,
          artist: post.artist,
          streamUrl: rjStream(cleanSlug),
          source: 'radiojavan',
          coverUrl: post.cover,
          bitrate: 320,
          sourceUrl: url,
          sourceId: `rj-${cleanSlug}`,
          albumTitle: post.albumTitle,
        });
        if (ok) saved += 1;
        else {
          skipped += 1;
          dead.add(cleanSlug);
        }
      } catch (err) {
        skipped += 1;
        console.warn(`  item failed (${cleanSlug}): ${(err as Error).message.slice(0, 70)}`);
      }
      if ((saved + skipped) % 25 === 0) console.log(`  … ${saved} saved / ${saved + skipped} seen`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  await writeDead(dead);
  const total = await prisma.track.count({ where: { source: 'radiojavan' } });
  console.log(`saved ${saved}, skipped ${skipped} | radiojavan tracks now ${total} | unavailable recorded ${dead.size}`);
}

async function importArtists(limit: number): Promise<void> {
  const index = await loadSitemap();
  const rows = index.artists.slice(0, limit);
  console.log(`artists in sitemap: ${index.artists.length} | this run: ${rows.length}`);
  let created = 0;
  for (const url of rows) {
    const slug = url.split('/').pop() as string;
    if (!slug) continue;
    const name = titleCase(slug);
    const exists = await prisma.artist.findFirst({ where: { slug }, select: { id: true } });
    if (exists) continue;
    try {
      await prisma.artist.create({ data: { name, slug } });
      created += 1;
    } catch {
      // a slug already taken by another spelling of the same artist
    }
  }
  const total = await prisma.artist.count();
  console.log(`created ${created} artists | artists now ${total}`);
}

async function importPodcasts(maxEpisodes: number, perShow: number): Promise<void> {
  const index = await loadSitemap();
  // The sitemap lists episodes, not shows: each episode page links to its show,
  // so the shows are discovered from the episodes and fetched once.
  const episodes = index.episodes.slice(0, maxEpisodes);
  console.log(`podcast episodes in sitemap: ${index.episodes.length} | this run: ${episodes.length}`);
  const showCache = new Map<string, string | null>(); // show slug -> db id
  let eps = 0;
  let fails = 0;

  const ensureShow = async (showSlug: string): Promise<string | null> => {
    if (showCache.has(showSlug)) return showCache.get(showSlug) ?? null;
    const url = `https://play.radiojavan.com/podcast/show/${showSlug}`;
    const html = await get(url);
    await sleep(DELAY_MS);
    if (!html) {
      showCache.set(showSlug, null);
      return null;
    }
    const show = parseRadioJavanShow(html, url);
    if (!show) {
      showCache.set(showSlug, null);
      return null;
    }
    const row = await prisma.podcastShow.upsert({
      where: { externalId: `rj-show-${show.slug}` },
      create: {
        title: show.title,
        description: show.description ?? null,
        coverUrl: show.cover ?? null,
        source: 'radiojavan',
        externalId: `rj-show-${show.slug}`,
      },
      update: { title: show.title, coverUrl: show.cover ?? null, description: show.description ?? null },
      select: { id: true },
    });
    showCache.set(showSlug, row.id);
    return row.id;
  };

  const perShowCount = new Map<string, number>();
  let cursor = 0;
  const worker = async () => {
    while (cursor < episodes.length) {
      const url = episodes[cursor];
      cursor += 1;
      if (!url) continue;
      try {
      const html = await get(url);
      await sleep(DELAY_MS);
      if (!html) {
        fails += 1;
        continue;
      }
      const ep = parseRadioJavanEpisode(html, url);
      if (!ep) {
        fails += 1;
        continue;
      }
      const showSlug = /\/podcast\/show\/([a-z0-9_-]{2,80})/i.exec(html)?.[1] ?? null;
      if (!showSlug) {
        fails += 1;
        continue;
      }
      if ((perShowCount.get(showSlug) ?? 0) >= perShow) continue;
      const showId = await ensureShow(showSlug);
      if (!showId) {
        fails += 1;
        continue;
      }
      let streamUrl: string;
      try {
        streamUrl = rjPodcastStream(ep.slug.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''));
      } catch {
        fails += 1;
        continue;
      }
      const probe = await probeStreamDetails(streamUrl);
      if (!probe.ok) {
        fails += 1;
        continue;
      }
      const duration = probe.totalBytes ? Math.round(probe.totalBytes / (320_000 / 8)) : null;
      const show = await prisma.podcastShow.findUnique({ where: { id: showId }, select: { coverUrl: true } });
      await prisma.podcastEpisode.upsert({
        where: { showId_externalId: { showId, externalId: `rj-ep-${ep.slug}` } },
        create: {
          showId,
          title: ep.title,
          description: ep.host ? `میزبان: ${ep.host}` : null,
          coverUrl: ep.cover ?? show?.coverUrl ?? null,
          streamUrl,
          duration,
          // The probe above is the proof the play route requires.
          streamCheckedAt: new Date(),
          externalId: `rj-ep-${ep.slug}`,
        },
        update: {
          title: ep.title,
          coverUrl: ep.cover ?? show?.coverUrl ?? null,
          streamUrl,
          duration,
          streamCheckedAt: new Date(),
        },
      });
      perShowCount.set(showSlug, (perShowCount.get(showSlug) ?? 0) + 1);
      eps += 1;
      if (eps % 20 === 0) console.log(`  … ${eps} episodes, ${showCache.size} shows`);
      } catch (err) {
        fails += 1;
        console.warn(`  episode failed (${url}): ${(err as Error).message.slice(0, 70)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 3 }, worker));

  const totalShows = await prisma.podcastShow.count({ where: { source: 'radiojavan' } });
  const totalEps = await prisma.podcastEpisode.count();
  console.log(`episodes saved ${eps}, failed ${fails} | shows touched ${showCache.size} | library: ${totalShows} shows / ${totalEps} episodes`);
}

const [mode = 'sitemap', a1, a2] = process.argv.slice(2);

try {
  if (!COOKIE) {
    console.error('KANZHE_IMPORT_COOKIE is empty — Radio Javan answers 403 without the operator session.');
    process.exit(1);
  }
  if (mode === 'sitemap') {
    const index = await loadSitemap(true);
    console.log(
      JSON.stringify(
        { songs: index.songs.length, artists: index.artists.length, shows: index.shows.length, episodes: index.episodes.length, other: index.other.length, cached: CACHE },
        null,
        1,
      ),
    );
  } else if (mode === 'songs') {
    await importSongs(Number(a1 ?? 200));
  } else if (mode === 'artists') {
    await importArtists(Number(a1 ?? 5000));
  } else if (mode === 'podcasts') {
    await importPodcasts(Number(a1 ?? 50), Number(a2 ?? 40));
  } else {
    console.error(`unknown mode: ${mode}`);
    process.exit(1);
  }
} finally {
  await prisma.$disconnect();
}
