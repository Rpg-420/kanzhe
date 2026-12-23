import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNativeQueue, scopedPlaybackHeaders, reconcileNativeTrack } from '../src/native-playback-contract';

test('native queue contains every playable row, selected index and policy', () => {
  const queue = [{ id: 'a', streamUrl: '/a', duration: 10 }, { id: 'b', streamUrl: '/b', duration: 20 }];
  const payload = buildNativeQueue({ queue, index: 1, repeat: 'one', shuffle: true }, {
    resolve: (row) => `https://api.example${row.streamUrl}`, offlineOnly: false, pins: [], stopAfterTrack: true,
  });
  assert.deepEqual(payload.items.map((row) => row.id), ['a', 'b']);
  assert.equal(payload.index, 1);
  assert.equal(payload.repeat, 'one');
  assert.equal(payload.shuffle, true);
  assert.equal(payload.stopAfterTrack, true);
});

test('offline native queue excludes network rows without losing selected identity', () => {
  const payload = buildNativeQueue({ queue: [
    { id: 'a', streamUrl: '/a', duration: 1 }, { id: 'b', streamUrl: '/b', duration: 1 },
    { id: 'c', streamUrl: 'file:///c.mp3', duration: 1 },
  ], index: 1, repeat: 'off', shuffle: false }, {
    resolve: (row) => `https://api.example${row.streamUrl}`, offlineOnly: true,
    pins: [{ id: 'b', uri: 'file:///b.mp3' }], stopAfterTrack: false,
  });
  assert.deepEqual(payload.items.map((row) => row.uri), ['file:///b.mp3', 'file:///c.mp3']);
  assert.equal(payload.index, 0);
});

test('credentials are API-origin only, never CDN, local, lookalike or invalid URL', () => {
  const headers = { Authorization: 'Bearer fixture', 'x-profile-id': 'p' };
  assert.deepEqual(scopedPlaybackHeaders('https://api.example:443/stream', 'https://api.example/base', headers), headers);
  for (const url of ['https://cdn.example/a', 'https://api.example.evil/a', 'http://api.example/a', 'file:///a', 'garbage', 'https://user@api.example/a']) {
    assert.deepEqual(scopedPlaybackHeaders(url, 'https://api.example', headers), {});
  }
});

test('native identity reconciliation does not override a pending JS selection', () => {
  assert.equal(reconcileNativeTrack('b', 'a', 'a', ['a', 'b']), 1);
  assert.equal(reconcileNativeTrack('b', 'a', 'c', ['a', 'b', 'c']), -1);
  assert.equal(reconcileNativeTrack('absent', 'a', 'a', ['a', 'b']), -1);
});
