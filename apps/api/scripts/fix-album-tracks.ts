import 'dotenv/config';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { parseRadioJavanPost } from '@jamiomusic/sourcer';

/**
 * Repair tracks that were created straight off an album page.
 *
 * The album importer knows an album's membership but not a song's title or length:
 * those live on the song page, so it stored the slug (`sandy safare se rooze`,
 * lowercase, artist baked in) and `duration: 0`. This pass fetches each song page
 * for the real title/artist/cover and measures the file with ffprobe.
 *
 *   npx tsx scripts/fix-album-tracks.ts [limit] [concurrency=4]
 */
const args = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const limit = Math.max(1, Number(args[0] ?? 400));
const concurrency = Math.max(1, Math.min(6, Number(args[1] ?? 4)));

const COOKIE = process.env.JAMIO_IMPORT_COOKIE ?? '';
const UA =
  process.env.JAMIO_IMPORT_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = FFMPEG.replace(/ffmpeg(\.exe)?$/i, (m) => (m.toLowerCase().endsWith('.exe') ? 'ffprobe.exe' : 'ffprobe'));

const exec = promisify(execFile);
const db = new PrismaClient();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Duration in whole seconds, or null when ffprobe cannot read the file. */
async function durationOf(url: string): Promise<number | null> {
  try {
    const { stdout } = await exec(
      FFPROBE,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', '-headers', `Referer: https://play.radiojavan.com/\r\n`, url],
      { timeout: 30_000 },
    );
    const seconds = Math.round(Number(stdout.trim()));
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  // Slug-shaped titles are lowercase single words with hyphens turned into spaces;
  // a real title keeps some capital or a character the slug cannot carry.
  // Two classes of damage: a row with no length (never probed) and a row whose
  // title is still the slug it was created from — lowercase only, artist baked in.
  // The second class only exists because album pages name the album, not the song.
  // Filter in the database, not in JS: scanning the first N rows in memory meant a
  // later slice of the catalogue was never looked at, and the same rows kept being
  // re-scanned every run.
  type Row = { id: string; title: string; artistName: string; coverUrl: string | null; sourceUrl: string | null; streamUrl: string | null; duration: number };
  const rows = await db.$queryRaw<Row[]>`
    SELECT id, title, "artistName", "coverUrl", "sourceUrl", "streamUrl", duration
    FROM "Track"
    WHERE source = 'radiojavan'
      AND "sourceUrl" IS NOT NULL
      AND (duration = 0 OR title ~ '^[a-z0-9 ''&().:-]+$')
    ORDER BY duration ASC, "createdAt" DESC
    LIMIT ${limit}
  `;
  console.log(`tracks to repair: ${rows.length} | concurrency ${concurrency}`);

  let retitled = 0;
  let timed = 0;
  let cursor = 0;

  const worker = async () => {
    while (cursor < rows.length) {
      const row = rows[cursor];
      cursor += 1;
      if (!row?.sourceUrl) continue;
      const patch: Record<string, unknown> = {};

      try {
        const res = await fetch(row.sourceUrl, {
          headers: { Cookie: COOKIE, 'User-Agent': UA, Accept: 'text/html' },
          signal: AbortSignal.timeout(20_000),
        });
        if (res.ok) {
          const post = parseRadioJavanPost(await res.text(), row.sourceUrl);
          if (post?.title && post.title !== row.title) {
            patch.title = post.title;
            retitled += 1;
          }
          if (post?.artist && post.artist !== row.artistName) patch.artistName = post.artist;
          if (post?.cover && !row.coverUrl) patch.coverUrl = post.cover;
        }
      } catch {
        /* keep the slug rather than lose the row */
      }

      if (row.streamUrl && row.duration === 0) {
        const seconds = await durationOf(row.streamUrl);
        if (seconds) {
          patch.duration = seconds;
          timed += 1;
        }
      }

      if (Object.keys(patch).length > 0) {
        await db.track.update({ where: { id: row.id }, data: patch }).catch(() => {});
      }
      if ((retitled + timed) % 50 === 0) {
        console.log(`  … ${retitled} retitled / ${timed} timed of ${cursor}`);
      }
      await sleep(200);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  const left = await db.track.count({ where: { source: 'radiojavan', duration: 0 } });
  console.log(`retitled ${retitled}, timed ${timed} | radiojavan tracks still at duration 0: ${left}`);
}

try {
  await main();
} finally {
  await db.$disconnect();
}
