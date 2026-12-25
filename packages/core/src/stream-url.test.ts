import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickDirectPlaybackUrl, resolveStreamUrl, streamProxyPath, streamProxyUrl } from './stream-url';

test('relative media paths resolve against the API base', () => {
  assert.equal(resolveStreamUrl('/api/v1/media/a', 'http://localhost:4001'), 'http://localhost:4001/api/v1/media/a');
});

test('a trailing slash on the base never doubles up', () => {
  assert.equal(resolveStreamUrl('/api/v1/media/a', 'https://music.example/'), 'https://music.example/api/v1/media/a');
});

test('absolute URLs, data URIs and blob URLs pass through untouched', () => {
  assert.equal(resolveStreamUrl('https://cdn.example/a.mp3', 'https://music.example'), 'https://cdn.example/a.mp3');
  assert.equal(resolveStreamUrl('data:audio/mpeg;base64,AA==', 'https://music.example'), 'data:audio/mpeg;base64,AA==');
  assert.equal(resolveStreamUrl('blob:https://music.example/1', 'https://music.example'), 'blob:https://music.example/1');
});

test('a bare path still gets a separator', () => {
  assert.equal(resolveStreamUrl('api/v1/media/a', 'http://localhost:4001'), 'http://localhost:4001/api/v1/media/a');
});

test('empty input stays empty', () => {
  assert.equal(resolveStreamUrl('', 'http://localhost:4001'), '');
});

test('the proxy path is one per track, plus an optional path-based variant', () => {
  assert.equal(streamProxyPath('t 1'), '/api/v1/stream/t%201');
  assert.equal(streamProxyPath('t1', 'v9'), '/api/v1/stream/t1/variant/v9');
  assert.equal(streamProxyPath('t1', null), '/api/v1/stream/t1');
});

test('a variant id never travels in a query string', () => {
  // The CDN drops query strings; a `?variant=` URL played the default file.
  const url = streamProxyUrl('t1', 'https://cdn.example', 'v 2/a');
  assert.equal(url, 'https://cdn.example/api/v1/stream/t1/variant/v%202%2Fa');
  assert.equal(url.includes('?'), false);
});

test('the proxy URL follows the same base rules as any stream URL', () => {
  assert.equal(streamProxyUrl('t1', 'http://localhost:4001'), 'http://localhost:4001/api/v1/stream/t1');
  assert.equal(streamProxyUrl('t1', ''), '/api/v1/stream/t1');
  assert.equal(streamProxyUrl('t1', 'https://music.example/', 'v2'), 'https://music.example/api/v1/stream/t1/variant/v2');
});

test('a protocol-relative URL inherits the base scheme (http stays http)', () => {
  assert.equal(resolveStreamUrl('//cdn.example/a.mp3', 'http://localhost:4001'), 'http://cdn.example/a.mp3');
  assert.equal(resolveStreamUrl('//cdn.example/a.mp3', 'https://music.example'), 'https://cdn.example/a.mp3');
});


test('pickDirectPlaybackUrl returns a query-free absolute URL only when Hot is preferred', () => {
  const direct = 'https://dl2.kanzhe.ir/audio/v1/ab/deadbeef.mp3';
  assert.equal(pickDirectPlaybackUrl(direct, { preferHot: true }), direct);
  assert.equal(pickDirectPlaybackUrl(direct, { preferHot: false }), null);
  assert.equal(pickDirectPlaybackUrl(direct, {}), null);
  // A variant request or the gateway fallback must never jump to Hot.
  assert.equal(pickDirectPlaybackUrl(direct, { preferHot: true, variantId: 'v9' }), null);
  assert.equal(pickDirectPlaybackUrl(direct, { preferHot: true, fallback: true }), null);
  // Query strings are dropped by the CDN, relative paths are not direct.
  assert.equal(pickDirectPlaybackUrl('https://dl2.kanzhe.ir/a.mp3?x=1', { preferHot: true }), null);
  assert.equal(pickDirectPlaybackUrl('/api/v1/stream/t1', { preferHot: true }), null);
  assert.equal(pickDirectPlaybackUrl(null, { preferHot: true }), null);
  assert.equal(pickDirectPlaybackUrl('javascript:alert(1)', { preferHot: true }), null);
});
