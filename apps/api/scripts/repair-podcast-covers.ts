import 'dotenv/config';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { prisma } from '../src/db';
import { COVER_DIR, mirrorCover } from '../src/covers';
import { fetchRjApi2 } from '../src/lib/radiojavan';

/**
 * Re-mirror real artwork for Radio Javan podcast shows and episodes.
 *
 * The cover store lost most podcast files (the API served a placeholder tile
 * for them). The desktop API still knows each episode's artwork URL, so this
 * walks the episodes, mirrors the image into the local cover store and then
 * points each show whose cover is missing/remote at its newest episode's cover.
 *
 *   npx tsx scripts/repair-podcast-covers.ts [--apply] [--limit=20]
 */
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const showsOnly = args.includes('--shows-only');
const limitArg = args.find((a) => a.startsWith('--limit='))?.slice('--limit='.length);
const limit = limitArg ? Math.max(1, Number(limitArg)) : 1_000_000;
const concurrency = 4;

type RjPodcast = { photo?: string; photo_large?: string };
const stats = { ok: 0, miss: 0, fail: 0, skip: 0 };

async function main(): Promise<void> {
  const eps = showsOnly
    ? []
    : await prisma.podcastEpisode.findMany({
        orderBy: { id: 'asc' },
        take: limit,
        select: { id: true, externalId: true, showId: true, coverUrl: true, publishedAt: true },
      });
  console.log(`episodes: ${eps.length} | apply=${apply} | showsOnly=${showsOnly}`);
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (;;) {
        const i = next;
        next += 1;
        if (i >= eps.length) return;
        const ep = eps[i]!;
        // Already repaired on an earlier run: skip so a rerun only retries misses.
        const currentName = ep.coverUrl?.startsWith('/api/v1/covers/') ? path.basename(ep.coverUrl) : null;
        if (currentName && existsSync(path.join(COVER_DIR, currentName))) {
          stats.skip += 1;
          continue;
        }
        const slug = ep.externalId?.startsWith('rj-ep-') ? ep.externalId.slice('rj-ep-'.length) : null;
        if (!slug) {
          stats.skip += 1;
          continue;
        }
        try {
          const data = await fetchRjApi2<RjPodcast | null>('podcast', { id: slug }, 10_000).catch(() => null);
          const photo = data?.photo_large || data?.photo;
          if (!photo) {
            stats.miss += 1;
            continue;
          }
          if (!apply) {
            stats.ok += 1;
            if (stats.ok <= 5) console.log('WOULD', ep.externalId, photo);
            continue;
          }
          const local = await mirrorCover(photo, 15_000).catch(() => null);
          if (!local) {
            stats.fail += 1;
            continue;
          }
          await prisma.podcastEpisode.update({ where: { id: ep.id }, data: { coverUrl: local.url } });
          stats.ok += 1;
        } catch (error) {
          stats.fail += 1;
          if (stats.fail <= 5) console.error('EP_ERROR', ep.externalId, error instanceof Error ? error.message : 'unknown');
        }
        const done = stats.ok + stats.miss + stats.fail + stats.skip;
        if (done % 50 === 0) console.log('progress', JSON.stringify(stats));
      }
    }),
  );
  console.log('EP_DONE', JSON.stringify(stats));

  const shows = await prisma.podcastShow.findMany({
    select: { id: true, externalId: true, coverUrl: true, title: true },
  });
  let showOk = 0;
  let showMiss = 0;
  for (const show of shows) {
    const name = show.coverUrl?.startsWith('/api/v1/covers/') ? path.basename(show.coverUrl) : null;
    const exists = Boolean(name && existsSync(path.join(COVER_DIR, name)));
    if (exists) continue;
    const newest = await prisma.podcastEpisode.findFirst({
      where: { showId: show.id, coverUrl: { startsWith: '/api/v1/covers/' } },
      orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
      select: { coverUrl: true },
    });
    const epName = newest?.coverUrl ? path.basename(newest.coverUrl) : null;
    let target = newest?.coverUrl && epName && existsSync(path.join(COVER_DIR, epName)) ? newest.coverUrl : null;
    if (!target) {
      // Shows without episodes (or whose episodes had no artwork) still have
      // their own artwork on the desktop API: the show's slug is the externalId
      // without the `rj-show-` prefix.
      const slug = show.externalId?.startsWith('rj-show-') ? show.externalId.slice('rj-show-'.length) : null;
      const data = slug
        ? await fetchRjApi2<RjPodcast | null>('podcast', { id: slug }, 10_000).catch(() => null)
        : null;
      const photo = data?.photo_large || data?.photo;
      if (photo) {
        const local = apply ? await mirrorCover(photo, 15_000).catch(() => null) : { url: photo };
        if (local?.url) target = local.url;
      }
    }
    if (!target) {
      showMiss += 1;
      console.log('SHOW_NO_EP_COVER', show.externalId, show.title);
      continue;
    }
    if (apply) await prisma.podcastShow.update({ where: { id: show.id }, data: { coverUrl: target } });
    showOk += 1;
    if (showOk <= 10) console.log('SHOW', show.externalId, '->', target);
  }
  console.log(`SHOWS_DONE ok=${showOk} miss=${showMiss}`);
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
