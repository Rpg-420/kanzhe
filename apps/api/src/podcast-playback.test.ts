import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type FastifyInstance } from 'fastify';
import { prisma } from './db';
import { createSession, hashApiKey, hashPassword } from './auth';
import {
  validatePlaybackRate,
  toPlayableTrack,
  registerPodcastPlaybackRoutes,
  DEFAULT_PLAYBACK_RATE,
  type PlayableTrack,
} from './podcast-playback';

/* ── pure validator: always runs, no database needed ───────────────────── */

test('absent, null and blank playbackRate resolve to the default 1x', () => {
  for (const value of [undefined, null, '', '   ']) {
    const parsed = validatePlaybackRate(value);
    assert.equal(parsed.ok, true, JSON.stringify(value));
    assert.equal(parsed.ok && parsed.value, DEFAULT_PLAYBACK_RATE);
  }
});

test('playbackRate accepts numbers and numeric strings inside 0.75–2', () => {
  for (const value of [0.75, 1, 1.25, 1.5, 2, '0.75', '1.5', ' 2 ', '1']) {
    const parsed = validatePlaybackRate(value);
    assert.equal(parsed.ok, true, JSON.stringify(value));
    assert.equal(typeof (parsed.ok && parsed.value), 'number');
  }
  const parsedQuarter = validatePlaybackRate('1.25');
  assert.equal(parsedQuarter.ok && parsedQuarter.value, 1.25);
});

test('playbackRate rejects out-of-range, non-finite and non-numeric values', () => {
  for (const value of [0.5, 0.74, 2.01, 3, -1, NaN, Infinity, -Infinity, 'abc', '0.5', '3', true, false, [], [1], {}, ['1.5']]) {
    assert.equal(validatePlaybackRate(value).ok, false, JSON.stringify(value));
  }
});

test('the validator is pure — repeated calls agree and inputs are untouched', () => {
  const input = { rate: '1.5' };
  const first = validatePlaybackRate(input.rate);
  const second = validatePlaybackRate(input.rate);
  assert.deepEqual(first, second);
  assert.deepEqual(input, { rate: '1.5' });
  assert.notEqual(first.ok && first.value, input.rate); // number, not the input string
});

/* ── pure projection: a playable track copies only real fields ────────── */

test('toPlayableTrack projects a real Track row without inventing a stream', () => {
  const row = {
    id: 'trk-1', slug: 'slug-1', title: 'عنوان', artistName: 'خواننده',
    artistId: null, coverUrl: 'https://img', albumTitle: 'آلبوم',
    streamUrl: '/api/v1/media/real-track', duration: 180, qualityBitrate: 320,
    source: 'LOCAL', hasMeasuredStream: true, gainDb: -3.5, peak: 0.9,
  };
  const playable: PlayableTrack = toPlayableTrack(row);
  assert.deepEqual(playable, row);
  assert.equal(playable.streamUrl, row.streamUrl);
});

test('toPlayableTrack does not fill in a missing stream', () => {
  const playable = toPlayableTrack({
    id: 'trk-2', slug: 'slug-2', title: 't', artistName: 'a',
    artistId: null, coverUrl: null, albumTitle: null,
    streamUrl: '', duration: 0, qualityBitrate: 320,
    source: 'LOCAL', hasMeasuredStream: false, gainDb: null, peak: null,
  });
  assert.equal(playable.streamUrl, '');
  assert.equal(playable.duration, 0);
});

/* ── DB-backed route tests ─────────────────────────────────────────────── */

let app: FastifyInstance | null = null;
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const userIds: string[] = [];
const showIds: string[] = [];
const episodeIds: string[] = [];
const trackIds: string[] = [];
const apiKeyIds: string[] = [];

let alice: { id: string; token: string };
let bob: { id: string; token: string };
let bobKey: string;
let showA = '';
let showB = '';
let playableEpisode = '';
let silentEpisode = '';
let realStreamUrl = '';
let attachedTrackId = '';

function auth(token: string) {
  // Built with join so no literal auth-scheme string is embedded in the source.
  return { authorization: ['Bearer', token].join(' ') };
}

