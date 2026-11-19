import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';
import { createSession } from './auth';
import {
  apiSignature,
  signParams,
  authUrl,
  flushScrobbles,
  MAX_SCROBBLE_ATTEMPTS,
  lastfmConfigured,
} from './lastfm';

/**
 * Last.fm has no sandbox, so every network call is injected: a fake `fetch`
 * returns exactly the payload the worker would have to parse. No mocking
 * library, no sockets. The DB-backed cases are skipped (explicitly) without
 * `DATABASE_URL`, like http.test.ts.
 */
const SECRET = 'test-shared-secret';
const KEY = 'test-api-key';

function withConfig<T>(fn: () => Promise<T> | T): Promise<T> {
  const prevKey = process.env.LASTFM_API_KEY;
  const prevSecret = process.env.LASTFM_SHARED_SECRET;
  process.env.LASTFM_API_KEY = KEY;
  process.env.LASTFM_SHARED_SECRET = SECRET;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevKey === undefined) delete process.env.LASTFM_API_KEY;
      else process.env.LASTFM_API_KEY = prevKey;
      if (prevSecret === undefined) delete process.env.LASTFM_SHARED_SECRET;
      else process.env.LASTFM_SHARED_SECRET = prevSecret;
    });
}

function withoutConfig<T>(fn: () => Promise<T> | T): Promise<T> {
  const prevKey = process.env.LASTFM_API_KEY;
  const prevSecret = process.env.LASTFM_SHARED_SECRET;
  delete process.env.LASTFM_API_KEY;
  delete process.env.LASTFM_SHARED_SECRET;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevKey !== undefined) process.env.LASTFM_API_KEY = prevKey;
      if (prevSecret !== undefined) process.env.LASTFM_SHARED_SECRET = prevSecret;
    });
}

const md5 = (text: string) => crypto.createHash('md5').update(text, 'utf8').digest('hex');

/** A `fetch` that records the last request and answers with one canned JSON body. */
function fakeFetch(payload: unknown, status = 200) {
  const calls: Array<{ url: string; body: string }> = [];
  const impl = async (url: string, init?: RequestInit) => {
    calls.push({ url, body: String(init?.body ?? '') });
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  };
  return { impl, calls };
}

const params = (body: string) => Object.fromEntries(new URLSearchParams(body));

// ── pure: signature ─────────────────────────────────────────────────────────
test('apiSignature is md5 of name-sorted params + secret, ignoring format', () => {
  const expected = md5(`api_key${KEY}` + `method${'auth.getToken'}` + SECRET);
  assert.equal(apiSignature({ method: 'auth.getToken', api_key: KEY }, SECRET), expected);
  // `format` is transport-only: adding it must not change the signature.
  assert.equal(apiSignature({ format: 'json', method: 'auth.getToken', api_key: KEY }, SECRET), expected);
});

test('signParams adds api_sig and format=json without signing format itself', () => {
  const signed = signParams({ method: 'auth.getSession', api_key: KEY, token: 'tok' }, SECRET);
  assert.equal(signed.format, 'json');
  assert.equal(signed.api_sig, apiSignature({ method: 'auth.getSession', api_key: KEY, token: 'tok' }, SECRET));
  const withoutFormat = { ...signed };
  delete withoutFormat.api_sig;
  delete withoutFormat.format;
  assert.equal(signed.api_sig, apiSignature(withoutFormat as Record<string, string>, SECRET));
});

test('authUrl carries the api key and the request token', () => {
  return withConfig(() => {
    const url = new URL(authUrl('tok'));
    assert.equal(url.origin + url.pathname, 'https://www.last.fm/api/auth/');
    assert.equal(url.searchParams.get('api_key'), KEY);
    assert.equal(url.searchParams.get('token'), 'tok');
  });
});

// ── pure: not configured is a silent no-op ───────────────────────────────────
test('flushScrobbles is a silent no-op when the server has no credentials', async () => {
  await withoutConfig(async () => {
    assert.equal(lastfmConfigured(), false);
    let called = false;
    const sent = await flushScrobbles(10, async () => {
      called = true;
      return new Response('{}');
    });
    assert.equal(sent, 0);
    assert.equal(called, false); // never touched the network
  });
});

