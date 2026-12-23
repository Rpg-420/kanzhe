import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { IMPORT_ROOT } from './lib/media-input';
import { MEDIA_ROUTING_KEY } from './lib/media-routing';
import { refreshPlaybackSnapshot } from './config';
import { publicTrack } from './lib';
import { claimReplica, ensureMediaObject, ensureReplica, markReplicaReady } from './storage/replicas';
import { audioKey, coverKey } from './storage/keys';

/**
 * Phase 2 Hot bridge, end to end against a live database and a real local
 * audio fixture:
 *   - with `mediaRouting.preferHot` off the stream/media routes behave as before
 *   - with it on and a READY Hot replica, the API answers a bodyless 302 to the
 *     Hot URL with `Cache-Control: no-store`, never proxying the bytes
 *   - `?download=1` stays on the origin
 *   - the path-based variant route and the legacy `?variant=` both 302
 *   - serializers expose `playbackUrl` and rewrite cover URLs only when on
 *   - prefetch is a no-op for a Hot-ready track
 */
let app: FastifyInstance | null = null;
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const TRACK_ID = `hot-track-${stamp}`;
const SLUG = `hot-${stamp}`;
const VARIANT_ID = `hot-variant-${stamp}`;
const USER_EMAIL = `hot-bridge-${stamp}@jamiomusic.test`;
const HOT_BASE = 'https://dl2.example.ir';
const SHA_A = crypto.randomBytes(32).toString('hex');
const SHA_B = crypto.randomBytes(32).toString('hex');
const HOT_KEY = audioKey(SHA_A, 'mp3');
const VARIANT_KEY = audioKey(SHA_B, 'mp3');
const COVER_FILE = 'abc123.jpg';
let fixtureDir = '';
let trackFixture = '';
let userId: string | null = null;
let token = '';
let objectId = '';
let variantObjectId = '';
let previousRouting: string | null = null;

async function writeRouting(value: Record<string, unknown> | null) {
  if (value === null) {
    await prisma.config.deleteMany({ where: { key: MEDIA_ROUTING_KEY } });
  } else {
    await prisma.config.upsert({
      where: { key: MEDIA_ROUTING_KEY },
      update: { value: JSON.stringify(value) },
      create: { key: MEDIA_ROUTING_KEY, value: JSON.stringify(value) },
    });
  }
  await refreshPlaybackSnapshot();
}

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  const instance = await buildApp();
  await instance.ready();
  app = instance;

  fixtureDir = path.join(IMPORT_ROOT, `.hot-bridge-${stamp}`);
  await fsp.mkdir(fixtureDir, { recursive: true });
  trackFixture = path.join(fixtureDir, 'track.mp3');
  await fsp.writeFile(trackFixture, Buffer.concat([Buffer.from('ID3'), Buffer.alloc(256, 1)]));

  await prisma.track.create({
    data: {
      id: TRACK_ID, slug: SLUG, title: 'Hot bridge track', artistName: 'Test',
      streamUrl: `/api/v1/media/${SLUG}`, sourceUrl: trackFixture, source: 'LOCAL_FILE',
      coverUrl: `/api/v1/covers/${COVER_FILE}`, duration: 180,
    },
  });

  const obj = await ensureMediaObject({ sha256: SHA_A, sizeBytes: 259, mimeType: 'audio/mpeg', ext: 'mp3' });
  objectId = obj.id;
  const variantObj = await ensureMediaObject({ sha256: SHA_B, sizeBytes: 259, mimeType: 'audio/mpeg', ext: 'mp3', bitrate: 128 });
  variantObjectId = variantObj.id;
  await prisma.track.update({ where: { id: TRACK_ID }, data: { mediaObjectId: objectId } });
  await prisma.trackVariant.create({
    data: { id: VARIANT_ID, trackId: TRACK_ID, url: '/api/v1/media/variant-url', bitrate: 128, source: 'LOCAL_FILE', mediaObjectId: variantObjectId },
  });
  for (const [oid, key] of [[objectId, HOT_KEY], [variantObjectId, VARIANT_KEY]] as const) {
    const replica = await ensureReplica({ objectId: oid, backend: 'ftp-hot', key });
    await prisma.mediaReplica.update({ where: { id: replica.id }, data: { status: 'PENDING', leaseUntil: null } });
    const claimed = await claimReplica(replica.id, 60_000);
    assert.ok(claimed);
    await markReplicaReady(replica.id);
  }

  const user = await prisma.user.create({
    data: { email: USER_EMAIL, displayName: 'Hot Bridge', passwordHash: 'x', role: 'user' },
  });
  userId = user.id;
  const { createSession } = await import('./auth');
  token = (await createSession(user.id)).token;

  const existing = await prisma.config.findUnique({ where: { key: MEDIA_ROUTING_KEY } });
  previousRouting = existing?.value ?? null;
});

