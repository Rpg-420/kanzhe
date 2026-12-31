import test from 'node:test';
import assert from 'node:assert/strict';
import { containsTonePhrase, normalizeToneText } from './tone-matcher.mjs';

test('normalization folds Arabic yeh, kaf, ZWNJ and whitespace before tone matching', () => {
  assert.ok(containsTonePhrase(normalizeToneText('ابزارهای پیشرفتهٔ ترک'), 'پیشرفته'));
  assert.equal(normalizeToneText('كامل\u200c'), normalizeToneText('کامل'));
  assert.equal(containsTonePhrase(normalizeToneText('مدیریت جامعه'), normalizeToneText('جامع')), false);
});

test('a cliché is detected as a whole phrase, not inside a longer Persian word', () => {
  assert.equal(containsTonePhrase(normalizeToneText('مدیریت جامع'), normalizeToneText('جامع')), true);
  assert.equal(containsTonePhrase(normalizeToneText('مدیریت جامعه'), normalizeToneText('جامع')), false);
  assert.equal(containsTonePhrase(normalizeToneText('ابزارهای پیشرفته'), normalizeToneText('پیشرفته')), true);
});
