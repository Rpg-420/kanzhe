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

test('the crawler sends the operator session cookie when one is configured', async () => {
  // A Cloudflare-gated source only answers a browser session. The operator passes
  // the challenge as a human and supplies the cookies; this test pins that the
  // crawler actually sends them (and sends nothing when unset).
  const seen: Array<Record<string, string>> = [];
  const fetchOk: FetchLike = async (_url, init) => {
    seen.push(init.headers);
    return res(200, { text: '<html>ok</html>' });
  };

  const previous = process.env.KANZHE_IMPORT_COOKIE;
  try {
    delete process.env.KANZHE_IMPORT_COOKIE;
    await fetchHtml('https://pub.test/page', fetchOk);
    assert.equal(seen[0]?.Cookie, undefined, 'no cookie header without configuration');

    process.env.KANZHE_IMPORT_COOKIE = 'cf_clearance=abc; rj_session=xyz';
    await fetchHtml('https://pub.test/page', fetchOk);
    assert.equal(seen[1]?.Cookie, 'cf_clearance=abc; rj_session=xyz');
  } finally {
    if (previous === undefined) delete process.env.KANZHE_IMPORT_COOKIE;
    else process.env.KANZHE_IMPORT_COOKIE = previous;
  }
});

test('an operator session can also override the User-Agent it was issued to', async () => {
  // cf_clearance is bound to the UA that earned it; sending the cookie with our
  // default crawler UA would be rejected.
  const seen: Array<Record<string, string>> = [];
  const fetchOk: FetchLike = async (_url, init) => {
    seen.push(init.headers);
    return res(200, { text: '<html>ok</html>' });
  };
  const previous = process.env.KANZHE_IMPORT_USER_AGENT;
  try {
    process.env.KANZHE_IMPORT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0';
    await fetchHtml('https://play.test/', fetchOk);
    assert.equal(seen[0]?.['User-Agent'], 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0');
  } finally {
    if (previous === undefined) delete process.env.KANZHE_IMPORT_USER_AGENT;
    else process.env.KANZHE_IMPORT_USER_AGENT = previous;
  }
});

test('the operator cookie is sent on same-origin hops but never forwarded cross-origin', async () => {
  const seen: Array<{ url: string; cookie: string | undefined }> = [];
  const fetchOk: FetchLike = async (url, init) => {
    seen.push({ url, cookie: init.headers.Cookie });
    if (url === 'https://pub.test/start') return res(302, { location: '/same' });
    if (url === 'https://pub.test/same') return res(302, { location: 'https://evil.test/steal' });
    return res(200, { text: 'ok' });
  };
  const previous = process.env.KANZHE_IMPORT_COOKIE;
  try {
    process.env.KANZHE_IMPORT_COOKIE = 'cf_clearance=secret';
    await fetchHtml('https://pub.test/start', fetchOk);
    assert.deepEqual(seen.map((s) => s.url), [
      'https://pub.test/start',
      'https://pub.test/same',
      'https://evil.test/steal',
    ]);
    assert.equal(seen[0]?.cookie, 'cf_clearance=secret');
    assert.equal(seen[1]?.cookie, 'cf_clearance=secret', 'same-origin hop keeps the cookie');
    assert.equal(seen[2]?.cookie, undefined, 'cross-origin hop must not receive the cookie');
  } finally {
    if (previous === undefined) delete process.env.KANZHE_IMPORT_COOKIE;
    else process.env.KANZHE_IMPORT_COOKIE = previous;
  }
});
