import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recapSentKey, truncateMessage } from './recap-push';

test('recapSentKey is stable per UTC month', () => {
  assert.equal(recapSentKey('2026-11'), 'recap.sent.2026-11');
  assert.notEqual(recapSentKey('2026-11'), recapSentKey('2026-12'));
});

test('truncateMessage keeps short messages and bounds long ones', () => {
  assert.equal(truncateMessage('سلام'), 'سلام');
  const long = 'x'.repeat(5000);
  const clipped = truncateMessage(long, 100);
  assert.equal(clipped.length, 100);
  assert.ok(clipped.endsWith('…'));
});
