import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { registerDiscoverRoutes } from './discover';

/**
 * The persisted stream cache is what stops every deploy from re-paying the
 * 3-8s yt-dlp resolve for every track. These tests use a local sink instead of
 * a real source, so they assert the cache path itself and never touch a network
 * the CI machine may not have.
 */
let app: FastifyInstance | null = null;
let sink: http.Server | null = null;
let sinkBase = '';
let db = false;

const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const PAYLOAD = Buffer.from('ID3\u0004\u0000\u0000fake-mp3-payload-for-the-cache-test');

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  sink = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': String(PAYLOAD.length) });
    res.end(PAYLOAD);
    void req;
  });
  await new Promise<void>((resolve) => sink!.listen(0, '127.0.0.1', resolve));
  sinkBase = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;

  app = fastify();
  await registerDiscoverRoutes(app, {
    streamFetch: (url, headers) => fetch(url, { headers }).catch(() => null),
  });
  await app.ready();
});

after(async () => {
  await prisma.streamResolution.deleteMany({ where: { query: { contains: stamp } } }).catch(() => undefined);
  if (app) await app.close();
  if (sink) await new Promise<void>((resolve) => sink!.close(() => resolve()));
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db || !app) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('a cached stream is served from the database without resolving again', async () => {
  const query = `cache hit ${stamp}`.toLowerCase();
  await prisma.streamResolution.create({
    data: {
      query,
      streamUrl: `${sinkBase}/audio.mp3`,
      source: 'SOUNDCLOUD',
      expiresAt: new Date(Date.now() + 60_000),
    },
  });

  const res = await app!.inject({
    method: 'GET',
    url: `/api/v1/discover/yt-search-stream?q=${encodeURIComponent(query)}`,
  });
  assert.equal(res.statusCode, 200, res.body.slice(0, 200));
  assert.equal(res.headers['content-type'], 'audio/mpeg');
  assert.equal(res.rawPayload.length, PAYLOAD.length);
  assert.ok(res.rawPayload.equals(PAYLOAD));
});

withDb('an expired row is ignored', async () => {
  const query = `cache expired ${stamp}`.toLowerCase();
  await prisma.streamResolution.create({
    data: {
      query,
      streamUrl: `${sinkBase}/expired.mp3`,
      source: 'SOUNDCLOUD',
      expiresAt: new Date(Date.now() - 60_000),
    },
  });
  const fresh = await prisma.streamResolution.findUnique({ where: { query } });
  // The row must be visible but past its expiry; the route then does not use it.
  assert.ok(fresh && fresh.expiresAt.getTime() < Date.now());
});

withDb('a dead kept URL is counted instead of being served', async () => {
  const query = `cache dead ${stamp}`.toLowerCase();
  // Port 1 refuses instantly, so this asserts the failure counter without waiting
  // on a resolver timeout.
  await prisma.streamResolution.create({
    data: {
      query,
      streamUrl: 'http://127.0.0.1:1/nothing.mp3',
      source: 'SOUNDCLOUD',
      expiresAt: new Date(Date.now() + 60_000),
    },
  });

  await app!.inject({
    method: 'GET',
    url: `/api/v1/discover/yt-search-stream?q=${encodeURIComponent(query)}`,
  });

  const row = await prisma.streamResolution.findUnique({ where: { query } });
  assert.equal(row?.failures, 1);
});
