import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dir, isLocale, localeTag, t, messages, LOCALES, DEFAULT_LOCALE, type Locale } from './i18n';

test('dir() is rtl for Persian and ltr for English', () => {
  assert.equal(dir('fa'), 'rtl');
  assert.equal(dir('en'), 'ltr');
});

test('isLocale narrows known locales', () => {
  assert.equal(isLocale('fa'), true);
  assert.equal(isLocale('en'), true);
  assert.equal(isLocale('de'), false);
});

test('localeTag returns a usable BCP-47 tag', () => {
  assert.equal(localeTag('fa'), 'fa-IR');
  assert.equal(localeTag('en'), 'en-US');
});

test('t() looks up a message', () => {
  assert.equal(t('en', 'play'), 'Play');
  assert.equal(t('fa', 'play'), 'پخش');
});

test('t() falls back to Persian for an unknown locale', () => {
  const bogus = 'zz' as Locale;
  assert.equal(t(bogus, 'play'), t('fa', 'play'));
});

test('every locale defines every key (no missing translations)', () => {
  const keys = Object.keys(messages[DEFAULT_LOCALE]);
  for (const locale of LOCALES) {
    for (const key of keys) {
      assert.ok(
        messages[locale][key as keyof typeof messages[typeof locale]],
        `missing ${locale}.${key}`,
      );
    }
  }
});
