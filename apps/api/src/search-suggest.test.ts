import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editDistance, suggestCorrection } from './search-suggest';

test('editDistance is symmetric and handles empty strings', () => {
  assert.equal(editDistance('', ''), 0);
  assert.equal(editDistance('', 'abc'), 3);
  assert.equal(editDistance('abc', ''), 3);
  assert.equal(editDistance('sur', 'sor'), 1);
  assert.equal(editDistance('sor', 'sur'), 1);
});

test('suggestCorrection finds a close Persian title and ignores distant ones', () => {
  assert.equal(suggestCorrection('همایون شجریان', ['همایون شجریان', 'محسن یگانه']), null); // exact match is not a suggestion
  assert.equal(suggestCorrection('همایون شجر یان', ['همایون شجریان', 'محسن یگانه']), 'همایون شجریان');
  assert.equal(suggestCorrection('همایون شجر یان', ['محسن یگانه']), null);
});

test('suggestCorrection caps the absolute edit budget at three', () => {
  // 12-char query: 35% would allow 5 edits; the absolute cap must reject 4.
  assert.equal(suggestCorrection('abcdefghijkl', ['xxxxefghijkl']), null);
  // Three edits still land — the cap is a ceiling, not a new floor.
  assert.equal(suggestCorrection('abcdefghijkl', ['xxxdefghijkl']), 'xxxdefghijkl');
});

test('suggestCorrection skips very short queries and empty candidates', () => {
  assert.equal(suggestCorrection('ع', ['علی']), null);
  assert.equal(suggestCorrection('علی', []), null);
  assert.equal(suggestCorrection('علی', ['']), null);
});
