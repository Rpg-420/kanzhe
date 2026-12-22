/**
 * RadioJavan metadata/lyrics enrichment via the app API2 (rj-deskcloud.com/api2).
 *
 * Batched + resumable: walks radiojavan tracks in ascending id order after
 * `--after-id`, records `lastId` and bytes downloaded, and stops scheduling new
 * tracks once `--max-bytes` is reached. Every response is measured (JSON text
 * bytes, a conservative upper bound on transfer since API2 is gzip-compressed).
 *
 * Usage (inside the API container):
 *   npx tsx scripts/enrich-radiojavan.ts --limit 3000 --concurrency 6 --search-fallback --max-bytes 500000000
 */
import { prisma } from '../src/db';
import {
  extractRjTrackId,
  fetchRjApi2Sized,
  isRadioJavanMediaUrl,
  rjEnrichmentFromSong,
  type RjApi2Track,
} from '../src/lib/radiojavan';

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const limit = Number(arg('limit', '3000')) || 0;
  const concurrency = Math.max(1, Math.min(10, Number(arg('concurrency', '4')) || 4));
  const maxBytes = Number(arg('max-bytes', '0')) || 0;
  const afterId = arg('after-id', '') ?? '';
  const dryRun = hasFlag('dry-run');
  const searchFallback = hasFlag('search-fallback');
  const tracks = await prisma.track.findMany({
    where: { source: 'radiojavan', ...(afterId ? { id: { gt: afterId } } : {}) },
    select: {
      id: true, title: true, artistName: true, streamUrl: true,
      syncedLyrics: true, albumTitle: true, releaseYear: true,
      duration: true, coverUrl: true, qualityBitrate: true, sourceUrl: true,
    },
    orderBy: { id: 'asc' },
    take: limit > 0 ? limit : 100000,
  });
  console.log(JSON.stringify({ event: 'start', candidates: tracks.length, concurrency, maxBytes, afterId: afterId || null, searchFallback, dryRun }));

  let cursor = 0;
  let processed = 0;
  let enriched = 0;
  let lyrics = 0;
  let skipped = 0;
  let failed = 0;
  let requests = 0;
  let bytes = 0;
  let maxIndex = -1;
  let budgetHit = false;

  async function api2<T>(endpoint: string, params: Record<string, string | number>, timeoutMs: number): Promise<T> {
    const r = await fetchRjApi2Sized<T>(endpoint, params, timeoutMs);
    bytes += r.bytes;
    requests += 1;
    return r.data;
  }

  async function resolveId(track: { streamUrl: string; title: string; artistName: string }): Promise<number | null> {
    const direct = extractRjTrackId(track.streamUrl);
    if (direct) return direct;
    if (!searchFallback) return null;
    const q = `${track.artistName} ${track.title}`.trim();
    const data = await api2<{ mp3s?: RjApi2Track[] }>('search', { query: q }, 8000).catch(() => null);
    const first = (data?.mp3s ?? []).find((x) => isRadioJavanMediaUrl(x.link) && typeof x.id !== 'undefined');
    const id = first ? Number(first.id) : NaN;
    return Number.isFinite(id) && id > 0 ? id : null;
  }

  const worker = async () => {
    for (;;) {
      if (maxBytes > 0 && bytes >= maxBytes) { budgetHit = true; return; }
      const i = cursor++;
      if (i >= tracks.length) return;
      if (i > maxIndex) maxIndex = i;
      const t = tracks[i];
      try {
        const id = await resolveId(t);
        if (!id) { skipped += 1; continue; }
        await sleep(30);
        const song = await api2<RjApi2Track>('mp3', { id }, 9000);
        const f = rjEnrichmentFromSong(song);
        const data: Record<string, unknown> = {};
        if (f.duration && (!t.duration || Math.abs(t.duration - f.duration) > 3)) data.duration = f.duration;
        if (f.albumTitle && !t.albumTitle) data.albumTitle = f.albumTitle;
        if (f.releaseYear && !t.releaseYear) data.releaseYear = f.releaseYear;
        if (f.syncedLyrics && !t.syncedLyrics) data.syncedLyrics = f.syncedLyrics;
        if (f.coverUrl && !t.coverUrl) data.coverUrl = f.coverUrl;
        if (f.qualityBitrate && t.qualityBitrate !== f.qualityBitrate) data.qualityBitrate = f.qualityBitrate;
        if (f.sourceUrl && !t.sourceUrl) data.sourceUrl = f.sourceUrl;
        processed += 1;
        if (Object.keys(data).length > 0) {
          if (!dryRun) await prisma.track.update({ where: { id: t.id }, data });
          enriched += 1;
          if (data.syncedLyrics) lyrics += 1;
        }
        if (processed % 100 === 0) {
          console.log(JSON.stringify({ event: 'progress', processed, enriched, lyrics, skipped, failed, requests, bytes, lastId: t.id }));
        }
      } catch (err) {
        failed += 1;
        processed += 1;
        if (failed <= 5) console.log(JSON.stringify({ event: 'failed', id: t.id, error: (err as Error)?.message?.slice(0, 140) }));
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const lastId = maxIndex >= 0 ? tracks[maxIndex].id : (afterId || null);
  console.log(JSON.stringify({
    event: 'done', processed, enriched, lyrics, skipped, failed, requests, bytes, budgetHit,
    lastId, candidates: tracks.length,
  }));
}

main().then(() => prisma.$disconnect()).catch((err) => {
  console.error(err);
  prisma.$disconnect().then(() => process.exit(1));
});
