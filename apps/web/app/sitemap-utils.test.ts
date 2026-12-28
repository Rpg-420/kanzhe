import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  artistUrl,
  escapeXml,
  parseSitemapFile,
  playlistUrl,
  sitemapFileUrl,
  sitemapIndexXml,
  summaryToFiles,
  trackUrl,
  urlEntry,
  urlsetXml,
} from './sitemap-utils';

test('parseSitemapFile accepts the static file and chunked kinds only', () => {
  assert.deepEqual(parseSitemapFile('static.xml'), { kind: 'static' });
  assert.deepEqual(parseSitemapFile('tracks-0.xml'), { kind: 'tracks', chunk: 0 });
  assert.deepEqual(parseSitemapFile('artists-12.xml'), { kind: 'artists', chunk: 12 });
  assert.deepEqual(parseSitemapFile('playlists-1.xml'), { kind: 'playlists', chunk: 1 });
  for (const bad of ['', 'tracks.xml', 'tracks-abc.xml', 'tracks--1.xml', 'sitemap.xml', 'albums-0.xml', 'tracks-0.json']) {
    assert.equal(parseSitemapFile(bad), null, `expected null for ${bad}`);
  }
});

test('sitemapFileUrl and page URLs encode slugs and fall back to the id', () => {
  assert.equal(sitemapFileUrl({ kind: 'static' }), 'https://kanzhe.ir/sitemaps/static.xml');
  assert.equal(sitemapFileUrl({ kind: 'tracks', chunk: 3 }), 'https://kanzhe.ir/sitemaps/tracks-3.xml');
  assert.equal(trackUrl({ id: 'abc', slug: 'a b' }), 'https://kanzhe.ir/track/a%20b');
  assert.equal(trackUrl({ id: 'abc' }), 'https://kanzhe.ir/track/abc');
  assert.equal(artistUrl({ id: 'a1', slug: 'mohsen' }), 'https://kanzhe.ir/artist/mohsen');
  assert.equal(playlistUrl({ id: 'p1' }), 'https://kanzhe.ir/playlist/p1');
});

test('xml builders escape values and keep the urlset/sitemapindex shape', () => {
  assert.equal(escapeXml("a&b<c>\"d'e"), 'a&amp;b&lt;c&gt;&quot;d&apos;e');
  const entry = urlEntry('https://kanzhe.ir/track/a&b', { lastmod: '2026-01-01T00:00:00.000Z', changefreq: 'weekly', priority: 0.7 });
  assert.match(entry, /<loc>https:\/\/kanzhe\.ir\/track\/a&amp;b<\/loc>/);
  assert.match(entry, /<lastmod>2026-01-01T00:00:00\.000Z<\/lastmod>/);
  assert.match(entry, /<priority>0\.70<\/priority>/);
  const urlset = urlsetXml([entry]);
  assert.ok(urlset.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.match(urlset, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
  const index = sitemapIndexXml(['https://kanzhe.ir/sitemaps/tracks-0.xml'], '2026-01-01T00:00:00.000Z');
  assert.match(index, /<sitemapindex xmlns=/);
  assert.match(index, /<sitemap><loc>https:\/\/kanzhe\.ir\/sitemaps\/tracks-0\.xml<\/loc>/);
});

test('summaryToFiles lists static first, then artists, playlists and track chunks', () => {
  const files = summaryToFiles({
    tracks: 25_000,
    artists: 15_000,
    playlists: 5,
    staticPages: 6,
    chunkSize: 10_000,
    chunks: { tracks: 3, artists: 2, playlists: 1 },
  });
  assert.deepEqual(files, [
    { kind: 'static' },
    { kind: 'artists', chunk: 0 },
    { kind: 'artists', chunk: 1 },
    { kind: 'playlists', chunk: 0 },
    { kind: 'tracks', chunk: 0 },
    { kind: 'tracks', chunk: 1 },
    { kind: 'tracks', chunk: 2 },
  ]);
  // An empty catalogue still yields the static page sitemap.
  assert.deepEqual(
    summaryToFiles({ tracks: 0, artists: 0, playlists: 0, staticPages: 6, chunkSize: 10_000, chunks: { tracks: 0, artists: 0, playlists: 0 } }),
    [{ kind: 'static' }],
  );
});
