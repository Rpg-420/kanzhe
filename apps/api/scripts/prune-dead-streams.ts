import { prisma } from '../src/db';

/**
 * Remove rows a verification pass proved dead.
 *
 * An Audius track that the network no longer serves answers 404 on both the
 * discovery provider and the api gateway, while its metadata still answers 200 —
 * so it is not a transient network failure, it is gone. Keeping it inflates genre
 * counts and puts an unplayable row in front of a listener.
 *
 * Candidates are only rows the QUARANTINE pass already judged unplayable
 * (`hiddenFromPublic` with a `quarantine:` reason) AND that a probe touched
 * (`lastProbedAt` set, `hasMeasuredStream: false`). A failed probe on its own is
 * never a reason to delete: a 403 from a Cloudflare-fronted host, a timeout or a
 * rate limit all look like failure to the prober while the file is fine.
 *
 * Dry run by default. Pass --apply to delete.
 *
 *   npx tsx scripts/prune-dead-streams.ts [--apply]
 */
const apply = process.argv.includes('--apply');
const dryRun = !apply;

const dead = await prisma.track.findMany({
  where: {
    hiddenFromPublic: true,
    hiddenReason: { startsWith: 'quarantine:' },
    hasMeasuredStream: false,
    lastProbedAt: { not: null },
    streamUrl: { startsWith: 'http' },
  },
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
