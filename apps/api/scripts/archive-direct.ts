/**
 * Bulk archive of directly reachable tracks (RadioJavan mirrors + Iranian mp3 hosts)
 * into the Hot storage backend (500GB FTP host). Downloads each direct streamUrl,
 * ingests the bytes content-addressed and links the resulting MediaObject onto the
 * track. Idempotent: tracks with mediaObjectId are skipped on later runs.
 *
 * Usage (inside the API container):
 *   npx tsx scripts/archive-direct.ts [--limit N] [--concurrency 2] [--source radiojavan]
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/db';
import { ingestAudioFile, defaultIngestBackends } from '../src/storage/ingest';
import { syncReplicaRow } from '../src/storage/worker';

const DIRECT_SOURCES = [
  'radiojavan', 'tehranmusic', 'mifamusic', 'irmusic', 'sahandmusic', 'nex1music',
  'MIFAMUSIC', 'TEHRANMUSIC', 'IRMUSIC', 'SAHANDMUSIC', 'NEX1MUSIC',
];

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function downloadToFile(url: string, dest: string): Promise<{ ok: boolean; contentType: string; bytes: number; status: number }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; KanzheArchive/1.0)' },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !res.body) return { ok: false, contentType: ct, bytes: 0, status: res.status };
    if (ct && !ct.startsWith('audio/') && !ct.includes('octet-stream')) {
      await res.body.cancel().catch(() => undefined);
      return { ok: false, contentType: ct, bytes: 0, status: res.status };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 32 * 1024) return { ok: false, contentType: ct, bytes: buf.length, status: res.status };
    await fsp.writeFile(dest, buf);
    return { ok: true, contentType: ct, bytes: buf.length, status: res.status };
  } catch {
    return { ok: false, contentType: '', bytes: 0, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const limit = Number(arg('limit', '0')) || 0;
  const concurrency = Math.max(1, Math.min(4, Number(arg('concurrency', '2')) || 2));
  const onlySource = arg('source');
  // Safety budget for the metered Iranian server: stop scheduling new tracks
  // after this many downloaded bytes (0 = unlimited; pass e.g. 16000000000).
  const maxBytes = Number(arg('max-bytes', '0')) || 0;
  const backends = defaultIngestBackends();
  const hot = backends.hot;
  if (!hot) {
    console.error('hot backend is not configured');
    process.exit(1);
  }
  const where = {
    mediaObjectId: null,
    streamUrl: { startsWith: 'http' },
    source: onlySource ? onlySource : { in: DIRECT_SOURCES },
  } as const;
  const tracks = await prisma.track.findMany({
    where,
    select: { id: true, title: true, artistName: true, streamUrl: true, source: true },
    orderBy: { createdAt: 'asc' },
    take: limit > 0 ? limit : 100000,
  });
  console.log(JSON.stringify({ event: 'start', candidates: tracks.length, concurrency, hot: hot.name, maxBytes }));
  let index = 0;
  let archived = 0;
  let failed = 0;
  let uploaded = 0;
  let downloadedBytes = 0;

  const worker = async () => {
    for (;;) {
      const i = index++;
      if (i >= tracks.length) return;
      if (maxBytes > 0 && downloadedBytes >= maxBytes) return;
      const t = tracks[i];
      const tmp = path.join(os.tmpdir(), `kanzhe-archive-${randomUUID()}.bin`);
      try {
        const dl = await downloadToFile(t.streamUrl, tmp);
        downloadedBytes += dl.bytes;
        if (!dl.ok) {
          failed += 1;
          console.log(JSON.stringify({ event: 'download-failed', id: t.id, status: dl.status, ct: dl.contentType, bytes: dl.bytes }));
          continue;
        }
        const ingested = await ingestAudioFile({
          filePath: tmp,
          trackId: t.id,
          bitrate: 256,
          durationMs: null,
          backends: { hot, master: null },
        });
        const map: Record<string, typeof hot> = { [hot.name]: hot };
        for (const replica of ingested.replicas) {
          if (replica.status === 'READY') continue;
          await syncReplicaRow(replica.id, { backends: map, sourcePath: tmp });
          uploaded += 1;
        }
        archived += 1;
        if (archived % 10 === 0 || archived <= 3) {
          console.log(JSON.stringify({ event: 'progress', archived, failed, uploaded, total: tracks.length, last: t.id }));
        }
      } catch (err) {
        failed += 1;
        console.log(JSON.stringify({ event: 'failed', id: t.id, error: (err as Error)?.message?.slice(0, 160) }));
      } finally {
        await fsp.unlink(tmp).catch(() => undefined);
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  console.log(JSON.stringify({ event: 'done', archived, failed, uploaded, downloadedBytes, maxBytes, total: tracks.length }));
}

main().then(() => prisma.$disconnect()).catch((err) => {
  console.error(err);
  prisma.$disconnect().then(() => process.exit(1));
});
