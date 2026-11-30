import { runSourceInner } from './src/sourcer';
import { prisma } from './src/db';

/**
 * Archive backfill: walk deeper than the routine crawl (which only reads the
 * newest pages), so the Persian catalogue has real depth behind the newest posts.
 */
const key = process.argv[2] ?? 'tehranmusic';
const chunks = (process.argv[3] ?? '2,7,12,17,22,27').split(',').map((n) => Number(n.trim())).filter(Boolean);

let totalNew = 0;
for (const startPage of chunks) {
  const started = Date.now();
  try {
    const outcome = await runSourceInner(key, 50, { startPage, maxPages: startPage + 4 });
    const seconds = Math.round((Date.now() - started) / 1000);
    console.log(`pages ${startPage}-${startPage + 4}: ${outcome.status} seen=${outcome.seen} saved=${outcome.saved} (${seconds}s)`);
    totalNew += outcome.saved ?? 0;
  } catch (err) {
    console.log(`pages ${startPage}-${startPage + 4}: FAILED ${(err as Error).message.slice(0, 100)}`);
  }
}
const count = await prisma.track.count();
const bySource = await prisma.track.groupBy({ by: ['source'], _count: { _all: true } });
console.log(`total new=${totalNew} | tracks now ${count}`);
console.log('by source:', JSON.stringify(bySource.map((r) => ({ s: r.source, n: r._count._all }))));
process.exit(0);
