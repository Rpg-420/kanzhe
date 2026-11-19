import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFa, latinToPersian, skeleton, buildTrackSearchText, trackSearchArms } from './search-core';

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

test('trackSearchArms is the one folding definition both /tracks and the bot use', () => {
  const arms = trackSearchArms('می‌شود');
  // The folded query, not the raw one, is what the trigram index sees.
  assert.deepEqual(arms[0], { searchText: { contains: normalizeFa('می‌شود') } });
  assert.deepEqual(arms[1], { title: { contains: 'می‌شود', mode: 'insensitive' } });
  assert.deepEqual(arms[2], { artistName: { contains: 'می‌شود', mode: 'insensitive' } });
});

test('trackSearchArms skips the short-vowel arms a query is too short for', () => {
  // 'ab' folds to a 1-char skeleton; the trigram index cannot use it.
  assert.equal(trackSearchArms('ab').length, 3);
  // A Latin word long enough to skeletonise adds its consonant arm.
  const latin = trackSearchArms('tantei');
  assert.ok(latin.length >= 4);
  assert.ok(latin.some((arm) => (arm.searchText as { contains?: string } | undefined)?.contains === skeleton('tantei')));
});
