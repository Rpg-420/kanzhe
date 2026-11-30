import { prisma } from '../src/db';

/**
 * One-off merge for tracks that entered twice because the (title, artistName) index
 * compares bytes and providers disagree on casing.
 *
 * Canonical row: the one whose stream was measured, else the longer duration, else
 * the oldest. Everything pointing at the duplicate is repointed before it is
 * deleted, so nothing a user saved disappears with the row.
 */
const dryRun = process.argv.includes('--dry-run');

const groups = (await prisma.$queryRawUnsafe(
  `SELECT lower(title) AS t, lower("artistName") AS a, count(*)::int AS n
   FROM "Track" GROUP BY 1, 2 HAVING count(*) > 1 ORDER BY n DESC`,
)) as Array<{ t: string; a: string; n: number }>;

console.log(`duplicate groups: ${groups.length}${dryRun ? ' (dry run)' : ''}`);

let merged = 0;
let skipped = 0;

for (const group of groups) {
  const rows = await prisma.track.findMany({
    where: { title: { equals: group.t, mode: 'insensitive' }, artistName: { equals: group.a, mode: 'insensitive' } },
    select: { id: true, title: true, artistName: true, source: true, hasMeasuredStream: true, duration: true, createdAt: true },
  });
  if (rows.length < 2) continue;

  const canonical = rows.slice().sort((x, y) => {
    if (x.hasMeasuredStream !== y.hasMeasuredStream) return x.hasMeasuredStream ? -1 : 1;
    if (x.duration !== y.duration) return y.duration - x.duration;
    return x.createdAt.getTime() - y.createdAt.getTime();
  })[0];
  const losers = rows.filter((r) => r.id !== canonical.id);

  console.log(
    `- ${canonical.title} / ${canonical.artistName}: keep ${canonical.source} (${canonical.duration}s)` +
      ` | drop ${losers.map((l) => `${l.source}(${l.duration}s)`).join(', ')}`,
  );
  if (dryRun) continue;

  for (const loser of losers) {
    const items = await prisma.playlistItem.findMany({ where: { trackId: loser.id }, select: { id: true, playlistId: true } });
    for (const item of items) {
      const exists = await prisma.playlistItem
        .findUnique({ where: { playlistId_trackId: { playlistId: item.playlistId, trackId: canonical.id } }, select: { id: true } })
        .catch(() => null);
      if (exists) await prisma.playlistItem.delete({ where: { id: item.id } }).catch(() => {});
      else await prisma.playlistItem.update({ where: { id: item.id }, data: { trackId: canonical.id } }).catch(() => skipped++);
    }

    for (const model of ['playEvent', 'scrobble', 'like', 'trackComment', 'roomQueueItem'] as const) {
      await (prisma[model] as unknown as { updateMany: (args: unknown) => Promise<unknown> })
        .updateMany({ where: { trackId: loser.id }, data: { trackId: canonical.id } })
        .catch(() => skipped++);
    }

    // Per-row artifacts cannot be merged: a variant or a download belongs to one row.
    await prisma.trackVariant.deleteMany({ where: { trackId: loser.id } }).catch(() => {});
    await prisma.downloadTask.deleteMany({ where: { trackId: loser.id } }).catch(() => {});

    try {
      await prisma.track.delete({ where: { id: loser.id } });
      merged += 1;
    } catch {
      skipped += 1;
      console.log(`  ! could not delete ${loser.id} (${loser.source}) - still referenced`);
    }
  }
}

const total = await prisma.track.count();
console.log(`merged ${merged} duplicate row(s); ${skipped} step(s) skipped | tracks now ${total}`);
process.exit(0);
