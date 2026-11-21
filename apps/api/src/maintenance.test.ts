import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDigestText, rankDigestQueries } from './maintenance';

test('buildDigestText reports an empty week honestly', () => {
  assert.match(buildDigestText([]), /ثبت نشد/);
});

test('rankDigestQueries folds variants with the shared normaliser before counting', () => {
  assert.deepEqual(rankDigestQueries([
    { query: 'می شود' },
    { query: 'می‌شود' },   // ZWNJ folds to a space
    { query: 'METALLICA' },
    { query: ' metallica ' },
    { query: '   ' },      // nothing worth reporting
  ]), [
    { query: 'metallica', count: 2 },
    { query: 'می شود', count: 2 },
  ]);
});

test('buildDigestText ranks queries and caps the list at ten', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ query: `q${i}`, count: 12 - i }));
  const text = buildDigestText(rows);
  assert.match(text, /q0 \(12×\)/);
  assert.match(text, /q9/);
  assert.equal(text.includes('q10'), false);
});
