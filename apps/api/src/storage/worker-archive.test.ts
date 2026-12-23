import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { prisma } from '../db';
import { IMPORT_ROOT } from '../lib/media-input';
import { audioCachePath } from '../audio-cache';
import { createMockBackend } from './mock';
import { ensureMediaObject, ensureReplica } from './replicas';
import { runReplicaLoop, syncReplicaRow } from './worker';
import { archiveCachedAudioForTrack } from './archive';

/**
 * DB-backed tests for the Phase 3 worker and archive-on-play:
 *   - a verified upload becomes READY; an unverified/failed one never does
 *   - missing backends / missing source files fail explicitly with a retry window
 *   - a resolver track served from the audio cache is archived and linked, and
 *     the second call is a no-op
 */
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const dir = path.join(IMPORT_ROOT, `.worker-test-${stamp}`);
const objectIds: string[] = [];
const trackIds: string[] = [];
let cachedFile = '';
let fixture = '';

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  await fsp.mkdir(dir, { recursive: true });
  fixture = path.join(dir, 'audio.mp3');
  await fsp.writeFile(fixture, Buffer.concat([Buffer.from('ID3'), crypto.randomBytes(2048)]));
  cachedFile = audioCachePath(`worker-archive-${stamp}`, 'mp3');
});

after(async () => {
  if (!db) return;
  await prisma.mediaReplica.deleteMany({ where: { objectId: { in: objectIds } } }).catch(() => undefined);
  await prisma.track.deleteMany({ where: { id: { in: trackIds } } }).catch(() => undefined);
  await prisma.mediaObject.deleteMany({ where: { id: { in: objectIds } } }).catch(() => undefined);
  if (cachedFile) await fsp.rm(cachedFile, { force: true }).catch(() => undefined);
  if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db) return t.skip('needs DATABASE_URL');
    await fn();
  });

async function makeTrackWithObject(file: string, opts: { streamUrl?: string; sourceUrl?: string | null } = {}) {
  const trackId = `worker-track-${crypto.randomUUID()}`;
  await prisma.track.create({
    data: {
      id: trackId, slug: `worker-${crypto.randomUUID().slice(0, 8)}`, title: `Worker test ${trackId.slice(-8)}`, artistName: 'Test',
      streamUrl: opts.streamUrl ?? '/api/v1/media/worker-test',
      sourceUrl: opts.sourceUrl === undefined ? file : opts.sourceUrl,
      source: 'LOCAL_FILE', duration: 100,
    },
  });
  trackIds.push(trackId);
  return trackId;
}

async function makeObject(file: string, trackId: string) {
  const sha = crypto.createHash('sha256').update(await fsp.readFile(file)).digest('hex');
  const obj = await ensureMediaObject({ sha256: sha, sizeBytes: (await fsp.stat(file)).size, mimeType: 'audio/mpeg', ext: 'mp3' });
  objectIds.push(obj.id);
  await prisma.track.update({ where: { id: trackId }, data: { mediaObjectId: obj.id } });
  return obj;
}

withDb('worker: PUT → verify → READY, and a second call is skipped', async () => {
  const trackId = await makeTrackWithObject(fixture);
  const obj = await makeObject(fixture, trackId);
  const key = `audio/v1/wa/${'a'.repeat(64)}.mp3`;
  const replica = await ensureReplica({ objectId: obj.id, backend: 'ftp-hot', key });
  const hot = createMockBackend({ name: 'ftp-hot', publicBase: 'https://dl.kanzhe.ir' });

  const first = await syncReplicaRow(replica.id, { backends: { 'ftp-hot': hot } });
  assert.equal(first.status, 'ready', first.reason);
  assert.equal(hot.calls.put, 1);
  assert.equal(hot.calls.verify, 1, 'READY is only granted after verify');

  const again = await syncReplicaRow(replica.id, { backends: { 'ftp-hot': hot } });
  assert.equal(again.status, 'skipped');
  assert.equal(hot.calls.put, 1, 'no second upload for a READY replica');
  const row = await prisma.mediaReplica.findUniqueOrThrow({ where: { id: replica.id } });
  assert.equal(row.status, 'READY');
  assert.ok(row.verifiedAt instanceof Date);
});

withDb('worker: a failing backend leaves the replica FAILED with a retry window, never READY', async () => {
  const trackId = await makeTrackWithObject(fixture);
  const obj = await makeObject(fixture, trackId);
  const key = `audio/v1/wb/${'b'.repeat(64)}.mp3`;
  const replica = await ensureReplica({ objectId: obj.id, backend: 'ftp-hot', key });
  const broken = createMockBackend({ name: 'ftp-hot', failPutAlways: true });

  const res = await syncReplicaRow(replica.id, { backends: { 'ftp-hot': broken } });
  assert.equal(res.status, 'failed');
  const row = await prisma.mediaReplica.findUniqueOrThrow({ where: { id: replica.id } });
  assert.equal(row.status, 'FAILED');
  assert.equal(row.verifiedAt, null);
  assert.ok(row.nextAttemptAt instanceof Date && row.nextAttemptAt.getTime() > Date.now());
  assert.match(String(row.lastError), /mock put failed/);
});

