import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.js';

const SECRET = 'test-secret';

function req(path, headers = {}) {
  return new Request(`https://proxy.example${path}`, { headers: { 'x-relay-secret': SECRET, ...headers } });
}

async function withMockFetch(mock, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = mock;
  try { await fn(); } finally { globalThis.fetch = original; }
}

test('health is public, everything else needs the secret', async () => {
  const health = await worker.fetch(new Request('https://proxy.example/health'), { RELAY_SECRET: SECRET });
  assert.equal(health.status, 200);
  const denied = await worker.fetch(new Request('https://proxy.example/relay?url=https%3A%2F%2Fapi.deezer.com%2Fx'), { RELAY_SECRET: SECRET });
  assert.equal(denied.status, 403);
});

test('relay refuses non-allowlisted hosts and forwards Range to allowed ones', async () => {
  let calls = 0;
  await withMockFetch(async (url, init) => {
    calls += 1;
    assert.ok(String(url).startsWith('https://api.deezer.com/'));
    assert.equal(init.headers.Range, 'bytes=0-9');
    return new Response('0123456789', { status: 206, headers: { 'content-type': 'application/json', 'content-range': 'bytes 0-9/10' } });
  }, async () => {
    const denied = await worker.fetch(req('/relay?url=https%3A%2F%2Fevil.example%2Fx'), { RELAY_SECRET: SECRET });
    assert.equal(denied.status, 403);
    const ok = await worker.fetch(req('/relay?url=https%3A%2F%2Fapi.deezer.com%2Fchart&x=1', { Range: 'bytes=0-9' }), { RELAY_SECRET: SECRET });
    assert.equal(ok.status, 206);
    assert.equal(ok.headers.get('content-range'), 'bytes 0-9/10');
    assert.equal(await ok.text(), '0123456789');
  });
  assert.equal(calls, 1);
});

test('yt-stream resolves the muxed 360p stream and presents it as audio/mp4', async () => {
  const meta = {
    title: 'x',
    audioStreams: [],
    videoStreams: [
      { url: 'https://player.odycdn.com/big', mimeType: 'video/mp4', quality: 'LBRY', videoOnly: false },
      { url: 'https://piped-proxy.example/stream', mimeType: 'video/mp4', quality: '360p', videoOnly: false },
    ],
  };
  const seen = [];
  await withMockFetch(async (url) => {
    const s = String(url);
    seen.push(s);
    if (s.endsWith('/streams/abc123')) return new Response(JSON.stringify(meta), { status: 200, headers: { 'content-type': 'application/json' } });
    if (s === 'https://piped-proxy.example/stream') return new Response(new Uint8Array([1, 2, 3, 4]), { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-3/4' } });
    return new Response('no', { status: 502 });
  }, async () => {
    const res = await worker.fetch(req('/yt-stream?id=abc123', { Range: 'bytes=0-3' }), { RELAY_SECRET: SECRET });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-type'), 'audio/mp4');
    assert.equal(res.headers.get('content-range'), 'bytes 0-3/4');
    assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [1, 2, 3, 4]);
  });
  assert.ok(seen.some((s) => s.endsWith('/streams/abc123')));
});

test('yt-search-stream searches Piped and falls through to the next instance', async () => {
  const meta = { audioStreams: [], videoStreams: [{ url: 'https://cdn.example/audio.mp4', mimeType: 'video/mp4', quality: '360p', videoOnly: false }] };
  const calls = [];
  await withMockFetch(async (url) => {
    const s = String(url);
    calls.push(s);
    if (s.startsWith('https://api.piped.private.coffee/search')) return new Response('down', { status: 503 });
    if (s.startsWith('https://pipedapi.ducks.party/search')) {
      return new Response(JSON.stringify({ items: [{ url: '/watch?v=vid123', type: 'stream' }] }), { status: 200 });
    }
    if (s.endsWith('/streams/vid123')) return new Response(JSON.stringify(meta), { status: 200 });
    if (s === 'https://cdn.example/audio.mp4') return new Response(new Uint8Array([9, 9]), { status: 200, headers: { 'content-type': 'video/mp4' } });
    return new Response('no', { status: 404 });
  }, async () => {
    const res = await worker.fetch(req('/yt-search-stream?q=amir%20abbas'), { RELAY_SECRET: SECRET });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'audio/mp4');
  });
  assert.ok(calls.some((s) => s.includes('filter=music_songs')));
});
