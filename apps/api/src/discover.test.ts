import { test } from 'node:test';
import assert from 'node:assert/strict';
import fastify from 'fastify';
import { registerDiscoverRoutes, searchJioSaavn, searchDeezer, pickStreamCandidates } from './discover';

test('registerDiscoverRoutes registers /api/v1/discover/search and requires q', async () => {
  const app = fastify();
  await registerDiscoverRoutes(app);

  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/discover/search',
  });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /پارامتر q لازم است/);
});

test('registerDiscoverRoutes accepts q parameter', async () => {
  const app = fastify();
  await registerDiscoverRoutes(app);

  // We mock or test that calling with empty results returns an items array
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/discover/search?q=test_query_nonexistent',
  });
  assert.equal(res.statusCode, 200);
  const data = res.json();
  assert.ok(Array.isArray(data.items));

  // Direct searches handle empty or failed fetch safely without throwing
  const saavnResults = await searchJioSaavn('nonexistent_track_for_unit_test_only');
  assert.ok(Array.isArray(saavnResults));
  const deezerResults = await searchDeezer('nonexistent_track_for_unit_test_only');
  assert.ok(Array.isArray(deezerResults));
});

test('POST /api/v1/discover/import rejects unauthenticated requests', async () => {
  const app = fastify();
  await registerDiscoverRoutes(app);

  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/discover/import',
    payload: { title: 'T', artist: 'A', streamUrl: 'https://cdn.test/1.mp3' },
  });
  assert.equal(res.statusCode, 401);
});

test('pickStreamCandidates keeps absolute URLs in order and drops the rest', () => {
  // The fallback used to stop at the first truthy value, so a relative or empty
  // string from one scraper hid a working SoundCloud URL behind it.
  assert.deepEqual(
    pickStreamCandidates('/relative/path.mp3', '', 'http://cdn.test/sc.m4a', undefined),
    ['http://cdn.test/sc.m4a'],
  );
  assert.deepEqual(
    pickStreamCandidates('https://persian.test/a.mp3', 'https://saavn.test/b.mp3', 'https://sc.test/c.m3u8'),
    ['https://persian.test/a.mp3', 'https://saavn.test/b.mp3', 'https://sc.test/c.m3u8'],
  );
  assert.deepEqual(pickStreamCandidates('  https://cdn.test/x.mp3  '), ['https://cdn.test/x.mp3']);
  // Duplicates are dropped so one source is never probed twice.
  assert.deepEqual(pickStreamCandidates('https://a.test/1', 'https://a.test/1'), ['https://a.test/1']);
  assert.deepEqual(pickStreamCandidates(null, undefined, ''), []);
  assert.deepEqual(pickStreamCandidates('ftp://a.test/1', '//a.test/2'), []);
});