withDb('worker: an unconfigured backend and a missing source file fail explicitly', async () => {
  const trackId = await makeTrackWithObject(fixture);
  const obj = await makeObject(fixture, trackId);
  const key = `audio/v1/wc/${'c'.repeat(64)}.mp3`;
  const replica = await ensureReplica({ objectId: obj.id, backend: 'ftp-hot', key });
  const noBackend = await syncReplicaRow(replica.id, { backends: {} });
  assert.equal(noBackend.status, 'failed');
  assert.match(String(noBackend.reason), /backend not configured/);

  // A file that vanishes between ingest and upload fails with a clear reason.
  const missingFile = path.join(dir, 'vanished.mp3');
  await fsp.writeFile(missingFile, 'temporary');
  const track2 = await makeTrackWithObject(missingFile);
  const obj2 = await makeObject(missingFile, track2);
  await fsp.rm(missingFile);
  const replica2 = await ensureReplica({ objectId: obj2.id, backend: 'ftp-hot', key: `audio/v1/wd/${'d'.repeat(64)}.mp3` });
  const hot = createMockBackend({ name: 'ftp-hot' });
  const res = await syncReplicaRow(replica2.id, { backends: { 'ftp-hot': hot } });
  assert.equal(res.status, 'failed');
  assert.match(String(res.reason), /no local source|missing on disk/);
});

withDb('worker loop drains PENDING rows and reports counts', async () => {
  const trackId = await makeTrackWithObject(fixture);
  const obj = await makeObject(fixture, trackId);
  const key = `audio/v1/we/${'e'.repeat(64)}.mp3`;
  const replica = await ensureReplica({ objectId: obj.id, backend: 'ftp-hot', key });
  const hot = createMockBackend({ name: 'ftp-hot' });
  const report = await runReplicaLoop({ limit: 50, backends: { 'ftp-hot': hot } });
  assert.ok(report.scanned >= 1);
  const row = await prisma.mediaReplica.findUniqueOrThrow({ where: { id: replica.id } });
  assert.equal(row.status, 'READY');
});

withDb('archive-on-play archives a resolver cache file, links the track and is idempotent', async () => {
  const trackId = `resolver-track-${stamp}`;
  await prisma.track.create({
    data: {
      id: trackId, slug: `resolver-${stamp}`, title: 'Resolver test', artistName: 'Test',
      streamUrl: '/api/v1/discover/search?q=x', source: 'RESOLVER', duration: 120,
    },
  });
  trackIds.push(trackId);
  await fsp.mkdir(path.dirname(cachedFile), { recursive: true });
  await fsp.writeFile(cachedFile, Buffer.concat([Buffer.from('ID3'), crypto.randomBytes(70 * 1024)]));

  const hot = createMockBackend({ name: 'ftp-hot', publicBase: 'https://dl.kanzhe.ir' });
  const master = createMockBackend({ name: 's3-master' });

  const noBackend = await archiveCachedAudioForTrack(trackId, `worker-archive-${stamp}`, { backends: {} });
  assert.equal(noBackend.result, 'no-backend');

  const archived = await archiveCachedAudioForTrack(trackId, `worker-archive-${stamp}`, { backends: { hot, master } });
  assert.equal(archived.result, 'archived', archived.reason);
  assert.ok(archived.objectId);
  objectIds.push(archived.objectId as string);
  const track = await prisma.track.findUniqueOrThrow({ where: { id: trackId }, select: { mediaObjectId: true } });
  assert.equal(track.mediaObjectId, archived.objectId);
  const replicas = await prisma.mediaReplica.findMany({ where: { objectId: archived.objectId! } });
  assert.equal(replicas.length, 2);
  assert.ok(replicas.every((r) => r.status === 'READY'), JSON.stringify(replicas.map((r) => r.status)));
  assert.equal(hot.calls.put, 1);
  assert.equal(master.calls.put, 1);

  const second = await archiveCachedAudioForTrack(trackId, `worker-archive-${stamp}`, { backends: { hot, master } });
  assert.equal(second.result, 'skipped');
  assert.equal(hot.calls.put, 1, 'no duplicate upload on a second call');

  const noFile = await archiveCachedAudioForTrack(`missing-${stamp}`, 'nope', { backends: { hot, master } });
  assert.equal(noFile.result, 'skipped', 'unknown track is skipped');
});
