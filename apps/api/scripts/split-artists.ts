import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { slugify } from '../src/lib';
import { splitCreditLine } from '../src/credits';

/**
 * Backfill `TrackArtist` from the credit line on every track.
 *
 * Rows created before the split treated "A, B & C" as one artist, so those pages
 * were nobody's. This links each person on the credit to the track, points the
 * track at the primary artist, and removes the credit-line "artist" rows that are
 * left holding nothing.
 *
 *   npx tsx scripts/split-artists.ts [--apply]
 */
const apply = process.argv.includes('--apply');
const db = new PrismaClient();

const artistCache = new Map<string, string>();

async function artistIdFor(name: string): Promise<string | null> {
  const key = name.toLowerCase();
  const cached = artistCache.get(key);
  if (cached) return cached;

  const found = await db.artist.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } });
  if (found) {
    artistCache.set(key, found.id);
    return found.id;
  }
  if (!apply) {
    const planned = `planned:${key}`;
    artistCache.set(key, planned);
    return planned;
  }
  const base = slugify(name, 'artist');
  let slug = base;
  for (let i = 2; i < 60; i += 1) {
    const taken = await db.artist.findFirst({ where: { slug }, select: { id: true } });
    if (!taken) break;
    slug = `${base}-${i}`;
  }
  try {
    const created = await db.artist.create({ data: { name, slug }, select: { id: true } });
    artistCache.set(key, created.id);
    return created.id;
  } catch {
    // A name that differs only in case or whitespace still collides with the
    // unique index; take the row that is already there instead of dying.
    const existing = await db.artist.findFirst({
      where: { OR: [{ name: { equals: name, mode: 'insensitive' } }, { slug }] },
      select: { id: true, name: true },
    });
    // One unparseable credit must not abort a 13k-track backfill; it is skipped
    // and reported instead.
    if (!existing) return null;
    artistCache.set(key, existing.id);
    artistCache.set(existing.name.toLowerCase(), existing.id);
    return existing.id;
  }
}

async function main(): Promise<void> {
  let cursor: string | undefined;
  let scanned = 0;
  let linked = 0;
  let repointed = 0;
  let created = 0;
  let skippedCredits = 0;

  for (;;) {
    const page = await db.track.findMany({
      select: { id: true, artistName: true, artistId: true },
      orderBy: { id: 'asc' },
      take: 500,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    if (page.length === 0) break;
    cursor = page[page.length - 1]!.id;

    for (const track of page) {
      scanned += 1;
      const credits = splitCreditLine(track.artistName ?? '');
      if (credits.length === 0) continue;

      const ids: Array<{ id: string; role: string; position: number }> = [];
      const before = artistCache.size;
      for (const credit of credits) {
        const id = await artistIdFor(credit.name);
        if (id) ids.push({ id, role: credit.role, position: credit.position });
        else skippedCredits += 1;
      }
      if (ids.length === 0) continue;
      created += artistCache.size - before;

      const primary = ids[0]!;
      if (track.artistId !== primary.id) {
        repointed += 1;
        if (apply) await db.track.update({ where: { id: track.id }, data: { artistId: primary.id } });
      }

      if (apply) {
        for (const link of ids) {
          await db.trackArtist
            .upsert({
              where: { trackId_artistId: { trackId: track.id, artistId: link.id } },
              create: { trackId: track.id, artistId: link.id, role: link.role, position: link.position },
              update: { role: link.role, position: link.position },
            })
            .catch(() => undefined);
        }
      }
      linked += ids.length;

      if (scanned % 1000 === 0) {
        console.log(`  … ${scanned} scanned | ${linked} credits | ${repointed} repointed | ${created} new artists`);
      }
    }
  }

  console.log(
    `${apply ? '' : '[dry run] '}scanned ${scanned} | credits ${linked} | primary repointed ${repointed} | artists created ${created} | credits skipped ${skippedCredits}`,
  );

  // A row whose name is itself a credit list now owns nothing: it was the bug.
  const stale = await db.artist.findMany({
    where: { credits: { none: {} }, tracks: { none: {} }, follows: { none: {} } },
    select: { id: true, name: true },
  });
  const fake = stale.filter((row) => splitCreditLine(row.name).length > 1);
  console.log(`credit-list artist rows with nothing attached: ${fake.length}`);
  if (apply && fake.length > 0) {
    const del = await db.artist.deleteMany({ where: { id: { in: fake.map((row) => row.id) } } });
    console.log(`deleted ${del.count} credit-list artist rows`);
  }
}

try {
  await main();
} finally {
  await db.$disconnect();
}
