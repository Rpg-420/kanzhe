import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ROUTING_HOSTS,
  hostOf,
  isBareHostname,
  normaliseRoutingHosts,
  resolvePlaybackUrl,
} from './media-routing';

const API = 'https://music.example.com';
const gateway = (id: string) => `https://music.example.com/api/v1/stream/${id}`;

test('a track whose host is not routed keeps its direct CDN URL', () => {
  const track = { id: 't1', streamUrl: 'https://cdn.example.net/audio/a.mp3' };
  assert.equal(resolvePlaybackUrl(track, [], API), 'https://cdn.example.net/audio/a.mp3');
  assert.equal(resolvePlaybackUrl(track, ['other.example'], API), 'https://cdn.example.net/audio/a.mp3');
});

test('a routed host plays through the gateway instead of the CDN', () => {
  const track = { id: 't 1', streamUrl: 'https://cdn.example.net/audio/a.mp3' };
  assert.equal(resolvePlaybackUrl(track, ['cdn.example.net'], API), gateway('t%201'));
});

test('routing matches the hostname only — scheme, port and case do not matter', () => {
  const track = { id: 't2', streamUrl: 'http://CDN.Example.NET:8080/a.mp3' };
  assert.equal(resolvePlaybackUrl(track, [' CDN.EXAMPLE.net '], API), gateway('t2'));
});

test('a subdomain is not the routed host', () => {
  const track = { id: 't3', streamUrl: 'https://eu.cdn.example.net/a.mp3' };
  assert.equal(resolvePlaybackUrl(track, ['cdn.example.net'], API), 'https://eu.cdn.example.net/a.mp3');
});

test('relative /api paths are resolved against the API and never rewritten', () => {
  const track = { id: 't4', streamUrl: '/api/v1/media/slug' };
  assert.equal(resolvePlaybackUrl(track, ['cdn.example.net'], API), 'https://music.example.com/api/v1/media/slug');
  assert.equal(resolvePlaybackUrl(track, ['cdn.example.net'], ''), '/api/v1/media/slug');
});

test('an absolute URL on the API origin is itself routable data, not a special case', () => {
  const track = { id: 't5', streamUrl: 'http://127.0.0.1:4999/api/v1/media/slug' };
  assert.equal(resolvePlaybackUrl(track, ['127.0.0.1'], API), gateway('t5'));
  assert.equal(
    resolvePlaybackUrl(track, ['cdn.example.net'], API),
    'http://127.0.0.1:4999/api/v1/media/slug',
  );
});

test('an unparsable absolute URL is handed over unchanged', () => {
  for (const broken of ['http://', 'https://[bad', 'http://exa mple.com/a.mp3']) {
    assert.equal(resolvePlaybackUrl({ id: 't6', streamUrl: broken }, ['cdn.example.net'], API), broken);
  }
});

test('data: and blob: URLs are never routed — they have no host to match', () => {
  assert.equal(
    resolvePlaybackUrl({ id: 't7', streamUrl: 'data:audio/mpeg;base64,AA==' }, ['example.com'], API),
    'data:audio/mpeg;base64,AA==',
  );
  assert.equal(
    resolvePlaybackUrl({ id: 't8', streamUrl: 'blob:https://music.example.com/1' }, ['music.example.com'], API),
    'blob:https://music.example.com/1',
  );
});

test('a track with no streamUrl falls back to the gateway', () => {
  assert.equal(resolvePlaybackUrl({ id: 't9' }, [], API), gateway('t9'));
  assert.equal(resolvePlaybackUrl({ id: 't9', streamUrl: '   ' }, [], API), gateway('t9'));
  assert.equal(resolvePlaybackUrl({ id: 't9', streamUrl: null }, [], ''), '/api/v1/stream/t9');
});

test('a protocol-relative stream URL is resolved by host but returned as written', () => {
  const track = { id: 'ta', streamUrl: '//cdn.example.net/a.mp3' };
  assert.equal(resolvePlaybackUrl(track, ['cdn.example.net'], API), gateway('ta'));
  assert.equal(resolvePlaybackUrl(track, [], API), '//cdn.example.net/a.mp3');
});

test('hostOf only answers for absolute http(s) URLs', () => {
  assert.equal(hostOf('https://CDN.Example.net:8443/a'), 'cdn.example.net');
  assert.equal(hostOf('/api/v1/media/a'), null);
  assert.equal(hostOf('data:audio/mpeg;base64,AA=='), null);
  assert.equal(hostOf('nonsense'), null);
});

test('isBareHostname mirrors the server rule for the common typos', () => {
  assert.equal(isBareHostname('cdn.example.com'), true);
  assert.equal(isBareHostname('127.0.0.1'), true);
  for (const bad of ['https://cdn.example.com', 'cdn.example.com/', 'cdn.example.com:443', 'CDN.example.com', 'cdn example.com', '', 'c\u0645.example']) {
    assert.equal(isBareHostname(bad), false, `${JSON.stringify(bad)} must be refused`);
  }
});

test('normaliseRoutingHosts trims, lowercases, dedupes and caps the list', () => {
  assert.deepEqual(normaliseRoutingHosts([' CDN.example.com ', 'cdn.example.com', '', '  ', 'b.example']), [
    'cdn.example.com',
    'b.example',
  ]);
  assert.deepEqual(normaliseRoutingHosts(null), []);
  assert.deepEqual(normaliseRoutingHosts(undefined), []);
  const many = Array.from({ length: MAX_ROUTING_HOSTS + 10 }, (_, i) => `h${i}.example`);
  assert.equal(normaliseRoutingHosts(many).length, MAX_ROUTING_HOSTS);
});
