import 'dotenv/config';
import { prisma } from '../src/db';
import { isLocalCover, mirrorCover } from '../src/covers';

/**
 * Mirror every remote cover into the local store.
 *
 *   npx tsx scripts/mirror-covers.ts [concurrency=8] [max=100000] [--dry-run]
 *
 * A cover that 404s or 503s is left exactly as it was, so a later run retries it;
 * a cover that comes back is rewritten to `/api/v1/covers/<hash>.<ext>`, which the
 * API serves itself with an immutable cache header.
 */
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dryRun = process.argv.includes('--dry-run');
const concurrency = Math.max(1, Math.min(16, Number(args[0] ?? 8)));
const max = Math.max(1, Number(args[1] ?? 100_000));

async function main() {
  const tracks = await prisma.track.findMany({
    where: { coverUrl: { startsWith: 'http' } },
    select: { id: true, coverUrl: true },
    take: max,
  });
  const artists = await prisma.artist.findMany({
    where: { avatarUrl: { startsWith: 'http' } },
    select: { id: true, avatarUrl: true },
    take: max,
  });
  // Podcast art is served from the same Radio Javan asset host, which some
  // networks cannot reach at all — a listener on that network sees a row of blank
  // cards while the catalogue itself is fine.
  const shows = await prisma.podcastShow.findMany({
    where: { coverUrl: { startsWith: 'http' } },
    select: { id: true, coverUrl: true },
    take: max,
  });
  const episodes = await prisma.podcastEpisode.findMany({
    where: { coverUrl: { startsWith: 'http' } },
    select: { id: true, coverUrl: true },
    take: max,
  });
  console.log(
    `remote covers — tracks ${tracks.length}, artists ${artists.length}, shows ${shows.length}, episodes ${episodes.length} | concurrency ${concurrency}${dryRun ? ' (dry run)' : ''}`,
  );

  // One download per distinct URL: an artist avatar is usually the same file as a
  // track cover, and albums share artwork across every track on them.
  const byUrl = new Map<string, { trackIds: string[]; artistIds: string[]; showIds: string[]; episodeIds: string[] }>();
  for (const t of tracks) {
    if (!t.coverUrl || isLocalCover(t.coverUrl)) continue;
    const entry = byUrl.get(t.coverUrl) ?? { trackIds: [], artistIds: [], showIds: [], episodeIds: [] };
    entry.trackIds.push(t.id);
    byUrl.set(t.coverUrl, entry);
  }
  for (const a of artists) {
    if (!a.avatarUrl || isLocalCover(a.avatarUrl)) continue;
    const entry = byUrl.get(a.avatarUrl) ?? { trackIds: [], artistIds: [], showIds: [], episodeIds: [] };
    entry.artistIds.push(a.id);
    byUrl.set(a.avatarUrl, entry);
  }
  for (const sh of shows) {
    if (!sh.coverUrl || isLocalCover(sh.coverUrl)) continue;
    const entry = byUrl.get(sh.coverUrl) ?? { trackIds: [], artistIds: [], showIds: [], episodeIds: [] };
    entry.showIds.push(sh.id);
    byUrl.set(sh.coverUrl, entry);
  }
  for (const ep of episodes) {
    if (!ep.coverUrl || isLocalCover(ep.coverUrl)) continue;
    const entry = byUrl.get(ep.coverUrl) ?? { trackIds: [], artistIds: [], showIds: [], episodeIds: [] };
    entry.episodeIds.push(ep.id);
    byUrl.set(ep.coverUrl, entry);
  }
  const urls = [...byUrl.keys()];
  console.log(`distinct remote image urls: ${urls.length}`);

  let ok = 0;
  let failed = 0;
  let bytes = 0;
  let cursor = 0;
  const started = Date.now();

  const worker = async () => {
    while (cursor < urls.length) {
      const url = urls[cursor];
      cursor += 1;
      if (!url) continue;
      let mirrored: { url: string; bytes: number } | null = null;
      try {
        mirrored = await mirrorCover(url);
      } catch {
        mirrored = null;
      }
      if (!mirrored) {
        failed += 1;
        continue;
      }
      ok += 1;
      bytes += mirrored.bytes;
      const entry = byUrl.get(url);
      if (!dryRun && entry) {
        if (entry.trackIds.length > 0) {
          await prisma.track.updateMany({ where: { id: { in: entry.trackIds } }, data: { coverUrl: mirrored.url } });
        }
        if (entry.artistIds.length > 0) {
          await prisma.artist.updateMany({ where: { id: { in: entry.artistIds } }, data: { avatarUrl: mirrored.url } });
        }
        if (entry.showIds.length > 0) {
          await prisma.podcastShow.updateMany({ where: { id: { in: entry.showIds } }, data: { coverUrl: mirrored.url } });
        }
        if (entry.episodeIds.length > 0) {
          await prisma.podcastEpisode.updateMany({ where: { id: { in: entry.episodeIds } }, data: { coverUrl: mirrored.url } });
        }
      }
      if ((ok + failed) % 100 === 0) {
        const secs = Math.round((Date.now() - started) / 1000);
        console.log(`  … ${ok} ok / ${failed} failed (${Math.round(bytes / 1024 / 1024)} MB, ${secs}s)`);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  const remaining = await prisma.track.count({ where: { coverUrl: { startsWith: 'http' } } });
  console.log(
    `mirrored ${ok}, failed ${failed}, ${Math.round(bytes / 1024 / 1024)} MB in ${Math.round((Date.now() - started) / 1000)}s | tracks still remote: ${remaining}`,
  );
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
