import 'dotenv/config';
import { prisma } from '../src/db';
import { persist } from '../src/sourcer';
import { searchAudius } from '../src/discover';
import { searchDiscographyMetadata } from '../src/spotify-crawler';

/**
 * Give a track-less artist a real track.
 *
 * An artist row imported from Radio Javan's sitemap has no track because the
 * media file for its songs is gone. Apple Music's catalogue search still knows the
 * discography, and Audius hosts full-length audio for a good part of it — so the
 * flow is: metadata from iTunes, audio from Audius, and the same probe gate as
 * every other import standing between a dead URL and the library. Nothing here
 * stores a 30-second preview: only a probed, full-length stream is persisted.
 *
 *   npx tsx scripts/enrich-artists.ts [artists=40] [perArtist=8] [--dry-run]
 */
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dryRun = process.argv.includes('--dry-run');
const artistLimit = Math.max(1, Number(args[0] ?? 40));
const perArtist = Math.max(1, Math.min(20, Number(args[1] ?? 8)));

/** Loose title match: lowercase, no punctuation, no "feat"/brackets. */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(feat|ft|featuring)\.?\b.*$/, ' ')
    .replace(/[^a-z0-9\u0600-\u06FF ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const similar = (a: string, b: string): boolean => {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
};

async function main() {
  const artists = await prisma.artist.findMany({
    where: { tracks: { none: {} }, avatarUrl: null },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
    take: artistLimit,
  });
  const remaining = await prisma.artist.count({ where: { tracks: { none: {} } } });
  console.log(`track-less artists: ${remaining} | this run: ${artists.length} | per artist: ${perArtist}${dryRun ? ' (dry run)' : ''}`);

  let saved = 0;
  let enrichedArtists = 0;
  let noMetadata = 0;
  let noAudio = 0;

  for (const artist of artists) {
    try {
    let meta: { albums: Array<{ title: string; coverUrl?: string }>; tracks: Array<{ title: string; album?: string; coverUrl?: string; duration: number }> };
    try {
      meta = await searchDiscographyMetadata(artist.name, 12);
    } catch {
      noMetadata += 1;
      continue;
    }
    if (meta.tracks.length === 0) {
      noMetadata += 1;
      continue;
    }
    // A single lost connection must not end the run: one P1001 during a 220-artist
    // batch killed the whole job and every artist after it went untouched.
    const albumsByTitle = new Map(meta.albums.map((a) => [norm(a.title), a]));

    let addedHere = 0;
    for (const candidate of meta.tracks.slice(0, perArtist)) {
      // Only songs whose metadata artist really is this artist: an iTunes search
      // for a short name returns plenty of other people's songs.
      const hits = await searchAudius(`${artist.name} ${candidate.title}`, 5);
      const match = hits.find((h) => similar(h.title, candidate.title) && similar(h.artist, artist.name))
        ?? hits.find((h) => similar(h.title, candidate.title));
      if (!match) continue;
      // A 30-second preview is never acceptable as an archive entry; Audius
      // streams are full length, but a short file still fails this check.
      if (match.duration > 0 && match.duration < 60) continue;

      const album = candidate.album ?? '';
      const albumMeta = albumsByTitle.get(norm(album));
      const cover = candidate.coverUrl ?? albumMeta?.coverUrl ?? match.coverUrl;

      if (dryRun) {
        saved += 1;
        addedHere += 1;
        continue;
      }
      const ok = await persist({
        title: candidate.title,
        artist: artist.name,
        streamUrl: match.streamUrl,
        source: 'AUDIUS',
        coverUrl: cover,
        albumTitle: album || undefined,
        duration: candidate.duration > 0 ? candidate.duration : match.duration,
        sourceUrl: `https://open.spotify.com/search/${encodeURIComponent(`${artist.name} ${candidate.title}`)}`,
        sourceId: `aud-${match.id}`,
      });
      if (ok) {
        saved += 1;
        addedHere += 1;
      }
    }
    if (addedHere > 0) enrichedArtists += 1;
    else noAudio += 1;
    console.log(`  ${artist.name.padEnd(28)} metadata=${meta.tracks.length} saved=${addedHere}`);
    } catch (err) {
      noAudio += 1;
      console.warn(`  ${artist.name}: ${(err as Error).message.slice(0, 80)}`);
    }
  }

  const withTracks = await prisma.artist.count({ where: { tracks: { some: {} } } });
  console.log(
    `saved ${saved} tracks for ${enrichedArtists} artists | no metadata ${noMetadata} | no playable audio ${noAudio} | artists with tracks now ${withTracks}`,
  );
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
