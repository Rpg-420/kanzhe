import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SITEMAP_CHUNK_SIZE,
  SITEMAP_PAGE_MAX,
  chunkCount,
  clampSitemapLimit,
  clampSitemapOffset,
} from './sitemap-data';

test('chunkCount splits totals into fixed sitemap files', () => {
  assert.equal(chunkCount(0), 0);
  assert.equal(chunkCount(1), 1);
  assert.equal(chunkCount(SITEMAP_CHUNK_SIZE), 1);
  assert.equal(chunkCount(SITEMAP_CHUNK_SIZE + 1), 2);
  assert.equal(chunkCount(584_107), Math.ceil(584_107 / SITEMAP_CHUNK_SIZE));
});

test('clampSitemapLimit falls back to the page maximum and caps oversized pages', () => {
  assert.equal(clampSitemapLimit(undefined), SITEMAP_PAGE_MAX);
  assert.equal(clampSitemapLimit(''), SITEMAP_PAGE_MAX);
  assert.equal(clampSitemapLimit('abc'), SITEMAP_PAGE_MAX);
  assert.equal(clampSitemapLimit(0), SITEMAP_PAGE_MAX);
  assert.equal(clampSitemapLimit(-5), SITEMAP_PAGE_MAX);
  assert.equal(clampSitemapLimit(250), 250);
  assert.equal(clampSitemapLimit('250'), 250);
  assert.equal(clampSitemapLimit(999_999), SITEMAP_PAGE_MAX);
});

test('clampSitemapOffset never returns a negative or fractional offset', () => {
  assert.equal(clampSitemapOffset(undefined), 0);
  assert.equal(clampSitemapOffset(''), 0);
  assert.equal(clampSitemapOffset(-10), 0);
  assert.equal(clampSitemapOffset(12.9), 12);
  assert.equal(clampSitemapOffset('5000'), 5000);
  assert.equal(clampSitemapOffset('nope'), 0);
});
