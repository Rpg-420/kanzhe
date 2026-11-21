import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schedulerTickMs } from './scheduler';

test('schedulerTickMs falls back to 60000 for non-numeric configuration', () => {
  for (const raw of ['not-a-number', 'NaN', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(schedulerTickMs(raw), 60_000, String(raw));
  }
});

test('schedulerTickMs preserves valid intervals and clamps short ones', () => {
  assert.equal(schedulerTickMs('25000'), 25_000);
  assert.equal(schedulerTickMs('500'), 10_000);
  assert.equal(schedulerTickMs(undefined), 60_000);
});
