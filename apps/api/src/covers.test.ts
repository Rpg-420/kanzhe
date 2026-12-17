import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverExtensionFor, ifNoneMatchMatches, isLocalCover } from './covers';

test('coverExtensionFor maps AVIF to its own extension and rejects unknown types', () => {
  assert.equal(coverExtensionFor('image/avif'), '.avif');
  assert.equal(coverExtensionFor('image/jpeg; charset=binary'), '.jpg');
  assert.equal(coverExtensionFor('image/png'), '.png');
  assert.equal(coverExtensionFor('image/webp'), '.webp');
  assert.equal(coverExtensionFor('image/gif'), '.gif');
  assert.equal(coverExtensionFor('image/svg+xml'), null);
  assert.equal(coverExtensionFor('text/html'), null);
  assert.equal(coverExtensionFor('image/x-icon'), null);
});

test('isLocalCover accepts hash covers including avif and rejects traversal', () => {
  assert.equal(isLocalCover('/api/v1/covers/abc123.jpg'), true);
  assert.equal(isLocalCover('/api/v1/covers/abc123.avif'), true);
  assert.equal(isLocalCover('/api/v1/covers/../secret.jpg'), false);
});

test('ifNoneMatchMatches handles a single tag, comma lists, weak tags and star', () => {
  const etag = '"abc123"';
  assert.equal(ifNoneMatchMatches(etag, etag), true);
  assert.equal(ifNoneMatchMatches(`"other", ${etag}`, etag), true);
  assert.equal(ifNoneMatchMatches(`W/${etag}`, etag), true);
  assert.equal(ifNoneMatchMatches('*', etag), true);
  assert.equal(ifNoneMatchMatches('"other"', etag), false);
  assert.equal(ifNoneMatchMatches(undefined, etag), false);
  assert.equal(ifNoneMatchMatches(['"other"', etag], etag), true);
});
