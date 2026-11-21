import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import { createSession, hashApiKey, hashPassword } from './auth';
import { prisma } from './db';
import {
  isProxyableStreamUrl,
  buildPodcastOfflineManifest,
  registerPodcastOfflineRoutes,
  type OfflineManifestRow,
} from './podcast-offline';

/* ── pure proxyability predicate: always runs, no database ─────────────── */

test('isProxyableStreamUrl accepts local media paths and absolute http(s) URLs', () => {
  for (const url of [
    '/api/v1/media/real-track',
    '/api/v1/media/some%20slug',
    'https://cdn.example.com/audio/episode.mp3',
    'http://example.com:8080/a.mp3',
    ' HTTPS://EXAMPLE.COM/a.mp3 ',
  ]) {
    assert.equal(isProxyableStreamUrl(url), true, url);
  }
});

test('isProxyableStreamUrl rejects empty, non-http schemes and unresolvable relative paths', () => {
  for (const url of [
    '', '   ', null, undefined, 42, {},
    'data:audio/mpeg;base64,AAAA',
    'blob:https://example.com/uuid',
    'file:///etc/passwd',
    '//cdn.example.com/a.mp3',
    'relative-track.mp3',
    '/some/other/path.mp3',
    'ftp://example.com/a.mp3',
  ]) {
    assert.equal(isProxyableStreamUrl(url), false, JSON.stringify(url));
  }
});

/* ── pure manifest builder: always runs, no database ───────────────────── */

function row(opts: {
  episodeId?: string;
  showId?: string;
  title?: string;
  trackId?: string | null;
  streamUrl?: string;
}): OfflineManifestRow {
  return {
    episode: {
      id: opts.episodeId ?? 'ep-1',
      showId: opts.showId ?? 'show-1',
      title: opts.title ?? 'قسمت',
    },
    track: opts.trackId === null
      ? null
      : {
          id: opts.trackId ?? 'trk-1',
          title: 'آهنگ واقعی',
          streamUrl: opts.streamUrl ?? '/api/v1/media/trk-1',
        },
  };
}

test('buildPodcastOfflineManifest maps attached playable episodes to the PWA pin shape', () => {
  const rows = [
    row({ episodeId: 'ep-2', title: 'قسمت دوم', trackId: 'trk-2', streamUrl: 'https://cdn.example.com/e2.mp3' }),
    row({ episodeId: 'ep-1', title: 'قسمت اول', trackId: 'trk-1', streamUrl: '/api/v1/media/trk-1' }),
  ];
  const manifest = buildPodcastOfflineManifest(rows);
  assert.equal(manifest.showId, 'show-1');
  assert.deepEqual(manifest.pins, [
    { id: 'trk-2', title: 'قسمت دوم', url: '/api/v1/stream/trk-2' },
    { id: 'trk-1', title: 'قسمت اول', url: '/api/v1/stream/trk-1' },
  ]);
  // The pin id is the TRACK id: page.tsx rebuilds pinUrl(id) from it.
  for (const pin of manifest.pins) assert.ok(pin.url.endsWith(`/${encodeURIComponent(pin.id)}`));
});

test('buildPodcastOfflineManifest omits trackless and non-proxyable episodes', () => {
  const manifest = buildPodcastOfflineManifest([
    row({ episodeId: 'ep-no-track', trackId: null }),
    row({ episodeId: 'ep-empty', trackId: 'trk-empty', streamUrl: '' }),
    row({ episodeId: 'ep-data', trackId: 'trk-data', streamUrl: 'data:audio/mpeg;base64,AAAA' }),
    row({ episodeId: 'ep-relative', trackId: 'trk-rel', streamUrl: 'just-a-name.mp3' }),
    row({ episodeId: 'ep-good', title: 'قابل ذخیره', trackId: 'trk-good', streamUrl: 'https://cdn.example.com/good.mp3' }),
  ]);
  assert.deepEqual(manifest.pins, [{ id: 'trk-good', title: 'قابل ذخیره', url: '/api/v1/stream/trk-good' }]);
  assert.ok(!JSON.stringify(manifest).includes('data:'));
});

test('buildPodcastOfflineManifest dedupes a Track shared by several episodes', () => {
  const manifest = buildPodcastOfflineManifest([
    row({ episodeId: 'a', title: 'اول', trackId: 'shared' }),
    row({ episodeId: 'b', title: 'دوم', trackId: 'shared' }),
    row({ episodeId: 'c', title: 'سوم', trackId: 'other' }),
  ]);
  assert.deepEqual(manifest.pins.map((p) => p.id), ['shared', 'other']);
  assert.equal(manifest.pins[0].title, 'اول');
});

test('buildPodcastOfflineManifest is pure and handles an empty input', () => {
  const rows = [row({ episodeId: 'ep-1', title: 'قسمت', trackId: 'trk-1' })];
  const snapshot = JSON.stringify(rows);
  const first = buildPodcastOfflineManifest(rows);
  const second = buildPodcastOfflineManifest(rows);
  assert.deepEqual(first, second);
  assert.notEqual(first, second);
  assert.equal(JSON.stringify(rows), snapshot);
  assert.deepEqual(buildPodcastOfflineManifest([]), { showId: '', pins: [] });
});

/* ── route: session boundary holds without touching the database ───────── */

let unauthApp: FastifyInstance | null = null;

before(async () => {
  const instance = Fastify();
  await registerPodcastOfflineRoutes(instance);
  unauthApp = instance;
});

after(async () => {
  if (unauthApp) await unauthApp.close();
});

