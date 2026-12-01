import 'dotenv/config';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { prisma } from '../src/db';
import { COVER_DIR } from '../src/covers';

/**
 * A card should never be an empty rectangle.
 *
 * Some covers live on hosts that no longer answer (Audius content nodes), and a
 * few rows never had artwork at all. Nothing can be downloaded for those, so each
 * one gets a deterministic generated tile — a hue derived from the artist, the
 * artist's initials — stored in the same content-addressed cover store the API
 * already serves with an immutable cache. It is honest placeholder art, not a
 * pretend album cover.
 *
 *   npx tsx scripts/fill-missing-covers.ts [--dry-run]
 */
const dryRun = process.argv.includes('--dry-run');

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const initialsOf = (artist: string, title: string): string => {
  const words = `${artist} ${title}`
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '♪';
  const first = words[0]?.[0] ?? '';
  const second = words[1]?.[0] ?? '';
  return (first + second).toUpperCase() || '♪';
};

const hueOf = (seed: string): number => {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.codePointAt(0)!) % 360;
  return h;
};

function tileSvg(artist: string, title: string): string {
  const hue = hueOf(artist || title);
  const hue2 = (hue + 42) % 360;
  const label = escapeXml(initialsOf(artist, title));
  // 500×500 matches the artwork size the catalogue stores, so the UI never has to
  // scale a generated tile differently from a real cover.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="500" viewBox="0 0 500 500" role="img" aria-label="${escapeXml(artist)}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue} 62% 38%)"/>
      <stop offset="1" stop-color="hsl(${hue2} 58% 18%)"/>
    </linearGradient>
  </defs>
  <rect width="500" height="500" fill="url(#g)"/>
  <circle cx="250" cy="205" r="96" fill="hsl(${hue} 70% 12%)" opacity="0.35"/>
  <text x="250" y="240" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="128" font-weight="700" fill="#ffffff" fill-opacity="0.92">${escapeXml(label)}</text>
  <text x="250" y="414" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="26" fill="#ffffff" fill-opacity="0.7">جامیو موزیک</text>
</svg>`;
}

async function main() {
  await mkdir(COVER_DIR, { recursive: true });
  // `null` covers never had art; the remote ones point at hosts that no longer
  // answer (three mirror passes could not fetch them).
  const rows = await prisma.track.findMany({
    where: { OR: [{ coverUrl: null }, { coverUrl: { startsWith: 'http' } }] },
    select: { id: true, artistName: true, title: true },
  });
  console.log(`tracks needing a tile: ${rows.length}${dryRun ? ' (dry run)' : ''}`);

  let written = 0;
  for (const row of rows) {
    const svg = tileSvg(row.artistName || '', row.title);
    if (dryRun) {
      written += 1;
      continue;
    }
    const name = `${createHash('sha1').update(svg).digest('hex').slice(0, 32)}.svg`;
    const file = path.join(COVER_DIR, name);
    if (!existsSync(file)) await writeFile(file, svg, 'utf8');
    await prisma.track.update({ where: { id: row.id }, data: { coverUrl: `/api/v1/covers/${name}` } });
    written += 1;
  }

  // The same treatment for artist avatars that are still remote or empty.
  const artists = await prisma.artist.findMany({
    where: { OR: [{ avatarUrl: null }, { avatarUrl: { startsWith: 'http' } }], tracks: { some: {} } },
    select: { id: true, name: true },
  });
  console.log(`artists needing a tile: ${artists.length}`);
  for (const artist of artists) {
    const svg = tileSvg(artist.name, '');
    if (dryRun) continue;
    const name = `${createHash('sha1').update(svg).digest('hex').slice(0, 32)}.svg`;
    const file = path.join(COVER_DIR, name);
    if (!existsSync(file)) await writeFile(file, svg, 'utf8');
    await prisma.artist.update({ where: { id: artist.id }, data: { avatarUrl: `/api/v1/covers/${name}` } });
    written += 1;
  }

  const left = await prisma.track.count({ where: { OR: [{ coverUrl: null }, { coverUrl: { startsWith: 'http' } }] } });
  console.log(`tiles written: ${written} | tracks still without a served cover: ${left}`);
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
