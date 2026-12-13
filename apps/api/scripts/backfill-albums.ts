import 'dotenv/config';
import { prisma } from '../src/db';
import { parseRadioJavanPost } from '@jamiomusic/sourcer';

/**
 * Backfill album titles for songs imported before the parser read them.
 *
 * The album lives in the song page's schema.org block, and the URL only carries a
 * slug, so an import that skipped that block left thousands of tracks with
 * `albumTitle: null` — the album archive grouped by album title therefore looked
 * empty even though the tracks were all there.
 *
 *   npx tsx scripts/backfill-albums.ts [limit] [concurrency=4]
 */
const limit = Math.max(1, Number(process.argv[2] ?? 100_000));
const concurrency = Math.max(1, Math.min(8, Number(process.argv[3] ?? 4)));
const COOKIE = process.env.JAMIO_IMPORT_COOKIE ?? '';
const UA =
  process.env.JAMIO_IMPORT_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const rows = await prisma.track.findMany({
    where: { source: 'radiojavan', albumTitle: null, sourceUrl: { not: null } },
    select: { id: true, sourceUrl: true, coverUrl: true },
    take: limit,
  });
  const total = await prisma.track.count({ where: { source: 'radiojavan', albumTitle: null } });
  console.log(`radiojavan tracks without an album: ${total} | this run: ${rows.length} | concurrency ${concurrency}`);

  let filled = 0;
  let failed = 0;
  let cursor = 0;

  const worker = async () => {
    while (cursor < rows.length) {
      const row = rows[cursor];
      cursor += 1;
      if (!row?.sourceUrl) continue;
      try {
        const res = await fetch(row.sourceUrl, {
          headers: { Cookie: COOKIE, 'User-Agent': UA, Accept: 'text/html' },
          signal: AbortSignal.timeout(25_000),
        });
        if (!res.ok) {
          failed += 1;
          continue;
        }
        const html = await res.text();
        const post = parseRadioJavanPost(html, row.sourceUrl);
        if (!post?.albumTitle) {
          failed += 1;
          continue;
        }
        await prisma.track.update({
          where: { id: row.id },
          data: {
            albumTitle: post.albumTitle,
            // A tile or a dead cover is worse than the album's own art.
            ...(post.albumCover && (!row.coverUrl || row.coverUrl.endsWith('.png') || row.coverUrl.startsWith('http'))
              ? { coverUrl: post.albumCover }
              : {}),
          },
        });
        filled += 1;
        if (filled % 100 === 0) console.log(`  … ${filled} filled / ${failed} failed`);
      } catch (err) {
        failed += 1;
        // Surface WHY a row failed, not just that it did: a 403 cookie expiry,
        // a schema drift and a network blip all used to collapse into one silent
        // counter, making this script impossible to debug after the fact.
        console.warn(`  backfill failed for ${row.sourceUrl ?? row.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
      await sleep(250);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  const left = await prisma.track.count({ where: { source: 'radiojavan', albumTitle: null } });
  const albums = await prisma.track.groupBy({ by: ['albumTitle'], where: { albumTitle: { not: null } }, _count: true });
  console.log(`filled ${filled}, failed ${failed} | still missing ${left} | distinct albums ${albums.length}`);
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
