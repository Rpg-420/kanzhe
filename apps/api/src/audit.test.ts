import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_RETENTION_DAYS, validateRetentionDays } from './audit';

test('validateRetentionDays caps the window so Date maths cannot overflow', () => {
  assert.deepEqual(validateRetentionDays(MAX_RETENTION_DAYS), { ok: true, days: MAX_RETENTION_DAYS });
  assert.equal(validateRetentionDays(MAX_RETENTION_DAYS + 1).ok, false);
  assert.equal(validateRetentionDays(1e20).ok, false);
  assert.equal(validateRetentionDays('1e20').ok, false);
  assert.equal(validateRetentionDays(0).ok, true);
});