after(async () => {
  if (!db || !app) return;
  if (previousRouting === null) await prisma.config.deleteMany({ where: { key: MEDIA_ROUTING_KEY } });
  else await prisma.config.upsert({ where: { key: MEDIA_ROUTING_KEY }, update: { value: previousRouting }, create: { key: MEDIA_ROUTING_KEY, value: previousRouting } });
  await refreshPlaybackSnapshot().catch(() => undefined);
  await prisma.trackVariant.deleteMany({ where: { trackId: TRACK_ID } });
  await prisma.track.deleteMany({ where: { id: TRACK_ID } });
  await prisma.mediaReplica.deleteMany({ where: { objectId: { in: [objectId, variantObjectId].filter(Boolean) } } });
  await prisma.mediaObject.deleteMany({ where: { id: { in: [objectId, variantObjectId].filter(Boolean) } } });
  if (userId) await prisma.user.deleteMany({ where: { id: userId } });
  if (fixtureDir) await fsp.rm(fixtureDir, { recursive: true, force: true }).catch(() => undefined);
  await app.close();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('bridge off: /stream/:id serves the local file exactly as before', async () => {
  await writeRouting({ mode: 'proxy', hosts: [] });
  const res = await app!.inject({ method: 'GET', url: `/api/v1/stream/${TRACK_ID}` });
  assert.equal(res.statusCode, 200, res.body.slice(0, 200));
  assert.equal(res.headers.location, undefined);
  assert.match(String(res.headers['content-type']), /audio/);
});

withDb('bridge on: /stream/:id answers a bodyless 302 to the Hot URL with no-store', async () => {
  await writeRouting({ mode: 'proxy', hosts: [], preferHot: true, hotBase: HOT_BASE });
  const res = await app!.inject({ method: 'GET', url: `/api/v1/stream/${TRACK_ID}` });
  assert.equal(res.statusCode, 302, res.body.slice(0, 200));
  assert.equal(res.headers.location, `${HOT_BASE}/${HOT_KEY}`);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers.vary, 'Origin');
  assert.equal(res.rawPayload.length, 0, 'the 302 must carry no audio bytes');
});

withDb('bridge on: ?download=1 stays on the origin and is not redirected', async () => {
  await writeRouting({ mode: 'proxy', hosts: [], preferHot: true, hotBase: HOT_BASE });
  const res = await app!.inject({ method: 'GET', url: `/api/v1/stream/${TRACK_ID}?download=1` });
  assert.notEqual(res.statusCode, 302);
  assert.equal(res.statusCode, 200, res.body.slice(0, 200));
  assert.equal(res.headers.location, undefined);
  assert.match(String(res.headers['content-disposition'] ?? ''), /attachment/);
});

withDb('bridge on: the path-based variant route and legacy ?variant= both 302 to the variant replica', async () => {
  await writeRouting({ mode: 'proxy', hosts: [], preferHot: true, hotBase: HOT_BASE });
  const pathRes = await app!.inject({ method: 'GET', url: `/api/v1/stream/${TRACK_ID}/variant/${VARIANT_ID}` });
  assert.equal(pathRes.statusCode, 302, pathRes.body.slice(0, 200));
  assert.equal(pathRes.headers.location, `${HOT_BASE}/${VARIANT_KEY}`);
  assert.equal(pathRes.headers['cache-control'], 'no-store');
  const queryRes = await app!.inject({ method: 'GET', url: `/api/v1/stream/${TRACK_ID}?variant=${VARIANT_ID}` });
  assert.equal(queryRes.statusCode, 302, queryRes.body.slice(0, 200));
  assert.equal(queryRes.headers.location, `${HOT_BASE}/${VARIANT_KEY}`);
});

withDb('bridge on: /api/v1/media/:slug also 302s but keeps ?download=1 on the origin', async () => {
  await writeRouting({ mode: 'proxy', hosts: [], preferHot: true, hotBase: HOT_BASE });
  const res = await app!.inject({ method: 'GET', url: `/api/v1/media/${SLUG}` });
  assert.equal(res.statusCode, 302, res.body.slice(0, 200));
  assert.equal(res.headers.location, `${HOT_BASE}/${HOT_KEY}`);
  assert.equal(res.headers['cache-control'], 'no-store');
  const dl = await app!.inject({ method: 'GET', url: `/api/v1/media/${SLUG}?download=1` });
  assert.notEqual(dl.statusCode, 302);
});

withDb('bridge on: track detail exposes playbackUrl but keeps relative coverUrl until cover replicas exist', async () => {
  await writeRouting({ mode: 'proxy', hosts: [], preferHot: true, hotBase: HOT_BASE, coverBase: 'https://covers.example.ir' });
  const res = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${TRACK_ID}` });
  assert.equal(res.statusCode, 200, res.body.slice(0, 200));
  const track = (res.json() as { track: Record<string, unknown> }).track;
  assert.equal(track.playbackUrl, `${HOT_BASE}/${HOT_KEY}`);
  assert.equal(track.coverUrl, `/api/v1/covers/${COVER_FILE}`, 'coverBase must not rewrite covers without cover replicas');
  assert.equal('mediaObject' in track, false, 'storage internals must not leak to clients');
});

withDb('bridge on: coverUrl rewrites only when the cover object has a READY Hot replica', async () => {
  const coverSha = crypto.randomBytes(32).toString('hex');
  const coverKeyName = coverKey(coverSha, 'jpg');
  const coverObj = await ensureMediaObject({ sha256: coverSha, sizeBytes: 2048, mimeType: 'image/jpeg', kind: 'cover', ext: 'jpg' });
  try {
    const replica = await ensureReplica({ objectId: coverObj.id, backend: 'ftp-hot', key: coverKeyName });
    await prisma.mediaReplica.update({ where: { id: replica.id }, data: { status: 'PENDING', leaseUntil: null } });
    const claimed = await claimReplica(replica.id, 60_000);
    assert.ok(claimed);
    await markReplicaReady(replica.id, claimed!.leaseUntil);
    await writeRouting({ mode: 'proxy', hosts: [], preferHot: true, hotBase: HOT_BASE, coverBase: 'https://covers.example.ir' });

    // Track not linked to the cover object yet: still on the API origin.
    const before = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${TRACK_ID}` });
    assert.equal(before.statusCode, 200, before.body.slice(0, 200));
    const beforeTrack = (before.json() as { track: Record<string, unknown> }).track;
    assert.equal(beforeTrack.coverUrl, `/api/v1/covers/${COVER_FILE}`);

    await prisma.track.update({ where: { id: TRACK_ID }, data: { coverMediaObjectId: coverObj.id } });
    const after = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${TRACK_ID}` });
    assert.equal(after.statusCode, 200, after.body.slice(0, 200));
    const afterTrack = (after.json() as { track: Record<string, unknown> }).track;
    assert.equal(afterTrack.coverUrl, `https://covers.example.ir/${coverKeyName}`);
    assert.equal('coverMediaObject' in afterTrack, false, 'cover storage internals must not leak');
  } finally {
    await prisma.track.update({ where: { id: TRACK_ID }, data: { coverMediaObjectId: null } }).catch(() => undefined);
    await prisma.mediaReplica.deleteMany({ where: { objectId: coverObj.id } }).catch(() => undefined);
    await prisma.mediaObject.deleteMany({ where: { id: coverObj.id } }).catch(() => undefined);
  }
});

