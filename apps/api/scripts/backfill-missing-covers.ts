import 'dotenv/config';
import { prisma } from '../src/db';
import { resolveAndMirrorCover } from '../src/covers';
import { isUnairableTrack } from '../src/live-radio';

/**
 * Fill artwork for rows that have none.
 *
 * `fill-missing-covers.ts` paints a generated tile, which keeps the layout tidy but
 * is not a cover. This asks the real providers first (the same chain the crawler
 * uses: the row's own URL → Deezer → iTunes) and mirrors the image locally, so the
 * phone and the browser both paint it and no third-party host can rot it later.
 *
 *   npx tsx scripts/backfill-missing-covers.ts [--limit 200] [--dry-run]
 */
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const limitIdx = args.indexOf('--limit');
const limit = limitIdx >= 0 ? Number(args[limitIdx + 1] ?? 200) : 200;

async function main() {
  const rows = await prisma.track.findMany({
    where: { hiddenFromPublic: false, coverUrl: null },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: { id: true, title: true, artistName: true },
  });
  let filled = 0;
  let missed = 0;
  for (const row of rows) {
    if (isUnairableTrack(row)) {
      missed += 1;
      continue;
    }
    const url = await resolveAndMirrorCover(null, row.artistName, row.title).catch(() => null);
    if (!url) {
      missed += 1;
      continue;
    }
    if (!dryRun) {
      await prisma.track.update({ where: { id: row.id }, data: { coverUrl: url } });
    }
    filled += 1;
    if (filled % 10 === 0) console.log(`… ${filled} filled`);
  }
  console.log(`${dryRun ? '[dry-run] ' : ''}scanned=${rows.length} filled=${filled} missed=${missed}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