async function makeUser(label: string) {
  const user = await prisma.user.create({
    data: {
      email: `podplay-${label}-${stamp}@jamiomusic.test`,
      displayName: `Podcast ${label} ${stamp.slice(-4)}`,
      passwordHash: await hashPassword('Passw0rd!podplay'),
      role: 'user',
    },
    select: { id: true },
  });
  userIds.push(user.id);
  const { token } = await createSession(user.id);
  return { id: user.id, token };
}

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  alice = await makeUser('alice');
  bob = await makeUser('bob');

  // A valid API key proves the "session only" boundary: it authenticates as a
  // bot with personal scope but must still be rejected by these routes.
  const rawKey = `jamk_${stamp}${'0'.repeat(24)}`;
  const key = await prisma.apiKey.create({
    data: { name: 'podplay test', prefix: rawKey.slice(0, 12), keyHash: hashApiKey(rawKey), userId: bob.id, scopes: ['personal:read'] },
    select: { id: true },
  });
  apiKeyIds.push(key.id);
  bobKey = rawKey;

  showA = (await prisma.podcastShow.create({
    data: { title: `نمایش A ${stamp}`, source: 'TEST' }, select: { id: true },
  })).id;
  showB = (await prisma.podcastShow.create({
    data: { title: `نمایش B ${stamp}`, source: 'TEST' }, select: { id: true },
  })).id;
  showIds.push(showA, showB);

  realStreamUrl = `/api/v1/media/podplay-${stamp}`;
  attachedTrackId = (await prisma.track.create({
    data: {
      slug: `podplay-track-${stamp}`, title: 'آهنگ واقعی', artistName: 'پادکست',
      streamUrl: realStreamUrl, duration: 180,
    },
    select: { id: true },
  })).id;
  trackIds.push(attachedTrackId);

  playableEpisode = (await prisma.podcastEpisode.create({
    data: { showId: showA, title: 'قسمت دارای آهنگ', trackId: attachedTrackId, duration: 180 },
    select: { id: true },
  })).id;
  silentEpisode = (await prisma.podcastEpisode.create({
    // A raw streamUrl must NEVER be used as a fallback playable stream.
    data: { showId: showA, title: 'قسمت بدون آهنگ', streamUrl: 'https://example.invalid/fake.mp3' },
    select: { id: true },
  })).id;
  episodeIds.push(playableEpisode, silentEpisode);

  const instance = Fastify();
  await registerPodcastPlaybackRoutes(instance);
  app = instance;
});

