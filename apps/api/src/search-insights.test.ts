import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankQueries } from './search-insights';

const at = (ms: number) => new Date(ms);

test('rankQueries groups case/space variants and orders by frequency then recency', () => {
  const rows = [
    { query: '  محسن  ', createdAt: at(10) },
    { query: 'محسن', createdAt: at(20) },
    { query: 'همایون', createdAt: at(30) },
    { query: '', createdAt: at(40) },
  ];
  assert.deepEqual(rankQueries(rows), [
    { query: 'محسن', count: 2, lastAt: 20 },
    { query: 'همایون', count: 1, lastAt: 30 },
  ]);
});

test('rankQueries clamps the limit', () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ query: `q${i}`, createdAt: at(i) }));
  assert.equal(rankQueries(rows, 3).length, 3);
  assert.equal(rankQueries(rows, 0).length, 1);
});
