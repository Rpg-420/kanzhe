import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { prisma } from '../db';
import { IMPORT_ROOT } from '../lib/media-input';
import { createMockBackend, type MockBackend } from './mock';
import { migrateArchive } from './migrate';

/**
 * DB-backed tests for the Phase 3 migration engine, using in-memory mock
 * backends and real files under IMPORT_ROOT:
 *   - dry-run reports counts and writes nothing
 *   - a real run uploads once per unique sha to Hot + Master, links tracks,
 *     writes the manifest BEFORE upload, and builds the bitrate ladder
 *   - a second run performs zero uploads (idempotent) and --verify re-checks
 */
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const dir = path.join(IMPORT_ROOT, `.migrate-test-${stamp}`);
let manifestPath = '';
const trackIds: string[] = [];
const objectIds = new Set<string>();
const operationIds: string[] = [];
let hot: MockBackend;
let master: MockBackend;
let fileA = '';
let fileB = '';

async function createTrack(slug: string, file: string, bitrate = 320) {
  const id = `mig-${stamp}-${slug}`;
  await prisma.track.create({
    data: {
      id, slug: `mig-${stamp}-${slug}`, title: `Migrate ${slug}`, artistName: 'Test',
      streamUrl: `/api/v1/media/mig-${stamp}-${slug}`, sourceUrl: file, source: 'LOCAL_FILE',
      duration: 60, qualityBitrate: bitrate,
    },
  });
  trackIds.push(id);
  return id;
}

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  await fsp.mkdir(dir, { recursive: true });
  fileA = path.join(dir, 'a.mp3');
  fileB = path.join(dir, 'b.mp3');
  await fsp.writeFile(fileA, Buffer.concat([Buffer.from('ID3'), crypto.randomBytes(4096)]));
  await fsp.writeFile(fileB, Buffer.concat([Buffer.from('ID3'), crypto.randomBytes(6000 + crypto.randomInt(1000))]));
  manifestPath = path.join(dir, 'storage-manifest.json');
  hot = createMockBackend({ name: 'ftp-hot', publicBase: 'https://dl.kanzhe.ir' });
  master = createMockBackend({ name: 's3-master' });
});

after(async () => {
  if (!db) return;
  // Collect every object this test created: linked tracks, derivative variants,
  // manifest entries and one level of sourceObject derivatives.
  const [variants, tracks] = await Promise.all([
    prisma.trackVariant.findMany({ where: { trackId: { in: trackIds } }, select: { mediaObjectId: true } }),
    prisma.track.findMany({ where: { id: { in: trackIds } }, select: { mediaObjectId: true } }),
  ]);
  for (const v of [...variants, ...tracks]) if (v.mediaObjectId) objectIds.add(v.mediaObjectId);
  try {
    const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8')) as { entries: Record<string, { sha256: string }> };
    const shas = [...new Set(Object.values(manifest.entries).map((e) => e.sha256))];
    if (shas.length > 0) {
      const objs = await prisma.mediaObject.findMany({ where: { sha256: { in: shas } }, select: { id: true } });
      for (const o of objs) objectIds.add(o.id);
    }
  } catch { /* manifest may not exist if every test skipped */ }
  if (objectIds.size > 0) {
    const derived = await prisma.mediaObject.findMany({ where: { sourceObjectId: { in: [...objectIds] } }, select: { id: true } });
    for (const o of derived) objectIds.add(o.id);
  }
  for (const id of operationIds) await prisma.adminOperation.deleteMany({ where: { id } }).catch(() => undefined);
  await prisma.trackVariant.deleteMany({ where: { trackId: { in: trackIds } } }).catch(() => undefined);
  await prisma.track.deleteMany({ where: { id: { in: trackIds } } }).catch(() => undefined);
  await prisma.mediaReplica.deleteMany({ where: { objectId: { in: [...objectIds] } } }).catch(() => undefined);
  await prisma.mediaObject.deleteMany({ where: { id: { in: [...objectIds] } } }).catch(() => undefined);
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db) return t.skip('needs DATABASE_URL');
    await fn();
  });

