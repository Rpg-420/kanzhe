import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { parseSince, clampLimit, registerCatalogLiveRoutes } from './catalog-live';

const NOW = new Date('2026-11-30T12:00:00Z');

test('parseSince accepts ISO and epoch milliseconds', () => {
  assert.equal(parseSince('2026-11-30T11:00:00Z', NOW)?.toISOString(), '2026-11-30T11:00:00.000Z');
  assert.equal(parseSince(String(Date.parse('2026-11-30T11:00:00Z')), NOW)?.toISOString(), '2026-11-30T11:00:00.000Z');
  assert.equal(parseSince('', NOW), null);
  assert.equal(parseSince(undefined, NOW), null);
  assert.equal(parseSince('not-a-date', NOW), null);
});

test('parseSince clamps a future cursor and an ancient one', () => {
  // A client clock ahead of the server must not hide everything published after it.
  assert.equal(parseSince('2027-01-01T00:00:00Z', NOW)?.toISOString(), NOW.toISOString());
  // 90-day floor keeps a stale client from asking for the whole catalogue.
  const ancient = parseSince('2000-01-01T00:00:00Z', NOW)!;
  assert.ok(ancient.getTime() > Date.parse('2026-08-01T00:00:00Z'));
});

test('parseSince does not treat a bare year as epoch milliseconds (1970)', () => {
  const yearOnly = parseSince('2026', NOW);
  assert.ok(yearOnly, 'a bare year is still a usable date');
  assert.ok(yearOnly.getTime() > Date.parse('1971-01-01T00:00:00Z'), 'must not become 1970 epoch');
});

test('clampLimit defaults and caps the page size', () => {
  assert.equal(clampLimit(undefined), 30);
  assert.equal(clampLimit('0'), 30);
  assert.equal(clampLimit('abc'), 30);
  assert.equal(clampLimit('10'), 10);
  assert.equal(clampLimit('5000'), 100);
});

let app: FastifyInstance | null = null;
let db = false;
const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const slugs: string[] = [];

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  app = fastify();
  await registerCatalogLiveRoutes(app);
  await app.ready();
});

after(async () => {
  if (db) {
    await prisma.track.deleteMany({ where: { slug: { in: slugs } } }).catch(() => undefined);
    await prisma.artist.deleteMany({ where: { slug: { contains: stamp } } }).catch(() => undefined);
  }
  if (app) await app.close();
});

test('/whats-new returns tracks added after the cursor', async (t) => {
  if (!db || !app) return t.skip('needs DATABASE_URL');
  const slug = `live-${stamp}`;
  slugs.push(slug);
  const created = await prisma.track.create({
    data: {
      slug,
      title: `Live probe ${stamp}`,
      artistName: `Live artist ${stamp}`,
      streamUrl: 'https://cdn.example/live.mp3',
      duration: 180,
    },
    select: { id: true, createdAt: true },
  });

  const since = new Date(created.createdAt.getTime() - 1000).toISOString();
  const res = await app.inject({ method: 'GET', url: `/api/v1/whats-new?since=${encodeURIComponent(since)}&limit=5` });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { items: Array<{ id: string }>; total: number; since: string };
  assert.ok(body.items.some((i) => i.id === created.id), 'the new track must be in the delta');
  assert.ok(body.total >= 1);
});

test('a future cursor is clamped to now instead of hiding the whole catalogue', async (t) => {
  if (!db || !app) return t.skip('needs DATABASE_URL');
  const before = Date.now();
  const res = await app.inject({ method: 'GET', url: '/api/v1/whats-new?since=2999-01-01T00:00:00Z' });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { since: string; serverTime: string; items: Array<{ createdAt: string }> };
  // Asserting "zero items" would race other test files that create tracks in the
  // same database; what matters is that the cursor was clamped, not honoured.
  assert.ok(Date.parse(body.since) <= Date.parse(body.serverTime));
  assert.ok(Date.parse(body.since) <= Date.now());
  assert.ok(Date.parse(body.since) >= before - 5000);
  for (const item of body.items) {
    assert.ok(Date.parse(item.createdAt) > Date.parse(body.since), 'every item must be newer than the cursor');
  }
});