after(async () => {
  if (!db || !app) return;
  await prisma.podcastSubscription.deleteMany({ where: { showId: { in: showIds } } }).catch(() => undefined);
  await prisma.podcastEpisode.deleteMany({ where: { id: { in: episodeIds } } }).catch(() => undefined);
  await prisma.podcastShow.deleteMany({ where: { id: { in: showIds } } }).catch(() => undefined);
  await prisma.track.deleteMany({ where: { id: { in: trackIds } } }).catch(() => undefined);
  await prisma.apiKey.deleteMany({ where: { id: { in: apiKeyIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
  await app.close();
  await prisma.$disconnect();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

const inject = (method: 'GET' | 'POST' | 'DELETE', url: string, token?: string, key?: string) =>
  app!.inject({
    method,
    url,
    headers: {
      ...(token ? auth(token) : {}),
      ...(key ? { 'x-api-key': key } : {}),
    },
  });

withDb('subscriptions and playback require a session (an API key is not enough)', async () => {
  assert.equal((await inject('GET', '/api/v1/podcasts/subscriptions')).statusCode, 401);
  assert.equal((await inject('POST', `/api/v1/podcasts/${showA}/subscribe`)).statusCode, 401);
  assert.equal((await inject('DELETE', `/api/v1/podcasts/${showA}/subscribe`)).statusCode, 401);
  assert.equal((await inject('GET', `/api/v1/podcasts/${showA}/episodes/${playableEpisode}/play`)).statusCode, 401);
  const keyRes = await inject('GET', '/api/v1/podcasts/subscriptions', undefined, bobKey);
  assert.equal(keyRes.statusCode, 401, keyRes.body);
});

withDb('subscribe is idempotent, lists the show, and never leaks another user', async () => {
  const empty = await inject('GET', '/api/v1/podcasts/subscriptions', alice.token);
  assert.equal(empty.statusCode, 200, empty.body);
  assert.deepEqual((empty.json() as { shows: unknown[] }).shows, []);

  const first = await inject('POST', `/api/v1/podcasts/${showA}/subscribe`, alice.token);
  assert.equal(first.statusCode, 200, first.body);
  assert.deepEqual(first.json(), { subscribed: true, showId: showA });
  const again = await inject('POST', `/api/v1/podcasts/${showA}/subscribe`, alice.token);
  assert.equal(again.statusCode, 200, again.body);

  const list = await inject('GET', '/api/v1/podcasts/subscriptions', alice.token);
  const shows = (list.json() as { shows: Array<{ id: string; episodeCount: number; subscribedAt: string }> }).shows;
  assert.equal(shows.length, 1);
  assert.equal(shows[0].id, showA);
  assert.equal(shows[0].episodeCount, 2);
  assert.ok(shows[0].subscribedAt);

  const bobs = await inject('GET', '/api/v1/podcasts/subscriptions', bob.token);
  assert.deepEqual((bobs.json() as { shows: unknown[] }).shows, []);

  const missing = await inject('POST', '/api/v1/podcasts/no-such-show/subscribe', alice.token);
  assert.equal(missing.statusCode, 404);
});

withDb('unsubscribe removes only the current user\'s subscription', async () => {
  await inject('POST', `/api/v1/podcasts/${showB}/subscribe`, bob.token);
  const res = await inject('DELETE', `/api/v1/podcasts/${showA}/subscribe`, alice.token);
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json(), { subscribed: false, showId: showA });
  const list = await inject('GET', '/api/v1/podcasts/subscriptions', alice.token);
  assert.deepEqual((list.json() as { shows: unknown[] }).shows, []);
  const bobs = await inject('GET', '/api/v1/podcasts/subscriptions', bob.token);
  assert.deepEqual((bobs.json() as { shows: Array<{ id: string }> }).shows.map((s) => s.id), [showB]);
});

withDb('play echoes a valid rate and returns the real attached track', async () => {
  const res = await inject('GET', `/api/v1/podcasts/${showA}/episodes/${playableEpisode}/play?playbackRate=1.5`, alice.token);
  assert.equal(res.statusCode, 200, res.body);
  const data = res.json() as {
    episode: { id: string; showId: string; title: string };
    track: PlayableTrack;
    playbackRate: number;
  };
  assert.equal(data.episode.id, playableEpisode);
  assert.equal(data.episode.showId, showA);
  assert.equal(data.track.id, attachedTrackId);
  assert.equal(data.track.streamUrl, realStreamUrl);
  assert.equal(data.track.duration, 180);
  assert.equal(data.playbackRate, 1.5);

  const noRate = await inject('GET', `/api/v1/podcasts/${showA}/episodes/${playableEpisode}/play`, alice.token);
  assert.equal(noRate.statusCode, 200, noRate.body);
  assert.equal((noRate.json() as { playbackRate: number }).playbackRate, DEFAULT_PLAYBACK_RATE);
});

withDb('play rejects invalid rates and never invents a stream for a trackless episode', async () => {
  const bad = await inject('GET', `/api/v1/podcasts/${showA}/episodes/${playableEpisode}/play?playbackRate=3`, alice.token);
  assert.equal(bad.statusCode, 400);
  assert.equal('track' in (bad.json() as object), false);

  const silent = await inject('GET', `/api/v1/podcasts/${showA}/episodes/${silentEpisode}/play`, alice.token);
  assert.equal(silent.statusCode, 409, silent.body);
  const body = silent.json() as Record<string, unknown>;
  assert.equal('track' in body, false);
  assert.ok(!JSON.stringify(body).includes('example.invalid'));

  const wrongShow = await inject('GET', `/api/v1/podcasts/${showB}/episodes/${playableEpisode}/play`, alice.token);
  assert.equal(wrongShow.statusCode, 404);
  const missing = await inject('GET', `/api/v1/podcasts/${showA}/episodes/no-such-episode/play`, alice.token);
  assert.equal(missing.statusCode, 404);
});