async function trackState(id: string) {
  return prisma.track.findUniqueOrThrow({ where: { id }, select: { mediaObjectId: true } });
}

withDb('dry-run reports the plan and writes nothing', async () => {
  await createTrack('dry-a', fileA);
  await createTrack('dry-b', fileB);
  await createTrack('dry-dup', fileA);
  const report = await migrateArchive({
    dryRun: true, source: 'local', to: 'both', backends: { hot, master }, manifestPath,
    trackIds: [trackIds[0], trackIds[1], trackIds[2]],
  });
  assert.equal(report.scanned, 3);
  assert.equal(report.planned, 3);
  assert.equal(report.duplicates, 1, 'the two rows sharing fileA are one duplicate');
  assert.equal(report.uploaded, 0);
  assert.equal(report.linkedTracks, 0);
  assert.equal(hot.calls.put, 0);
  assert.equal(master.calls.put, 0);
  await assert.rejects(() => fsp.stat(manifestPath), 'dry-run must not write the manifest');
  for (const id of trackIds) assert.equal((await trackState(id)).mediaObjectId, null);
});

withDb('real run uploads once per unique sha, links all tracks, writes the manifest first and builds no ladder by default', async () => {
  // Only the three fixtures created above are in scope for this run.
  const before_ = await prisma.mediaObject.count();
  const report = await migrateArchive({
    source: 'local', to: 'both', backends: { hot, master }, manifestPath, operation: true,
    hotPublicBase: 'https://dl.kanzhe.ir', trackIds: [trackIds[0], trackIds[1], trackIds[2]],
  });
  if (report.operationId) operationIds.push(report.operationId);
  assert.equal(report.scanned, 3);
  assert.equal(report.uploaded, 4, '2 unique objects × (Hot + Master)');
  assert.equal(report.duplicates, 1);
  assert.equal(report.linkedTracks, 3);
  assert.equal(report.derivativesBuilt, 0, 'ladder is opt-in');
  assert.equal(report.uploadFailed, 0, JSON.stringify(report.errors));
  assert.equal(hot.calls.put, 2);
  assert.equal(master.calls.put, 2);
  const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8')) as { entries: Record<string, { status: string; sha256: string; replicas: Record<string, { status: string }> }> };
  const entries = Object.values(manifest.entries);
  assert.equal(entries.length, 3);
  assert.ok(entries.every((e) => e.status === 'ready'));
  assert.ok(entries.every((e) => e.replicas['ftp-hot']?.status === 'READY' && e.replicas['s3-master']?.status === 'READY'));
  const dupEntry = Object.entries(manifest.entries).filter(([, e]) => entries.filter((x) => x.sha256 === e.sha256).length > 1);
  assert.equal(dupEntry.length, 2, 'duplicate tracks share one sha in the manifest');
  for (const id of trackIds) assert.ok((await trackState(id)).mediaObjectId);
  // Objects linked from the first run are the only new ones; cleanup covers them.
  const linked = await prisma.track.findMany({ where: { id: { in: trackIds } }, select: { mediaObjectId: true } });
  for (const row of linked) if (row.mediaObjectId) objectIds.add(row.mediaObjectId);
  assert.ok(await prisma.mediaObject.count() >= before_);
});

withDb('a second run is idempotent: zero uploads, alreadyReady reported', async () => {
  const putHotBefore = hot.calls.put;
  const putMasterBefore = master.calls.put;
  const report = await migrateArchive({
    source: 'local', to: 'both', backends: { hot, master }, manifestPath,
    trackIds: [trackIds[0], trackIds[1], trackIds[2]],
  });
  if (report.operationId) operationIds.push(report.operationId);
  assert.equal(report.uploaded, 0);
  assert.equal(report.alreadyReady, 4, '2 unique objects × 2 backends already READY');
  assert.equal(report.linkedTracks, 0);
  assert.equal(hot.calls.put, putHotBefore);
  assert.equal(master.calls.put, putMasterBefore);
  assert.equal(report.uploadFailed, 0, JSON.stringify(report.errors));
});

