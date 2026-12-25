import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkHost, classifyCors, classifyRange } from './check-cdn.mjs';

const H = (pairs) => new Headers(pairs);

test('classifyRange accepts 206 with Content-Range and flags a missing one', () => {
  const ok = classifyRange(206, H({ 'content-range': 'bytes 0-1023/5000', 'accept-ranges': 'bytes', age: '12', vary: 'Origin' }));
  assert.equal(ok.every((c) => c.status === 'ok'), true, JSON.stringify(ok));
  const bad = classifyRange(206, H({ 'accept-ranges': 'bytes' }));
  assert.equal(bad.find((c) => c.check === 'range.contentRange').status, 'fail');
  const notFound = classifyRange(404, H({}));
  assert.equal(notFound.find((c) => c.check === 'range.status').status, 'fail');
});

test('classifyCors passes exact and wildcard origins and fails anything else', () => {
  assert.equal(classifyCors('https://kanzhe.ir', 'https://kanzhe.ir')[0].status, 'ok');
  assert.equal(classifyCors('https://kanzhe.ir', '*')[0].status, 'ok');
  assert.equal(classifyCors('https://kanzhe.ir', 'https://other.example')[0].status, 'fail');
  assert.equal(classifyCors('https://kanzhe.ir', null)[0].status, 'fail');
  assert.equal(classifyCors('', null)[0].status, 'skip');
});

test('checkHost reports a healthy CDN that passes 302 through', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, init.method]);
    if (init.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { 'access-control-allow-origin': 'https://kanzhe.ir' } });
    }
    if (String(url).includes('/api/v1/stream/')) {
      return new Response(null, { status: 302, headers: { location: 'https://dl2.kanzhe.ir/audio/v1/aa/x.mp3' } });
    }
    return new Response('x', {
      status: 206,
      headers: {
        'content-range': 'bytes 0-1023/4096',
        'accept-ranges': 'bytes',
        age: '30',
        vary: 'Origin',
        'access-control-allow-origin': 'https://kanzhe.ir',
      },
    });
  };
  const res = await checkHost({
    base: 'https://dl.kanzhe.ir/',
    path: '/robots.txt',
    origin: 'https://kanzhe.ir',
    redirectPath: '/api/v1/stream/t1',
    fetchImpl,
  });
  assert.equal(res.base, 'https://dl.kanzhe.ir');
  const by = Object.fromEntries(res.checks.map((c) => [c.check, c]));
  assert.equal(by['range.status'].status, 'ok');
  assert.equal(by['cors.acao'].status, 'ok');
  assert.equal(by['cors.preflight'].status, 'ok');
  assert.equal(by['redirect.passthrough'].status, 'ok');
  assert.match(by['redirect.passthrough'].detail, /https:\/\/dl2\.kanzhe\.ir/);
  assert.equal(by['query.stripped'].status, 'info');
  assert.ok(calls.some(([u, m]) => u.endsWith('/robots.txt?probe=1') && m === 'GET'));
  assert.ok(calls.some(([u, m]) => u === 'https://dl.kanzhe.ir/robots.txt' && m === 'GET'));
  assert.ok(calls.some(([, m]) => m === 'OPTIONS'));
});

test('checkHost fails a host that does not answer and an edge that follows the redirect itself', async () => {
  const dead = async () => { throw new Error('ECONNREFUSED'); };
  const res = await checkHost({ base: 'https://dead.invalid', path: '/', fetchImpl: dead });
  assert.equal(res.checks.find((c) => c.check === 'tls.reachable').status, 'fail');

  const follow = async (url) => {
    if (String(url).includes('/api/v1/stream/')) return new Response('bytes', { status: 200 });
    return new Response('x', { status: 206, headers: { 'content-range': 'bytes 0-1/2', 'accept-ranges': 'bytes' } });
  };
  const followed = await checkHost({ base: 'https://edge.invalid', path: '/x', redirectPath: '/api/v1/stream/t1', fetchImpl: follow });
  assert.equal(followed.checks.find((c) => c.check === 'redirect.passthrough').status, 'warn');
});
