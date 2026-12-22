/**
 * Ingest an already-downloaded local audio file into the Hot archive and link it
 * onto an existing Track (used for HLS-only replacements whose direct MP3 path
 * is dead). Uploads to Hot and verifies via the normal storage worker.
 *
 * Usage:
 *   npx tsx scripts/ingest-local-file.ts --track-id <uuid> --file /tmp/x.m4a --bitrate 320 [--duration-seconds 281.6]
 */
import { prisma } from '../src/db';
import { ingestAudioFile, defaultIngestBackends } from '../src/storage/ingest';
import { syncReplicaRow } from '../src/storage/worker';

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const trackId = arg('track-id');
  const filePath = arg('file');
  const bitrate = Number(arg('bitrate', '0')) || undefined;
  const durationSeconds = Number(arg('duration-seconds', '0')) || 0;
  if (!trackId || !filePath) {
    console.error('usage: ingest-local-file.ts --track-id UUID --file PATH [--bitrate N] [--duration-seconds S]');
    process.exit(1);
  }
  const track = await prisma.track.findUnique({ where: { id: trackId }, select: { id: true, title: true, mediaObjectId: true } });
  if (!track) { console.error('track not found'); process.exit(1); }
  if (track.mediaObjectId) { console.log(JSON.stringify({ event: 'skip', reason: 'already archived', trackId })); return; }
  const backends = defaultIngestBackends();
  const hot = backends.hot;
  if (!hot) { console.error('hot backend not configured'); process.exit(1); }
  const durationMs = durationSeconds > 0 ? Math.round(durationSeconds * 1000) : null;
  const ingested = await ingestAudioFile({ filePath, trackId, bitrate: bitrate ?? null, durationMs, backends: { hot, master: null } });
  const map: Record<string, typeof hot> = { [hot.name]: hot };
  for (const replica of ingested.replicas) {
    if (replica.status === 'READY') continue;
    await syncReplicaRow(replica.id, { backends: map, sourcePath: filePath });
  }
  if (durationSeconds > 0) {
    await prisma.track.update({ where: { id: trackId }, data: { duration: Math.round(durationSeconds), ...(bitrate ? { qualityBitrate: bitrate } : {}) } }).catch(() => undefined);
  }
  console.log(JSON.stringify({ event: 'done', trackId, mediaObjectId: ingested.objectId, title: track.title, durationSeconds: durationSeconds || null, bitrate: bitrate ?? null }));
}

main().then(() => prisma.$disconnect()).catch((err) => {
  console.error(err);
  prisma.$disconnect().then(() => process.exit(1));
});