test('offline-manifest requires a session (Fastify route rejects anonymous reads)', async () => {
  const res = await unauthApp!.inject({ method: 'GET', url: '/api/v1/podcasts/show-1/offline-manifest' });
  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.json(), { error: 'unauthenticated' });
});

/* ── DB-backed route tests (skipped when no DATABASE_URL) ──────────────── */

let db = false;
let app: FastifyInstance | null = null;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const userIds: string[] = [];
const showIds: string[] = [];
const episodeIds: string[] = [];
const trackIds: string[] = [];
const apiKeyIds: string[] = [];
let alice: { id: string; token: string };
let bobKey: string;
let showA = '';
let showB = '';
let goodTrackId = '';
let cdnTrackId = '';

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  const user = await prisma.user.create({
    data: {
      email: `podoff-${stamp}@jamiomusic.test`,
      displayName: `PodOffline ${stamp.slice(-4)}`,
      passwordHash: await hashPassword('Passw0rd!podoff'),
      role: 'user',
    },
    select: { id: true },
  });
  userIds.push(user.id);
  alice = { id: user.id, token: (await createSession(user.id)).token };

  const rawKey = `jamk_${stamp}${'0'.repeat(24)}`;
  const key = await prisma.apiKey.create({
    data: { name: 'podoff test', prefix: rawKey.slice(0, 12), keyHash: hashApiKey(rawKey), userId: user.id, scopes: ['personal:read'] },
    select: { id: true },
  });
  apiKeyIds.push(key.id);
  bobKey = rawKey;

  showA = (await prisma.podcastShow.create({ data: { title: `نمایش A ${stamp}`, source: 'TEST' }, select: { id: true } })).id;
  showB = (await prisma.podcastShow.create({ data: { title: `نمایش B ${stamp}`, source: 'TEST' }, select: { id: true } })).id;
  showIds.push(showA, showB);

  goodTrackId = (await prisma.track.create({
    data: { slug: `podoff-local-${stamp}`, title: 'محلی', artistName: 'تست', streamUrl: `/api/v1/media/podoff-${stamp}` },
    select: { id: true },
  })).id;
  cdnTrackId = (await prisma.track.create({
    data: { slug: `podoff-cdn-${stamp}`, title: 'ریموت', artistName: 'تست', streamUrl: 'https://cdn.example.com/podoff.mp3' },
    select: { id: true },
  })).id;
  const dataTrackId = (await prisma.track.create({
    data: { slug: `podoff-data-${stamp}`, title: 'داده', artistName: 'تست', streamUrl: 'data:audio/mpeg;base64,AAAA' },
    select: { id: true },
  })).id;
  trackIds.push(goodTrackId, cdnTrackId, dataTrackId);

  const created = await Promise.all([
    prisma.podcastEpisode.create({ data: { showId: showA, title: 'قسمت محلی', trackId: goodTrackId }, select: { id: true } }),
    prisma.podcastEpisode.create({ data: { showId: showA, title: 'قسمت ریموت', trackId: cdnTrackId }, select: { id: true } }),
    prisma.podcastEpisode.create({ data: { showId: showA, title: 'قسمت داده', trackId: dataTrackId }, select: { id: true } }),
    prisma.podcastEpisode.create({ data: { showId: showA, title: 'قسمت بدون آهنگ', streamUrl: 'https://example.invalid/fake.mp3' }, select: { id: true } }),
    prisma.podcastEpisode.create({ data: { showId: showB, title: 'قسمت نمایش其他', trackId: cdnTrackId }, select: { id: true } }),
  ]);
  episodeIds.push(...created.map((c) => c.id));

  const instance = Fastify();
  await registerPodcastOfflineRoutes(instance);
  app = instance;
});

after(async () => {
  if (!db || !app) return;
  await prisma.podcastEpisode.deleteMany({ where: { id: { in: episodeIds } } }).catch(() => undefined);
  await prisma.podcastShow.deleteMany({ where: { id: { in: showIds } } }).catch(() => undefined);
  await prisma.track.deleteMany({ where: { id: { in: trackIds } } }).catch(() => undefined);
  await prisma.apiKey.deleteMany({ where: { id: { in: apiKeyIds } } }).catch(() => undefined);
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
  await app.close();
  await prisma.$disconnect();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

const inject = (url: string, token?: string, key?: string) =>
  app!.inject({
    method: 'GET',
    url,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'x-api-key': key } : {}),
    },
  });

withDb('offline-manifest returns only real attached, proxyable episodes', async () => {
  const res = await inject(`/api/v1/podcasts/${showA}/offline-manifest`, alice.token);
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { showId: string; pins: Array<{ id: string; title: string; url: string }> };
  assert.equal(body.showId, showA);
  const ids = body.pins.map((p) => p.id).sort();
  assert.deepEqual(ids, [cdnTrackId, goodTrackId].sort());
  for (const pin of body.pins) assert.equal(pin.url, `/api/v1/stream/${pin.id}`);
  assert.ok(!JSON.stringify(body).includes('example.invalid'));
  assert.ok(!JSON.stringify(body).includes('data:'));
});

withDb('offline-manifest rejects API keys, other shows and unknown shows', async () => {
  assert.equal((await inject(`/api/v1/podcasts/${showA}/offline-manifest`, undefined, bobKey)).statusCode, 401);
  assert.equal((await inject(`/api/v1/podcasts/${showB}/offline-manifest`, alice.token)).statusCode, 200);
  assert.equal((await inject('/api/v1/podcasts/no-such-show/offline-manifest', alice.token)).statusCode, 404);
});
