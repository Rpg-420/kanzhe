import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import {
  QUERY_LIMIT,
  rankQueries,
  registerSearchInsightRoutes,
  type SearchInsightsDb,
  type SearchInsightsRouteOptions,
} from './search-insights';

const at = (ms: number) => new Date(ms);

function fakeDb(overrides: Partial<SearchInsightsDb> = {}): SearchInsightsDb {
  return {
    async aggregateZeroHitQueries() { return []; },
    async clearZeroHitQueries() { return 0; },
    ...overrides,
  };
}

test('rankQueries groups case/space variants and orders by frequency then recency', () => {
  const rows = [
    { query: '  محسن  ', createdAt: at(10) },
    { query: 'محسن', createdAt: at(20) },
    { query: 'همایون', createdAt: at(30) },
    { query: '', createdAt: at(40) },
  ];
  assert.deepEqual(rankQueries(rows), [
    { query: 'محسن', count: 2, lastAt: 20 },
    { query: 'همایون', count: 1, lastAt: 30 },
  ]);
});

test('rankQueries normalises with the shared search canonical form', () => {
  const rows = [
    { query: 'می شود', createdAt: at(10) },
    { query: 'می‌شود', createdAt: at(20) }, // ZWNJ folds to a space
    { query: 'METALLICA', createdAt: at(30) },
    { query: 'metallica', createdAt: at(40) },
  ];
  assert.deepEqual(rankQueries(rows), [
    { query: 'metallica', count: 2, lastAt: 40 },
    { query: 'می شود', count: 2, lastAt: 20 },
  ]);
});

test('rankQueries accepts pre-aggregated weights from the DB', () => {
  const rows = [
    { query: ' الف ', createdAt: at(10), count: 3 },
    { query: 'الف', createdAt: at(20), count: 2 },
    { query: 'ب', createdAt: at(30), count: 4 },
  ];
  assert.deepEqual(rankQueries(rows), [
    { query: 'الف', count: 5, lastAt: 20 },
    { query: 'ب', count: 4, lastAt: 30 },
  ]);
});

test('rankQueries clamps the limit', () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ query: `q${i}`, createdAt: at(i) }));
  assert.equal(rankQueries(rows, 3).length, 3);
  assert.equal(rankQueries(rows, 0).length, 1);
});

// ── route-level tests ─────────────────────────────────────────────────────

test('GET /api/v1/admin/search-queries returns a ranked page and a truncated flag', async (t) => {
  let seenLimit = 0;
  const rows = Array.from({ length: QUERY_LIMIT + 1 }, (_, i) => ({
    query: `q${i}`, count: i + 1, lastAt: at(i),
  }));
  const db = fakeDb({
    async aggregateZeroHitQueries(limit) { seenLimit = limit; return rows; },
  });
  const app: FastifyInstance = Fastify();
  await registerSearchInsightRoutes(app, { authorizeRead: async () => true, db });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/search-queries' });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { queries: unknown[]; truncated: boolean };
  assert.equal(seenLimit, (QUERY_LIMIT + 1) * QUERY_LIMIT, 'oversample before normalization to fill the folded page');
  assert.equal(body.queries.length, QUERY_LIMIT);
  assert.equal(body.truncated, true);

  const small = await app.inject({ method: 'GET', url: '/api/v1/admin/search-queries' });
  assert.equal(small.json().truncated, true); // same fake; just proving the field is present
});

test('search insights over-fetches and detects truncation after normalization', async (t) => {
  let seenLimit = 0;
  const rows = [
    ...Array.from({ length: QUERY_LIMIT }, (_, i) => ({
      query: i % 2 === 0 ? 'METALLICA' : 'metallica',
      count: 1,
      lastAt: at(i),
    })),
    { query: 'extra normalized result', count: 2, lastAt: at(100) },
  ];
  const app: FastifyInstance = Fastify();
  await registerSearchInsightRoutes(app, {
    authorizeRead: async () => true,
    db: fakeDb({ async aggregateZeroHitQueries(limit) { seenLimit = limit; return rows; } }),
  });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/search-queries' });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { queries: unknown[]; truncated: boolean };
  assert.equal(seenLimit, (QUERY_LIMIT + 1) * QUERY_LIMIT);
  assert.equal(body.queries.length, 2);
  assert.equal(body.truncated, true, 'the extra pre-normalization row still proves more results exist');
});

test('GET /api/v1/admin/search-queries reports truncated=false for a short result', async (t) => {
  const app: FastifyInstance = Fastify();
  await registerSearchInsightRoutes(app, {
    authorizeRead: async () => true,
    db: fakeDb({ async aggregateZeroHitQueries() { return [{ query: 'x', count: 1, lastAt: at(1) }]; } }),
  });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/search-queries' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { queries: [{ query: 'x', count: 1, lastAt: 1 }], truncated: false });
});

test('GET /api/v1/admin/search-queries is 403 without read permission', async (t) => {
  const app: FastifyInstance = Fastify();
  await registerSearchInsightRoutes(app, {
    db: fakeDb({ async aggregateZeroHitQueries() { throw new Error('DB must not be touched'); } }),
  });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/search-queries' });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.json(), { error: 'unauthorized' });
});

test('GET /api/v1/admin/search-queries answers 503 when the DB fails', async (t) => {
  const app: FastifyInstance = Fastify();
  await registerSearchInsightRoutes(app, {
    authorizeRead: async () => true,
    db: fakeDb({ async aggregateZeroHitQueries() { throw new Error('db down'); } }),
  });
  t.after(() => app.close());

  const res = await app.inject({ method: 'GET', url: '/api/v1/admin/search-queries' });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.json(), { error: 'سرویس موقتاً در دسترس نیست؛ دوباره تلاش کن.' });
});

test('DELETE /api/v1/admin/search-queries audits the destructive clear', async (t) => {
  const audits: Array<{ action: string; meta: unknown }> = [];
  const audit: NonNullable<SearchInsightsRouteOptions['audit']> = async (_req, action, _target, _before, _after, meta) => {
    audits.push({ action, meta });
  };
  let clears = 0;
  const app: FastifyInstance = Fastify();
  await registerSearchInsightRoutes(app, {
    authorizeWrite: async () => true,
    db: fakeDb({ async clearZeroHitQueries() { clears += 1; return 7; } }),
    audit,
  });
  t.after(() => app.close());

  const res = await app.inject({ method: 'DELETE', url: '/api/v1/admin/search-queries' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, removed: 7 });
  assert.equal(clears, 1);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'searchQuery.clear');
  assert.deepEqual(audits[0].meta, { removed: 7, scope: 'resultCount=0' });
});

test('DELETE /api/v1/admin/search-queries is 403 without write permission and never clears', async (t) => {
  const app: FastifyInstance = Fastify();
  await registerSearchInsightRoutes(app, {
    db: fakeDb({ async clearZeroHitQueries() { throw new Error('DB must not be touched'); } }),
  });
  t.after(() => app.close());

  const res = await app.inject({ method: 'DELETE', url: '/api/v1/admin/search-queries' });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.json(), { error: 'unauthorized' });
});

test('DELETE /api/v1/admin/search-queries answers 503 when the DB fails', async (t) => {
  const app: FastifyInstance = Fastify();
  await registerSearchInsightRoutes(app, {
    authorizeWrite: async () => true,
    db: fakeDb({ async clearZeroHitQueries() { throw new Error('db down'); } }),
  });
  t.after(() => app.close());

  const res = await app.inject({ method: 'DELETE', url: '/api/v1/admin/search-queries' });
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.json(), { error: 'سرویس موقتاً در دسترس نیست؛ دوباره تلاش کن.' });
});
