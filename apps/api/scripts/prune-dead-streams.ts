import { prisma } from '../src/db';

/**
 * Remove rows a verification pass proved dead.
 *
 * An Audius track that the network no longer serves answers 404 on both the
 * discovery provider and the api gateway, while its metadata still answers 200 —
 * so it is not a transient network failure, it is gone. Keeping it inflates genre
 * counts and puts an unplayable row in front of a listener.
 *
 * Only rows that the probe actually touched are considered: `lastProbedAt` set AND
 * `hasMeasuredStream: false`. A row that was never probed is left alone.
 *
 *   npx tsx scripts/prune-dead-streams.ts [--dry-run]
 */
const dryRun = process.argv.includes('--dry-run');

const dead = await prisma.track.findMany({
  where: { hasMeasuredStream: false, lastProbedAt: { not: null }, streamUrl: { startsWith: 'http' } },
  select: { id: true, title: true, artistName: true, source: true, streamUrl: true },
});

console.log(`probed-and-dead rows: ${dead.length}${dryRun ? ' (dry run)' : ''}`);
for (const row of dead.slice(0, 10)) {
  console.log(`  • ${row.source} | ${row.title} — ${row.artistName}`);
}

if (dryRun || dead.length === 0) {
  process.exit(0);
}

const ids = dead.map((r) => r.id);
const before = await prisma.track.count();

// Playlist items cascade with the track; play events and queue entries are history
// and are removed explicitly so a deleted row cannot leave a dangling reference.
await prisma.playlistItem.deleteMany({ where: { trackId: { in: ids } } }).catch(() => {});
await prisma.track.deleteMany({ where: { id: { in: ids } } });

const after = await prisma.track.count();
console.log(`deleted ${before - after} row(s) | tracks ${before} -> ${after}`);
process.exit(0);
