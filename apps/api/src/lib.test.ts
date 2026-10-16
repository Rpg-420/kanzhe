import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, probeStream } from './lib';

test('slugify lowercases, collapses separators, and prefixes', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
  assert.equal(slugify('Hello World', 'rj'), 'rj-hello-world');
  assert.equal(slugify('سلام دنیا'), 'سلام-دنیا');
});

test('slugify never returns an empty string', () => {
  assert.equal(slugify('!!!'), 'x');
  assert.equal(slugify('!!!', 'seed'), 'seed-x');
});

test('probeStream rejects an unreachable URL (no invented streams)', async () => {
  assert.equal(await probeStream('http://127.0.0.1:1/definitely-not-a-stream'), false);
});
