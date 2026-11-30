import type { PrismaClient } from '@prisma/client';

type TrackDb = Pick<PrismaClient, 'track'>;

/**
 * Case-insensitive track identity.
 *
 * `Track` has a unique (title, artistName) pair, but that index compares bytes:
 * the same song arriving from Deezer as "tame impala" and from Spotify as "Tame
 * Impala" got two rows, two artists' worth of plays and two entries in search.
 * Every ingest path that takes an artist name from a provider must look the track
 * up through here before creating it.
 */
export async function findTrackByIdentity(
  db: TrackDb,
  title: string,
  artistName: string,
): Promise<{ id: string; artistName: string } | null> {
  const cleanTitle = title.trim();
  const cleanArtist = artistName.trim();
  if (!cleanTitle || !cleanArtist) return null;
  return db.track.findFirst({
    where: {
      title: { equals: cleanTitle, mode: 'insensitive' },
      artistName: { equals: cleanArtist, mode: 'insensitive' },
    },
    select: { id: true, artistName: true },
  });
}
