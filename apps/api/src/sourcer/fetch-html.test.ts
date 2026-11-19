import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UnsafeUrlError } from '../lib/url-guard';
import { fetchHtml, type FetchLike } from './fetch-html';

/** Minimal Response stand-in — only the fields fetchHtml reads. */
function res(status: number, opts: { location?: string; text?: string } = {}): Response {
  const ok = status >= 200 && status < 300;
  return {
    status,
    ok,
    headers: { get: (k: string) => (k.toLowerCase() === 'location' ? opts.location ?? null : null) },
    body: null,
    text: async () => opts.text ?? '',
  } as unknown as Response;
}

test('fetchHtml returns page text on 200', async () => {
  const f: FetchLike = async () => res(200, { text: '<html>hi</html>' });
  assert.equal(await fetchHtml('https://pub.test/page', f), '<html>hi</html>');
});

test('fetchHtml returns null for a non-ok status', async () => {
  const f: FetchLike = async () => res(404);
  assert.equal(await fetchHtml('https://pub.test/x', f), null);
});

test('fetchHtml follows a redirect and re-requests the resolved hop', async () => {
  const seen: string[] = [];
  const f: FetchLike = async (url) => {
    seen.push(url);
    if (url === 'https://pub.test/a') return res(302, { location: '/b' });
    return res(200, { text: 'final' });
  };
  assert.equal(await fetchHtml('https://pub.test/a', f), 'final');
  assert.deepEqual(seen, ['https://pub.test/a', 'https://pub.test/b']);
});

test('fetchHtml returns null when a guard rejects a redirected hop (SSRF), not throwing', async () => {
  const f: FetchLike = async (url) => {
    if (url.startsWith('http://127.0.0.1')) throw new UnsafeUrlError('ip is not publicly routable');
    return res(302, { location: 'http://127.0.0.1:6379/' });
  };
  assert.equal(await fetchHtml('https://pub.test/a', f), null);
});

test('fetchHtml gives up after too many redirects', async () => {
  let n = 0;
  const f: FetchLike = async () => {
    n += 1;
    return res(301, { location: `https://pub.test/${n}` });
  };
  assert.equal(await fetchHtml('https://pub.test/a', f), null);
  assert.ok(n >= 6, 'should have stopped at the redirect ceiling');
});
