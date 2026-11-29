import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveStreamUrl, streamProxyPath, streamProxyUrl } from './stream-url';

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

test('the proxy path is one per track, plus an optional variant', () => {
  assert.equal(streamProxyPath('t 1'), '/api/v1/stream/t%201');
  assert.equal(streamProxyPath('t1', 'v9'), '/api/v1/stream/t1?variant=v9');
  assert.equal(streamProxyPath('t1', null), '/api/v1/stream/t1');
});

test('the proxy URL follows the same base rules as any stream URL', () => {
  assert.equal(streamProxyUrl('t1', 'http://localhost:4001'), 'http://localhost:4001/api/v1/stream/t1');
  assert.equal(streamProxyUrl('t1', ''), '/api/v1/stream/t1');
  assert.equal(streamProxyUrl('t1', 'https://music.example/', 'v2'), 'https://music.example/api/v1/stream/t1?variant=v2');
});

test('a protocol-relative URL inherits the base scheme (http stays http)', () => {
  assert.equal(resolveStreamUrl('//cdn.example/a.mp3', 'http://localhost:4001'), 'http://cdn.example/a.mp3');
  assert.equal(resolveStreamUrl('//cdn.example/a.mp3', 'https://music.example'), 'https://cdn.example/a.mp3');
});
