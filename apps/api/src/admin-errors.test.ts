import { test } from 'node:test';
import assert from 'node:assert/strict';
import { http5xxTotal } from './admin-errors';

test('http5xxTotal sums only the 5xx label buckets', () => {
  const metric = {
    counters: [
      { name: 'other_metric', total: 9, byLabel: {} },
      {
        name: 'http_requests_total',
        total: 12,
        byLabel: {
          'method=GET,status=2xx': 7,
          'method=GET,status=5xx': 3,
          'method=POST,status=5xx': 2,
        },
      },
    ],
  };
  assert.equal(http5xxTotal(metric as unknown as Parameters<typeof http5xxTotal>[0]), 5);
  assert.equal(http5xxTotal({ counters: [] }), 0);
});
