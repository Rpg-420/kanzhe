/**
 * Seed the Jamio Music catalogue from the Jamio platform archive (same postgres
 * cluster, different database). Honesty gate: a track is only inserted after its
 * stream URL passes a live Range probe — measured files only.
 *
 *   DATABASE_URL=...jamiomusic SOURCE_DB_URL=...harmoniq_db npx tsx scripts/seed.ts [limit]
 */
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

const jm = new PrismaClient(); // jamiomusic (DATABASE_URL)
const source = new Client({ connectionString: process.env.SOURCE_DB_URL! });

const limit = Number(process.argv[2] ?? 60);

async function main() {
  await source.connect();
  const q = await source.query(
    `SELECT title, "artistName", "albumTitle", "coverUrl", "streamUrl", duration,
            "qualityBitrate", source::text AS source, "sourceId"
     FROM "Track"
     WHERE "streamUrl" LIKE '%dl.%' AND title <> '' AND "artistName" <> 'Unknown Artist'
     ORDER BY "createdAt" DESC LIMIT 400`,
  );
  const candidates = q.rows as Array<{
    title: string; artistName: string; albumTitle: string | null; coverUrl: string | null;
    streamUrl: string; duration: number; qualityBitrate: number; source: string; sourceId: string | null;
  }>;
  console.log(`candidates from jamio archive: ${candidates.length}`);

  let saved = 0;
  let probed = 0;
  for (const t of candidates) {
    if (saved >= limit) break;
    probed += 1;
    let ok = false;
    try {
      const res = await fetch(t.streamUrl, {
        headers: { Range: 'bytes=0-255', 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(12000),
      });
      ok = res.status === 206 || res.status === 200;
    } catch { ok = false; }
    if (!ok) continue;

    let artist = await jm.artist.findFirst({ where: { name: t.artistName } });
    if (!artist) {
      try {
        artist = await jm.artist.create({
          data: {
            name: t.artistName,
            slug: t.artistName.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'x',
            avatarUrl: t.coverUrl ?? undefined,
          },
        });
      } catch {
        artist = await jm.artist.findFirst({ where: { name: t.artistName } });
      }
    }
    if (!artist) continue;

    const slug = `seed-${t.artistName.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')}-${t.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')}`.slice(0, 180);
    try {
      await jm.track.upsert({
        where: { slug },
        update: { streamUrl: t.streamUrl, coverUrl: t.coverUrl, hasMeasuredStream: true },
        create: {
          slug,
          title: t.title,
          artistName: t.artistName,
          artistId: artist.id,
          albumTitle: t.albumTitle,
          coverUrl: t.coverUrl,
          streamUrl: t.streamUrl,
          duration: t.duration,
          qualityBitrate: t.qualityBitrate,
          source: String(t.source),
          sourceId: t.sourceId ?? `seed-${slug}`,
          hasMeasuredStream: true,
        },
      });
      saved += 1;
      if (saved % 10 === 0) console.log(`…saved ${saved}`);
    } catch (err: any) {
      console.warn('skip', t.title, err?.message?.slice(0, 80));
    }
  }
  console.log(`=== SEED DONE: saved ${saved} of ${probed} probed (candidates ${candidates.length})`);
}

main().finally(async () => { await jm.$disconnect(); await source.end().catch(() => {}); });
