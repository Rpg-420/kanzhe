import test from 'node:test';
import assert from 'node:assert/strict';
import { createTtlCache } from './ttl-cache';

test('ttl cache returns stored values until they expire', async () => {
  const cache = createTtlCache<number>(20);
  cache.set('a', 1);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('missing'), undefined);
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(cache.get('a'), undefined);
});

test('ttl cache evicts the oldest entry when full', () => {
  const cache = createTtlCache<number>(10_000, 2);
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('c', 3);
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('b'), 2);
  assert.equal(cache.get('c'), 3);
  cache.clear();
  assert.equal(cache.get('b'), undefined);
});
