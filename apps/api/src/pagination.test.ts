import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PAGE_OFFSET, pageOffset } from './lib';

test('pageOffset: missing / empty / non-numeric / negative collapse to 0', () => {
  for (const value of [undefined, null, '', 'abc', NaN, -1, -500, 0, '0']) {
    assert.equal(pageOffset(value), 0, `pageOffset(${String(value)})`);
  }
});

test('pageOffset: valid values pass through as an integer', () => {
  assert.equal(pageOffset(1), 1);
  assert.equal(pageOffset('1'), 1);
  assert.equal(pageOffset('2.9'), 2);
  assert.equal(pageOffset(MAX_PAGE_OFFSET), MAX_PAGE_OFFSET);
});

test('pageOffset: values above the ceiling clamp instead of scanning deep pages', () => {
  assert.equal(pageOffset(MAX_PAGE_OFFSET + 1), MAX_PAGE_OFFSET);
  assert.equal(pageOffset(1_000_000_000), MAX_PAGE_OFFSET);
  assert.equal(pageOffset('1e9'), MAX_PAGE_OFFSET);
  assert.equal(pageOffset(Infinity), 0);
});
