/**
 * Rebuild the `searchText` corpus for every Track row.
 *
 * The column is a CACHE of lib/search-core.ts, not source: run this after changing
 * the normaliser, or once after adding the column to an existing database.
 *
 *   npx tsx scripts/backfill-search-text.ts
 */
import { PrismaClient } from '@prisma/client';
import { buildTrackSearchText } from '../src/lib/search-core';

const prisma = new PrismaClient();

async function main() {
  let cursor: string | undefined;
  let done = 0;
  for (;;) {
    const batch = await prisma.track.findMany({
      take: 500,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      orderBy: { id: 'asc' },
      select: { id: true, title: true, artistName: true, searchText: true },
    });
    if (batch.length === 0) break;
    for (const t of batch) {
      const next = buildTrackSearchText(t.title, t.artistName);
      if (t.searchText !== next) {
        await prisma.track.update({ where: { id: t.id }, data: { searchText: next } });
      }
    }
    done += batch.length;
    cursor = batch[batch.length - 1].id;
    console.log(`…${done}`);
  }
  console.log(`backfill done — ${done} tracks`);
}

main().finally(() => prisma.$disconnect());
