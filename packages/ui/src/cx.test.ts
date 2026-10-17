import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cx } from './cx';

test('cx joins the truthy parts with one space', () => {
  assert.equal(cx('a', 'b', 'c'), 'a b c');
});

test('cx drops false / null / undefined', () => {
  assert.equal(cx('a', null, false, undefined, 'b'), 'a b');
});

test('cx returns an empty string when nothing survives', () => {
  assert.equal(cx(false, null, undefined), '');
});