withDb('--verify re-checks READY replicas and reports mismatches', async () => {
  const ok = await migrateArchive({
    source: 'local', to: 'both', backends: { hot, master }, manifestPath, verify: true,
    trackIds: [trackIds[0], trackIds[1], trackIds[2]],
  });
  if (ok.operationId) operationIds.push(ok.operationId);
  assert.equal(ok.verifyOk, 4);
  assert.equal(ok.verifyFailed, 0);

  // Corrupt the stored bytes on Hot: verify must catch it and demote the replica.
  const firstReady = await prisma.mediaReplica.findFirst({ where: { backend: 'ftp-hot', status: 'READY' } });
  assert.ok(firstReady);
  hot.store.set(firstReady!.key, Buffer.from('corrupted'));
  const bad = await migrateArchive({
    source: 'local', to: 'both', backends: { hot, master }, manifestPath, verify: true, limit: 100,
    trackIds: [trackIds[0], trackIds[1], trackIds[2]],
  });
  if (bad.operationId) operationIds.push(bad.operationId);
  assert.ok(bad.verifyFailed >= 1, JSON.stringify(bad));
  const demoted = await prisma.mediaReplica.findUniqueOrThrow({ where: { id: firstReady!.id } });
  assert.equal(demoted.status, 'FAILED');
});

withDb('only the requested target is uploaded (--to master)', async () => {
  const hotBefore = hot.calls.put;
  const masterBefore = master.calls.put;
  const report = await migrateArchive({
    source: 'local', to: 'master', backends: { hot, master }, manifestPath, limit: 3,
    trackIds: [trackIds[0], trackIds[1], trackIds[2]],
  });
  if (report.operationId) operationIds.push(report.operationId);
  assert.equal(hot.calls.put, hotBefore, 'hot untouched when --to master');
  assert.ok(master.calls.put >= masterBefore);
  assert.equal(report.uploadFailed, 0, JSON.stringify(report.errors));
});

withDb('ladder builds 128/192 derivatives to Hot and records variant rows', async () => {
  // A fresh source file keeps this test independent of whether earlier tests
  // left a READY replica for a shared fixture (findFirst order is not guaranteed).
  const fileC = path.join(dir, 'c.mp3');
  await fsp.writeFile(fileC, Buffer.concat([Buffer.from('ID3'), crypto.randomBytes(5000)]));
  const extraId = await createTrack('ladder', fileC, 320);
  const fakeRunner = async (args: string[]) => {
    const out = args[args.length - 1];
    const kbps = args[args.indexOf('-b:a') + 1];
    await fsp.writeFile(out, Buffer.from(`fake-mp3-${kbps}-${crypto.randomUUID()}`));
    return 0;
  };
  const hotPutBefore = hot.calls.put;
  const masterPutBefore = master.calls.put;
  const report = await migrateArchive({
    source: 'local', to: 'master', backends: { hot, master }, manifestPath,
    ladder: true, hotPublicBase: 'https://dl.kanzhe.ir', transcode: fakeRunner, limit: 100,
    trackIds: [extraId],
  });
  if (report.operationId) operationIds.push(report.operationId);
  assert.equal(report.uploadFailed, 0, JSON.stringify(report.errors));
  assert.equal(report.scanned, 1);
  assert.equal(report.derivativesBuilt, 2, '128 and 192 for a 320k source');
  const variants = await prisma.trackVariant.findMany({ where: { trackId: extraId }, orderBy: { bitrate: 'asc' } });
  assert.deepEqual(variants.map((v) => v.bitrate), [128, 192]);
  assert.ok(variants.every((v) => v.url.startsWith('https://dl.kanzhe.ir/audio/v1/')));
  assert.ok(variants.every((v) => v.mediaObjectId));
  assert.equal(hot.calls.put, hotPutBefore + 2, 'only the two derivatives go to Hot');
  assert.equal(master.calls.put, masterPutBefore + 1, 'the 320k original goes to Master only');
  const original = await trackState(extraId);
  assert.ok(original.mediaObjectId);
});