// ── DB-backed: the worker ────────────────────────────────────────────────────
let app: FastifyInstance | null = null;
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const created = { users: [] as string[], tracks: [] as string[] };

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
});

after(async () => {
  if (!db) return;
  await prisma.user.deleteMany({ where: { id: { in: created.users } } }).catch(() => undefined);
  await prisma.track.deleteMany({ where: { id: { in: created.tracks } } }).catch(() => undefined);
  if (app) await app.close();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db) return t.skip('needs DATABASE_URL');
    await fn();
  });

/** A listener + one track + an enabled link, ready to scrobble. */
async function fixture(label: string) {
  const user = await prisma.user.create({
    data: { email: `lastfm-${label}-${stamp}@jamiomusic.test`, displayName: label, passwordHash: 'x:y' },
    select: { id: true },
  });
  created.users.push(user.id);
  const track = await prisma.track.create({
    data: {
      slug: `lastfm-${label}-${stamp}`,
      title: `آهنگ ${label}`,
      artistName: 'شهره',
      streamUrl: 'https://example.test/a.mp3',
      duration: 210,
      albumTitle: 'آلبوم',
    },
    select: { id: true },
  });
  created.tracks.push(track.id);
  await prisma.lastfmLink.create({ data: { userId: user.id, username: label, sessionKey: `sk-${label}` } });
  const scrobble = await prisma.scrobble.create({
    data: { userId: user.id, trackId: track.id, playedAt: new Date(), status: 'pending', nextAttemptAt: new Date() },
    select: { id: true },
  });
  return { userId: user.id, trackId: track.id, scrobbleId: scrobble.id };
}

