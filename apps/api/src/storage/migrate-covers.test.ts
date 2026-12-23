import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { prisma } from '../db';
import { migrateCovers } from './migrate-covers';
import { createMockBackend, type MockBackend } from './mock';

let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const trackIds: string[] = [];
let dir = '';
let coverDir = '';
let hot: MockBackend;
let master: MockBackend;
let manifestPath = '';

async function makeTrack(slug: string, coverUrl: string | null): Promise<string> {
  const id = `cov-${stamp}-${slug}`;
  await prisma.track.create({
    data: {
      id, slug: `cov-${stamp}-${slug}`, title: `Cover ${slug}`, artistName: 'Test',
      streamUrl: '/api/v1/discover/test', source: 'DEEZER', duration: 30, coverUrl,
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
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kanzhe-covers-'));
  coverDir = path.join(dir, 'covers');
  await fsp.mkdir(coverDir, { recursive: true });
  manifestPath = path.join(dir, 'covers-manifest.json');
  hot = createMockBackend({ name: 'ftp-hot', publicBase: 'https://dl.kanzhe.ir' });
  master = createMockBackend({ name: 's3-master' });
});

after(async () => {
  if (!db) return;
  const rows = await prisma.track.findMany({ where: { id: { in: trackIds } }, select: { coverMediaObjectId: true } });
  const objectIds = [...new Set(rows.map((r) => r.coverMediaObjectId).filter((x): x is string => Boolean(x)))];
  await prisma.track.deleteMany({ where: { id: { in: trackIds } } }).catch(() => undefined);
  await prisma.mediaObject.deleteMany({ where: { id: { in: objectIds } } }).catch(() => undefined);
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('dry-run reports planned covers and writes nothing; real run uploads, links and is idempotent', async () => {
  const coverA = crypto.randomBytes(512);
  const coverB = crypto.randomBytes(640);
  const fileA = path.join(coverDir, `a-${stamp}.jpg`);
  const fileB = path.join(coverDir, `b-${stamp}.png`);
  const fileSvg = path.join(coverDir, `s-${stamp}.svg`);
  await fsp.writeFile(fileA, coverA);
  await fsp.writeFile(fileB, coverB);
  await fsp.writeFile(fileSvg, '<svg/>');
  const urlA = `/api/v1/covers/a-${stamp}.jpg`;
  const urlB = `/api/v1/covers/b-${stamp}.png`;
  const t1 = await makeTrack('t1', urlA);
  const t2 = await makeTrack('t2', urlA);
  const t3 = await makeTrack('t3', urlB);
  const t4 = await makeTrack('t4', `/api/v1/covers/s-${stamp}.svg`);
  const t5 = await makeTrack('t5', 'https://remote.example/cover.jpg');

  const dry = await migrateCovers({
    dryRun: true, coverDir, backends: { hot, master }, manifestPath, trackIds: [t1, t2, t3, t4, t5],
  });
  assert.equal(dry.filesScanned, 2, 'the svg and remote URLs are not cover-archive candidates');
  assert.equal(dry.unsupported, 1, 'svg is unsupported by coverKey');
  assert.equal(dry.planned, 2);
  assert.equal(hot.calls.put, 0);
  assert.equal(master.calls.put, 0);
  const linkedBefore = await prisma.track.findUniqueOrThrow({ where: { id: t1 } });
  assert.equal(linkedBefore.coverMediaObjectId, null);

  const real = await migrateCovers({
    coverDir, backends: { hot, master }, manifestPath, trackIds: [t1, t2, t3, t4, t5],
  });
  assert.equal(real.uploadFailed, 0, JSON.stringify(real.errors));
  assert.equal(real.planned, 2);
  assert.equal(real.uploaded, 4, '2 covers x hot+master');
  assert.equal(real.tracksLinked, 3);
  assert.equal(hot.calls.put, 2);
  assert.equal(master.calls.put, 2);
  const a = await prisma.track.findUniqueOrThrow({ where: { id: t1 } });
  const a2 = await prisma.track.findUniqueOrThrow({ where: { id: t2 } });
  const b = await prisma.track.findUniqueOrThrow({ where: { id: t3 } });
  assert.ok(a.coverMediaObjectId);
  assert.equal(a.coverMediaObjectId, a2.coverMediaObjectId, 'tracks sharing a cover share the object');
  assert.ok(b.coverMediaObjectId);
  assert.notEqual(a.coverMediaObjectId, b.coverMediaObjectId);
  const objA = await prisma.mediaObject.findUniqueOrThrow({ where: { id: a.coverMediaObjectId! } });
  assert.equal(objA.kind, 'cover');
  assert.equal(objA.ext, 'jpg');
  assert.equal(objA.mimeType, 'image/jpeg');
  const replicasA = await prisma.mediaReplica.findMany({ where: { objectId: objA.id } });
  assert.equal(replicasA.length, 2);
  assert.ok(replicasA.every((r) => r.status === 'READY'));
  assert.ok(hot.store.has(objA.id ? `covers/v1/${objA.sha256}.jpg` : ''));
  const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8')) as { entries: Record<string, { status: string }> };
  assert.equal(manifest.entries[`a-${stamp}.jpg`].status, 'ready');

  // Second run: nothing uploaded again, verify re-checks every READY replica.
  const again = await migrateCovers({
    coverDir, backends: { hot, master }, manifestPath, verify: true, trackIds: [t1, t2, t3],
  });
  assert.equal(again.uploaded, 0);
  assert.equal(again.alreadyReady, 4);
  assert.equal(again.verifyOk, 4);
  assert.equal(again.verifyFailed, 0);
  assert.equal(again.uploadFailed, 0);

  // Corrupt the Hot copy: --verify must report and demote it.
  const hotKey = `covers/v1/${objA.sha256}.jpg`;
  hot.store.set(hotKey, Buffer.from('corrupted-cover'));
  const bad = await migrateCovers({ coverDir, backends: { hot, master }, trackIds: [t1], verify: true });
  assert.ok(bad.verifyFailed >= 1);
  const demoted = await prisma.mediaReplica.findFirstOrThrow({ where: { objectId: objA.id, backend: 'ftp-hot' } });
  assert.equal(demoted.status, 'FAILED');

  // --failed-only retries just the demoted replica from the track's local file.
  const repaired = await migrateCovers({ coverDir, backends: { hot, master }, failedOnly: true, trackIds: [t1] });
  assert.equal(repaired.uploadFailed, 0, JSON.stringify(repaired.errors));
  assert.equal(repaired.uploaded, 1);
  const fixed = await prisma.mediaReplica.findUniqueOrThrow({ where: { id: demoted.id } });
  assert.equal(fixed.status, 'READY');
});
