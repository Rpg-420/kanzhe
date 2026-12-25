import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApiClient, resolveApiBase } from './api-client';

/** A fetch stub that records requests and replays a canned response. */
function stubFetch(reply: { status?: number; body?: string } = {}, capture: { url?: string; init?: RequestInit } = {}) {
  return (async (input: string | URL, init?: RequestInit) => {
    capture.url = String(input);
    capture.init = init;
    return new Response(reply.body ?? null, {
      status: reply.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

test('resolveApiBase prefers the env value, then same-origin in production', () => {
  assert.equal(resolveApiBase('https://kanzhe.example/', 'development'), 'https://kanzhe.example');
  assert.equal(resolveApiBase('  ', 'production'), '');
  assert.equal(resolveApiBase(undefined, 'production'), '');
  assert.equal(resolveApiBase(undefined, 'development'), 'http://localhost:4001');
});

test('paths are prefixed once and query values are skipped when absent', () => {
  const capture: { url?: string } = {};
  const api = createApiClient({ baseUrl: 'http://api.test', fetchImpl: stubFetch({ body: '{"tracks":[]}' }, capture) });
  return api.tracks(['a', 'b']).then(() => {
    assert.equal(capture.url, 'http://api.test/api/v1/tracks?ids=a%2Cb');
    return api.get<{ ok: boolean }>('/health', { deep: undefined, page: 2 }).then(() => {
      assert.equal(capture.url, 'http://api.test/api/v1/health?page=2');
    });
  });
});

test('the bearer token, content type and body come from the client', async () => {
  const capture: { init?: RequestInit } = {};
  const api = createApiClient({
    baseUrl: 'http://api.test',
    getToken: () => 'tok123',
    fetchImpl: stubFetch({ body: '{"ok":true}' }, capture),
  });
  const result = await api.post<{ ok: boolean }>('/likes', { trackId: 't1' });
  const headers = capture.init?.headers as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer tok123');
  assert.equal(headers['Content-Type'], 'application/json');
  assert.equal(capture.init?.body, JSON.stringify({ trackId: 't1' }));
  assert.deepEqual(result.data, { ok: true });
  assert.equal(result.ok, true);
});

test('a JSON error body becomes the message, anything else is the status', async () => {
  const withBody = createApiClient({ baseUrl: '', fetchImpl: stubFetch({ status: 403, body: '{"error":"این ترک برای شما نیست"}' }) });
  assert.equal((await withBody.del('/tracks/1')).error, 'این ترک برای شما نیست');

  const empty = createApiClient({ baseUrl: '', fetchImpl: stubFetch({ status: 500 }) });
  assert.equal((await empty.get('/tracks')).error, 'HTTP 500');
});

test('network failures and unusable bodies never throw', async () => {
  const offline = createApiClient({
    baseUrl: '',
    fetchImpl: (async () => { throw new TypeError('failed to fetch'); }) as typeof fetch,
  });
  const gone = await offline.get('/rails');
  assert.equal(gone.ok, false);
  assert.equal(gone.status, 0);
  assert.equal(gone.data, null);

  const garbage = createApiClient({ baseUrl: '', fetchImpl: stubFetch({ body: '<html>not json</html>' }) });
  const result = await garbage.get<{ tracks: unknown[] }>('/tracks');
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Invalid JSON response');
  assert.equal(result.data, null);

  // Headers arrived, then the connection died mid-body: text() rejects.
  const dropped = createApiClient({
    baseUrl: '',
    fetchImpl: (async () => ({ ok: true, status: 200, text: () => Promise.reject(new TypeError('terminated')) })) as unknown as typeof fetch,
  });
  const cut = await dropped.get('/rails');
  assert.equal(cut.ok, false);
  assert.equal(cut.status, 0);
  assert.equal(cut.data, null);
});

test('same-origin clients keep relative /api/v1 URLs', async () => {
  const capture: { url?: string } = {};
  const api = createApiClient({ baseUrl: '', fetchImpl: stubFetch({ body: '{}' }, capture) });
  await api.health();
  assert.equal(capture.url, '/api/v1/health');
});
