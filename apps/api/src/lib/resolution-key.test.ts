import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolutionKeyFor } from './resolution-key';

test('a yt-stream URL keys by video id, the way the id path writes it', () => {
  assert.equal(resolutionKeyFor('/api/v1/discover/yt-stream?id=abc123'), 'yt:abc123');
  assert.equal(resolutionKeyFor('https://kanzhe.ir/api/v1/discover/yt-stream?id=abc123&x=1'), 'yt:abc123');
});

test('a search URL keys by the lowercased query, the way the fallback path writes it', () => {
  assert.equal(resolutionKeyFor('/api/v1/discover/yt-search-stream?q=Amir%20Azimi'), 'amir azimi');
  assert.equal(resolutionKeyFor('/api/v1/discover/yt-search-stream?q=%20X%20'), 'x');
});

test('current path-form resolvers retain their exact lookup namespace', () => {
  assert.equal(resolutionKeyFor('/api/v1/discover/yt-stream/abc123'), 'yt:abc123');
  assert.equal(resolutionKeyFor('https://kanzhe.ir/api/v1/discover/yt-search/Amir%20Azimi'), 'amir azimi');
  assert.equal(resolutionKeyFor('/api/v1/discover/yt-search/%ZZ'), null);
  assert.equal(resolutionKeyFor('https://external.test/audio.mp3?id=abc'), null);
});

test('a direct stream has no resolver key', () => {
  assert.equal(resolutionKeyFor('https://dl.example.com/a.mp3'), null);
  assert.equal(resolutionKeyFor('/api/v1/stream/42'), null);
  assert.equal(resolutionKeyFor('/api/v1/discover/yt-search-stream?q=%20'), null);
});