withDb('bridge off: no playbackUrl and the relative cover URL is untouched', async () => {
  await writeRouting({ mode: 'proxy', hosts: [], preferHot: false, hotBase: HOT_BASE, coverBase: 'https://covers.example.ir' });
  const res = await app!.inject({ method: 'GET', url: `/api/v1/tracks/${TRACK_ID}` });
  assert.equal(res.statusCode, 200, res.body.slice(0, 200));
  const track = (res.json() as { track: Record<string, unknown> }).track;
  assert.equal('playbackUrl' in track, false);
  assert.equal(track.coverUrl, `/api/v1/covers/${COVER_FILE}`);
  // The stream route is back on the origin path too.
  const stream = await app!.inject({ method: 'GET', url: `/api/v1/stream/${TRACK_ID}` });
  assert.equal(stream.statusCode, 200, stream.body.slice(0, 200));
});

withDb('publicTrack strips mediaObject and only adds playbackUrl when the snapshot allows it', async () => {
  const row = {
    id: 'x', streamUrl: '/api/v1/stream/x', coverUrl: `/api/v1/covers/${COVER_FILE}`,
    mediaObject: { replicas: [{ key: HOT_KEY }] },
  };
  await writeRouting({ mode: 'proxy', hosts: [], preferHot: true, hotBase: HOT_BASE });
  const on = publicTrack(row) as Record<string, unknown>;
  assert.equal(on.playbackUrl, `${HOT_BASE}/${HOT_KEY}`);
  assert.equal('mediaObject' in on, false);
  await writeRouting({ mode: 'proxy', hosts: [], preferHot: false, hotBase: HOT_BASE });
  const off = publicTrack(row) as Record<string, unknown>;
  assert.equal('playbackUrl' in off, false);
  assert.equal('mediaObject' in off, false);
});

withDb('prefetch is a no-op for a track with a READY Hot replica', async () => {
  await writeRouting({ mode: 'proxy', hosts: [], preferHot: true, hotBase: HOT_BASE });
  const res = await app!.inject({
    method: 'POST',
    url: `/api/v1/stream/${TRACK_ID}/prefetch`,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.statusCode, 200, res.body.slice(0, 200));
  assert.deepEqual(res.json(), { ok: true, warmed: false, skipped: 'hot' });
});

withDb('a 302 target never carries a query string', async () => {
  await writeRouting({ mode: 'proxy', hosts: [], preferHot: true, hotBase: HOT_BASE });
  const res = await app!.inject({ method: 'GET', url: `/api/v1/stream/${TRACK_ID}` });
  const location = String(res.headers.location ?? '');
  assert.equal(location.includes('?'), false);
  assert.equal(audioKey(SHA_A, 'mp3').includes('?'), false);
  assert.ok(fs.existsSync(trackFixture));
});
