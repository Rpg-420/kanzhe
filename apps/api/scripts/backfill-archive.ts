import { prisma } from '../src/db';
import { runSourceInner } from '../src/sourcer';

/**
 * Walk a source's archive deeper than the routine crawl does.
 *
 * The routine crawl reads the newest pages only (pages 2-5, capped by the run
 * limit), so an older half of a site can never enter the catalogue no matter how
 * often it runs. This walks a page range on demand.
 *
 *   npx tsx scripts/backfill-archive.ts tehranmusic 2,7,12,17,22,27
 */
const key = process.argv[2] ?? 'tehranmusic';
const chunks = (process.argv[3] ?? '2,7,12,17,22,27')
  .split(',')
  .map((n) => Number(n.trim()))
  .filter((n) => Number.isFinite(n) && n >= 2);

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const before = await prisma.track.count();
let totalNew = 0;

for (const startPage of chunks) {
  const started = Date.now();
  try {
    const outcome = await runSourceInner(key, 50, { startPage, maxPages: startPage + 4 });
    const seconds = Math.round((Date.now() - started) / 1000);
    console.log(`pages ${startPage}-${startPage + 4}: ${outcome.status} seen=${outcome.seen} saved=${outcome.saved} (${seconds}s)`);
    totalNew += outcome.saved ?? 0;
  } catch (err) {
    console.log(`pages ${startPage}-${startPage + 4}: FAILED ${(err as Error).message.slice(0, 120)}`);
  }
}

const after = await prisma.track.count();
const bySource = await prisma.track.groupBy({ by: ['source'], _count: { _all: true } });
console.log(`new=${totalNew} | tracks ${before} -> ${after}`);
console.log('by source:', JSON.stringify(bySource.map((r) => ({ s: r.source, n: r._count._all }))));
process.exit(0);
