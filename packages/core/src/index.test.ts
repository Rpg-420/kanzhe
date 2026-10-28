import { test } from 'node:test';
import assert from 'node:assert/strict';
import { faNum, formatDuration } from './index';

test('faNum renders ASCII digits as Persian digits', () => {
  assert.equal(faNum(123), '۱۲۳');
  assert.equal(faNum('2026'), '۲۰۲۶');
  assert.equal(faNum(0), '۰');
});

test('formatDuration renders mm:ss with Persian digits', () => {
  assert.equal(formatDuration(65), '۱:۰۵');
  assert.equal(formatDuration(0), '۰:۰۰');
  assert.equal(formatDuration(-5), '۰:۰۰');
});

test('formatDuration follows the requested locale', () => {
  assert.equal(formatDuration(65, 'en'), '1:05');
  assert.equal(formatDuration(0, 'en'), '0:00');
  assert.equal(formatDuration(600, 'fa'), '۱۰:۰۰');
});
