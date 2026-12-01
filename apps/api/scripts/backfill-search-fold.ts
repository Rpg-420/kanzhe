import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { foldConsonants } from '../src/lib/search-core';

/**
 * Fill `Track.searchFold` — the consonant skeleton both scripts fold to.
 *
 * Without it a Persian name never found a Latin-titled track: "معین" matched
 * nothing while "Moein" returned 60 rows. One value per track, written from the
 * same function the query uses.
 *
 *   npx tsx scripts/backfill-search-fold.ts [--apply]
 */
const apply = process.argv.includes('--apply');
const db = new PrismaClient();

async function main(): Promise<void> {
  let cursor: string | undefined;
  let scanned = 0;
  let written = 0;

  for (;;) {
    const page = await db.track.findMany({
      select: { id: true, title: true, artistName: true, searchFold: true },
      orderBy: { id: 'asc' },
      take: 500,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1]!.id;

    for (const track of page) {
      scanned += 1;
      const fold = foldConsonants(`${track.title} ${track.artistName}`);
      if (track.searchFold === fold) continue;
      written += 1;
      if (apply) await db.track.update({ where: { id: track.id }, data: { searchFold: fold } }).catch(() => undefined);
    }
    if (scanned % 2000 === 0) console.log(`  … ${scanned} scanned | ${written} to write`);
  }

  console.log(`${apply ? '' : '[dry run] '}scanned ${scanned} | wrote ${written}`);
}

try {
  await main();
} finally {
  await db.$disconnect();
}