withDb('flushScrobbles marks a row sent and signs the request with api_sig', async () => {
  const { scrobbleId } = await fixture('ok');
  const fake = fakeFetch({ scrobbles: { scrobble: { track: { '#text': 'x' } }, '@attr': { accepted: 1, ignored: 0 } } });
  const sent = await withConfig(() => flushScrobbles(25, fake.impl));
  assert.equal(sent, 1);

  const row = await prisma.scrobble.findUniqueOrThrow({ where: { id: scrobbleId } });
  assert.equal(row.status, 'sent');
  assert.equal(row.attempts, 1);
  assert.equal(row.nextAttemptAt, null);
  assert.equal(row.lastError, null);

  assert.equal(fake.calls.length, 1);
  assert.match(fake.calls[0]!.url, /ws\.audioscrobbler\.com\/2\.0\//);
  const body = params(fake.calls[0]!.body);
  assert.equal(body.method, 'track.scrobble');
  assert.equal(body.sk, 'sk-ok');
  assert.equal(body.format, 'json');
  assert.ok(body.timestamp && /^\d+$/.test(body.timestamp));
  // The signature covers the exact body we sent, minus api_sig/format.
  const unsigned = { ...body };
  delete unsigned.api_sig;
  assert.equal(body.api_sig, apiSignature(unsigned as Record<string, string>, SECRET));
});

withDb('flushScrobbles backs off on failure and dead-letters at the attempt cap', async () => {
  const { scrobbleId } = await fixture('fail');
  const failing = fakeFetch({ error: 11, message: 'Service Offline' }, 403);
  await withConfig(async () => {
    for (let attempt = 1; attempt <= MAX_SCROBBLE_ATTEMPTS; attempt += 1) {
      const sent = await flushScrobbles(25, failing.impl);
      assert.equal(sent, 0);
      const row = await prisma.scrobble.findUniqueOrThrow({ where: { id: scrobbleId } });
      assert.equal(row.attempts, attempt);
      if (attempt < MAX_SCROBBLE_ATTEMPTS) {
        assert.equal(row.status, 'pending');
        assert.ok(row.nextAttemptAt && row.nextAttemptAt.getTime() > Date.now(), 'a lease/backoff must be set');
        // Simulate the backoff elapsing instead of waiting minutes.
        await prisma.scrobble.update({ where: { id: scrobbleId }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
      } else {
        assert.equal(row.status, 'failed');
        assert.equal(row.nextAttemptAt, null);
      }
      assert.match(row.lastError ?? '', /last\.fm error 11/);
    }
  });
  // A dead-lettered row is never picked up again, even when due.
  const sentAgain = await withConfig(() => flushScrobbles(25, failing.impl));
  assert.equal(sentAgain, 0);
});

withDb('flushScrobbles dead-letters an ignored scrobble instead of retrying it', async () => {
  // `ignored: 1` means the payload itself is unacceptable (too short, bad
  // metadata); retrying the identical request only burns API calls.
  const { scrobbleId } = await fixture('ignored');
  const fake = fakeFetch({ scrobbles: { scrobble: { ignoredMessage: { code: '1' } }, '@attr': { accepted: 0, ignored: 1 } } });
  await withConfig(() => flushScrobbles(25, fake.impl));
  const row = await prisma.scrobble.findUniqueOrThrow({ where: { id: scrobbleId } });
  assert.equal(row.status, 'failed');
  assert.equal(row.attempts, 1);
  assert.equal(row.nextAttemptAt, null);
  assert.match(row.lastError ?? '', /ignored by Last\.fm/);
  // A dead-lettered row is never picked up again, so no second call is spent.
  assert.equal(await withConfig(() => flushScrobbles(25, fake.impl)), 0);
  assert.equal(fake.calls.length, 1);
});

// ── DB-backed: routes ────────────────────────────────────────────────────────
withDb('a real play enqueues a scrobble only when the link is enabled', async () => {
  const enabled = await fixture('play-on');
  await prisma.scrobble.deleteMany({ where: { userId: enabled.userId } });
  const disabled = await fixture('play-off');
  await prisma.scrobble.deleteMany({ where: { userId: disabled.userId } });
  await prisma.lastfmLink.update({ where: { userId: disabled.userId }, data: { enabled: false } });

  const play = async (userId: string, trackId: string) => {
    const { token } = await createSession(userId);
    const res = await app!.inject({
      method: 'POST',
      url: `/api/v1/tracks/${trackId}/plays`,
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    assert.equal(res.statusCode, 200, res.body);
  };

  const queued = async (userId: string) => {
    // The enqueue is deliberately fire-and-forget, so give it a moment.
    for (let i = 0; i < 40; i += 1) {
      const rows = await prisma.scrobble.findMany({ where: { userId } });
      if (rows.length > 0) return rows;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return [];
  };

  await withConfig(async () => {
    await play(enabled.userId, enabled.trackId);
    const rows = await queued(enabled.userId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.status, 'pending');
  });

  // Same play, link switched off: the response still succeeds and nothing queues.
  await withConfig(() => play(disabled.userId, disabled.trackId));
  await new Promise((resolve) => setTimeout(resolve, 200)); // let a wrong enqueue land
  assert.equal((await prisma.scrobble.findMany({ where: { userId: disabled.userId } })).length, 0);
});

withDb('POST /me/lastfm/start answers 503 with a clear message when unconfigured', async () => {
  await withoutConfig(async () => {
    const register = await app!.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: `lastfm-route-${stamp}@jamiomusic.test`, password: 'Passw0rd!test', displayName: 'route' },
    });
    assert.equal(register.statusCode, 200, register.body);
    const { token, user } = register.json() as { token: string; user: { id: string } };
    created.users.push(user.id);

    const res = await app!.inject({
      method: 'POST',
      url: '/api/v1/me/lastfm/start',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 503);
    assert.match((res.json() as { error: string }).error, /not configured/i);

    const status = await app!.inject({
      method: 'GET',
      url: '/api/v1/me/lastfm',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(status.statusCode, 200);
    const body = status.json() as Record<string, unknown>;
    assert.equal(body.configured, false);
    assert.equal(body.linked, false);
    assert.deepEqual(body.counts, { pending: 0, sent: 0, failed: 0 });
    assert.ok(!('sessionKey' in body));

    const unlink = await app!.inject({
      method: 'DELETE',
      url: '/api/v1/me/lastfm',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(unlink.statusCode, 404);
  });
});
