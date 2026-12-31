import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBirthDateInput } from '../src/profile-meta';

test('empty input clears the field', () => {
  assert.deepEqual(parseBirthDateInput('   '), { ok: true, iso: null });
});

test('Jalali date with slashes and Persian digits is accepted', () => {
  assert.deepEqual(parseBirthDateInput('۱۳۷۰/۰۶/۱۹'), { ok: true, iso: '1991-09-10' });
});

test('Gregorian dates are accepted with dashes, dots and spaces', () => {
  assert.deepEqual(parseBirthDateInput('1991-09-10'), { ok: true, iso: '1991-09-10' });
  assert.deepEqual(parseBirthDateInput('1991.09.10'), { ok: true, iso: '1991-09-10' });
  assert.deepEqual(parseBirthDateInput('1991 09 10'), { ok: true, iso: '1991-09-10' });
});

test('invalid dates are rejected instead of throwing', () => {
  for (const raw of ['1370/13/40', '1991-02-30', 'abc', '12/34', '1800-01-01', '2999-01-01']) {
    assert.equal(parseBirthDateInput(raw).ok, false, raw);
  }
});
