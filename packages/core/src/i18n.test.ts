import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  dir,
  formatDate,
  formatDateTime,
  formatMessage,
  formatNumber,
  isLocale,
  localeTag,
  LOCALE_COOKIE,
  resolveLocale,
  t,
  messages,
  LOCALES,
  DEFAULT_LOCALE,
  type Locale,
} from './i18n';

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

test('catalog sources contain no duplicate keys', () => {
  const source = readFileSync(new URL('./messages.ts', import.meta.url), 'utf8');
  const catalogKeys = (startMarker: string, endMarker: string): string[] => {
    const start = source.indexOf(startMarker);
    assert.notEqual(start, -1, `missing catalog start: ${startMarker}`);
    const end = source.indexOf(endMarker, start + startMarker.length);
    assert.notEqual(end, -1, `missing catalog end: ${endMarker}`);
    return [...source.slice(start + startMarker.length, end).matchAll(
      /^ {2}(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:/gm,
    )].map((match) => match[1] ?? match[2] ?? match[3]);
  };

  for (const [locale, start, end] of [
    ['fa', 'const fa = {', 'export type MessageKey'],
    ['en', 'const en: Record<MessageKey, string> = {', 'export const messages'],
  ] as const) {
    const keys = catalogKeys(start, end);
    const duplicates = [...new Set(keys.filter((key, index) => keys.indexOf(key) !== index))];
    assert.deepEqual(duplicates, [], `${locale} catalog contains duplicate keys`);
  }
});

test('every placeholder in a Persian message also exists in English', () => {
  const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [key, fa] of Object.entries(messages.fa)) {
    const en = messages.en[key as keyof typeof messages.en];
    assert.deepEqual(placeholders(en), placeholders(fa), `placeholders differ for ${key}`);
  }
});

test('t() fills {placeholders} and keeps unknown ones visible', () => {
  assert.equal(t('fa', 'queueTitle', { n: '۳' }), 'صف پخش (۳)');
  assert.equal(t('en', 'queueTitle', { n: '3' }), 'Queue (3)');
  assert.equal(formatMessage('{a} + {b}', { a: 1 }), '1 + {b}');
});

test('formatNumber speaks the locale’s digits', () => {
  assert.equal(formatNumber('fa', 1234), '۱٬۲۳۴');
  assert.equal(formatNumber('en', 1234), '1,234');
  assert.equal(formatNumber('fa', 0.75), '۰٫۷۵'); // Persian decimal separator
  assert.equal(formatNumber('en', 1234, { useGrouping: false }), '1234');
  assert.equal(formatNumber('fa', 1234, { useGrouping: false }), '۱۲۳۴');
  assert.equal(formatNumber('fa', 1234, { useGrouping: true }), '۱٬۲۳۴');
});

test('formatDate renders Jalali for fa and Gregorian for en', () => {
  const iso = '2026-10-28T12:00:00Z';
  assert.equal(formatDate('fa', iso), '۱۴۰۵/۰۸/۰۶');
  assert.equal(formatDate('en', iso), '10/28/2026');
  assert.equal(formatDate('fa', 'not-a-date'), 'تاریخ نامعتبر');
  assert.equal(formatDate('en', 'not-a-date'), 'Invalid date');
  assert.ok(formatDateTime('en', iso).includes('2026'));
});

test('resolveLocale accepts only supported values and names the cookie', () => {
  assert.equal(LOCALE_COOKIE, 'jm_locale');
  assert.equal(resolveLocale('en'), 'en');
  assert.equal(resolveLocale('fa'), 'fa');
  for (const junk of [undefined, null, '', 'de', 'EN', '   ', 'en US', 'Robert); drop tables']) {
    assert.equal(resolveLocale(junk), DEFAULT_LOCALE);
  }
});
