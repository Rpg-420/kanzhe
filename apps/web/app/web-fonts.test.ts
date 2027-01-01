import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_WEB_FONT,
  WEB_FONT_OPTIONS,
  isWebFontId,
  resolveWebFont,
  webFontOption,
} from './web-fonts';

test('IRANSans is the default web font and the list includes every supported family', () => {
  assert.equal(DEFAULT_WEB_FONT, 'iransans');
  const ids = WEB_FONT_OPTIONS.map((f) => f.id);
  assert.deepEqual(ids, ['iransans', 'iranyekan', 'vazirmatn', 'sahel', 'shabnam', 'estedad', 'gandom']);
  assert.equal(webFontOption('iransans').en, 'IRANSans');
  assert.equal(webFontOption('iranyekan').en, 'IRANYekan');
});

test('unknown stored values fall back to IRANSans', () => {
  assert.equal(resolveWebFont(null), 'iransans');
  assert.equal(resolveWebFont('comic-sans'), 'iransans');
  assert.equal(resolveWebFont('iranyekan'), 'iranyekan');
  assert.equal(isWebFontId('sahel'), true);
  assert.equal(isWebFontId(''), false);
});
