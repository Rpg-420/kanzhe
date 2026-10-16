import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFa, latinToPersian, skeleton, buildTrackSearchText } from './search-core';

test('normalizeFa folds Arabic/Persian letter variants and ZWNJ to a space', () => {
  assert.equal(normalizeFa('كتاب\u200Cها'), 'کتاب ها'); // Arabic kaf + ZWNJ → Persian kaf + space
  assert.equal(normalizeFa('كتاب\u200Cها'), normalizeFa('کتاب ها'));
});

test('normalizeFa folds Persian and Arabic digits to ASCII', () => {
  assert.equal(normalizeFa('۱۲۳'), '123');
  assert.equal(normalizeFa('١٢٣'), '123');
});

test('normalizeFa strips diacritics', () => {
  assert.equal(normalizeFa('مُحَمَّد'), 'محمد');
});

test('skeleton ignores short-vowel disagreement between Latin and Persian scripts', () => {
  assert.equal(skeleton('Tantei'), skeleton('تانتی'));
  assert.equal(skeleton('Tantei'), 'tnt');
});

test('latinToPersian respells a Latin word into Persian letters', () => {
  assert.equal(latinToPersian('salam'), 'سالام');
});

test('buildTrackSearchText carries the folded title+artist and the Persian respelling', () => {
  const s = buildTrackSearchText('Tantei', 'Singer');
  assert.ok(s.includes('tantei singer'));
  assert.ok(s.includes('تانتی'));
  assert.ok(s.length > 0 && s.length <= 600);
});

test('buildTrackSearchText caps the corpus at 600 chars', () => {
  assert.equal(buildTrackSearchText('a'.repeat(1000), 'b').length, 600);
});
