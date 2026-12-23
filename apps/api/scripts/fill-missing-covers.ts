import 'dotenv/config';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { prisma } from '../src/db';
import { COVER_DIR } from '../src/covers';

/**
 * Replace missing/rotted artwork with a real image file.
 *
 * The first version of this wrote SVG tiles — correct for the web, invisible on a
 * phone: React Native's `<Image>` has no SVG decoder, so every one of those rows
 * rendered as an empty box. These are PNGs, generated here with nothing but zlib,
 * so any client can paint them. One tile per hue bucket instead of one per track
 * keeps the store tiny (24 files for thousands of rows).
 *
 *   npx tsx scripts/fill-missing-covers.ts [--dry-run]
 */
const dryRun = process.argv.includes('--dry-run');
const backupArg = process.argv.find((a) => a.startsWith('--backup='))?.slice('--backup='.length);

const SIZE = 384;
const HUES = 24;

/* ── a minimal PNG encoder (RGB, 8-bit) ───────────────────────────────────── */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

/** HSL→RGB, h in degrees, s/l in 0..1. */
function hsl(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r1, g1, b1] =
    hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  return [Math.round((r1 + m) * 255), Math.round((g1 + m) * 255), Math.round((b1 + m) * 255)];
}

/** A diagonal two-stop gradient with a soft off-centre highlight. */
function tilePng(hue: number): Buffer {
  const raw = Buffer.alloc(SIZE * (SIZE * 3 + 1));
  let p = 0;
  for (let y = 0; y < SIZE; y += 1) {
    raw[p] = 0; // filter: none
    p += 1;
    for (let x = 0; x < SIZE; x += 1) {
      const t = (x / SIZE) * 0.45 + (y / SIZE) * 0.55;
      const light = 0.34 - t * 0.2;
      const [r, g, b] = hsl((hue + t * 36) % 360, 0.55, Math.max(0.09, light));
      const dx = x / SIZE - 0.3;
      const dy = y / SIZE - 0.28;
      const glow = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) * 2.1) ** 2 * 0.32;
      raw[p] = Math.min(255, Math.round(r + glow * 200));
      raw[p + 1] = Math.min(255, Math.round(g + glow * 200));
      raw[p + 2] = Math.min(255, Math.round(b + glow * 200));
      p += 3;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const hueOf = (seed: string): number => {
  const digest = createHash('sha1').update(seed).digest();
  return ((digest[0]! << 8) | digest[1]!) % HUES;
};

async function main() {
  await mkdir(COVER_DIR, { recursive: true });
  const names: string[] = [];
  for (let i = 0; i < HUES; i += 1) {
    const name = `tile-${String(i).padStart(2, '0')}.png`;
    names.push(`/api/v1/covers/${name}`);
    if (dryRun) continue;
    const file = path.join(COVER_DIR, name);
    if (!existsSync(file)) await writeFile(file, tilePng(Math.round((360 / HUES) * i)));
  }
  console.log(`tiles: ${HUES}${dryRun ? ' (dry run)' : ''} -> ${names[0]} … ${names[names.length - 1]}`);

  const files = new Set(await readdir(COVER_DIR));
  const localMissing = (url: string | null, prefix: string): boolean => {
    if (!url) return true;
    // A remote cover is not proof of broken art: filling it with a colour tile
    // used to destroy working artwork on every run. Dead remote art is handled by
    // the explicit recovery/integrity tools, never by this fallback filler.
    if (url.startsWith('http')) return false;
    if (url.endsWith('.svg')) return true;
    if (!url.startsWith(prefix)) return false;
    return !files.has(path.basename(url));
  };

  // Rows whose art is gone: never had one, points at a dead host, an SVG tile
  // a phone cannot draw, or a mirrored filename whose file has disappeared.
  const rows = await prisma.track.findMany({ select: { id: true, artistName: true, title: true, coverUrl: true } });
  const needsTile = rows.filter((row) => localMissing(row.coverUrl, '/api/v1/covers/'));
  const artistsAll = await prisma.artist.findMany({ select: { id: true, name: true, avatarUrl: true } });
  const artistsNeed = artistsAll.filter((artist) => localMissing(artist.avatarUrl, '/api/v1/covers/'));
  console.log(`tracks needing a tile: ${needsTile.length} | artists needing a tile: ${artistsNeed.length}`);
  if (!dryRun && backupArg) {
    const backup = {
      createdAt: new Date().toISOString(),
      tracks: needsTile.map((r) => ({ id: r.id, coverUrl: r.coverUrl })),
      artists: artistsNeed.map((r) => ({ id: r.id, avatarUrl: r.avatarUrl })),
    };
    await writeFile(backupArg, JSON.stringify(backup));
    console.log(`backup: ${backupArg} (${needsTile.length + artistsNeed.length} rows)`);
  }

  // Group by tile so a 30k-row repair is 24 UPDATEs rather than 30k round trips.
  let written = 0;
  const buckets = new Map<string, string[]>();
  for (const row of needsTile) {
    const url = names[hueOf(`${row.artistName}|${row.title}`)]!;
    const ids = buckets.get(url) ?? [];
    ids.push(row.id);
    buckets.set(url, ids);
  }
  for (const [coverUrl, ids] of buckets) {
    if (!dryRun) {
      for (let i = 0; i < ids.length; i += 1000) {
        await prisma.track.updateMany({ where: { id: { in: ids.slice(i, i + 1000) } }, data: { coverUrl } });
      }
    }
    written += ids.length;
  }
  const artistBuckets = new Map<string, string[]>();
  for (const artist of artistsNeed) {
    const url = names[hueOf(artist.name)]!;
    artistBuckets.set(url, [...(artistBuckets.get(url) ?? []), artist.id]);
  }
  for (const [avatarUrl, ids] of artistBuckets) {
    if (!dryRun) await prisma.artist.updateMany({ where: { id: { in: ids } }, data: { avatarUrl } });
    written += ids.length;
  }
  console.log(`assigned: ${written}${dryRun ? ' (dry run)' : ''} | tracks checked: ${rows.length} | artists checked: ${artistsAll.length}`);
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}
