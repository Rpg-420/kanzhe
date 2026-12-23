import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { buildApp } from './server';

/**
 * HTTP-level tests for variant routing on the stream gateway:
 *   GET /api/v1/stream/:trackId/variant/:variantId   (path-based, CDN-safe)
 *   GET /api/v1/stream/:trackId?variant=:variantId   (legacy query form)
 *
 * The free CDN drops query strings, so a `?variant=` URL silently played the
 * default file from the edge. The path form must resolve the same variant row
 * without any query, while the legacy form keeps working for shipped clients.
 *
 * DB-backed like media-routing-route.test.ts and skipped without DATABASE_URL.
 * The variant's URL is a root-relative path that is NOT the local media prefix:
 * the gateway answers 403 "untrusted stream target" for it, which proves the
 * variant row (not the track's default streamUrl, which answers 404 "file
 * missing") was the URL chosen — with no network involved.
 */
let app: FastifyInstance | null = null;
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const TRACK_ID = `sv-track-${stamp}`;
const VARIANT_ID = `sv-variant-${stamp}`;
const SLUG = `sv-${stamp}`;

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
  await prisma.track.create({
    data: {
      id: TRACK_ID,
      slug: SLUG,
      title: 'Variant route test',
      artistName: 'Test',
      streamUrl: '/api/v1/media/definitely-missing-default',
      source: 'LOCAL',
    },
  });
  await prisma.trackVariant.create({
    data: {
      id: VARIANT_ID,
      trackId: TRACK_ID,
      url: '/media/untrusted-relative-variant.mp3',
      bitrate: 192,
      source: 'LOCAL',
    },
  });
});

after(async () => {
  if (!db || !app) return;
  await prisma.trackVariant.deleteMany({ where: { trackId: TRACK_ID } });
  await prisma.track.deleteMany({ where: { id: TRACK_ID } });
  await app.close();
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('the path-based variant route resolves the variant row', async () => {
  const res = await app!.inject({ method: 'GET', url: `/api/v1/stream/${TRACK_ID}/variant/${VARIANT_ID}` });
  assert.equal(res.statusCode, 403, res.body);
  assert.equal((res.json() as { error: string }).error, 'untrusted stream target');
});

withDb('the legacy ?variant= query still resolves the same row', async () => {
  const res = await app!.inject({ method: 'GET', url: `/api/v1/stream/${TRACK_ID}?variant=${VARIANT_ID}` });
  assert.equal(res.statusCode, 403, res.body);
  assert.equal((res.json() as { error: string }).error, 'untrusted stream target');
});

withDb('without a variant the track default streamUrl is used', async () => {
  const res = await app!.inject({ method: 'GET', url: `/api/v1/stream/${TRACK_ID}` });
  assert.equal(res.statusCode, 404, res.body);
  assert.equal((res.json() as { error: string }).error, 'file missing');
});

withDb('an unknown variant answers 404 variant not found on both routes', async () => {
  for (const url of [
    `/api/v1/stream/${TRACK_ID}/variant/no-such-variant`,
    `/api/v1/stream/${TRACK_ID}?variant=no-such-variant`,
  ]) {
    const res = await app!.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 404, `${url} → ${res.body}`);
    assert.equal((res.json() as { error: string }).error, 'variant not found');
  }
});

withDb('an unknown track answers 404 on the path-based route', async () => {
  const res = await app!.inject({ method: 'GET', url: '/api/v1/stream/does-not-exist/variant/also-missing' });
  assert.equal(res.statusCode, 404, res.body);
  assert.equal((res.json() as { error: string }).error, 'not found');
});
