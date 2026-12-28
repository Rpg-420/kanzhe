import test from 'node:test';
import assert from 'node:assert/strict';
import { googleAvatarUrl, parseGoogleBirthday } from './oauth';

test('googleAvatarUrl keeps only https URLs and trims strings', () => {
  assert.equal(googleAvatarUrl('https://lh3.googleusercontent.com/a/abc=s96-c'), 'https://lh3.googleusercontent.com/a/abc=s96-c');
  assert.equal(googleAvatarUrl(' http://example.com/a.jpg '), null);
  assert.equal(googleAvatarUrl('javascript:alert(1)'), null);
  assert.equal(googleAvatarUrl('/relative.jpg'), null);
  assert.equal(googleAvatarUrl(''), null);
  assert.equal(googleAvatarUrl(123), null);
  assert.equal(googleAvatarUrl(null), null);
});

test('parseGoogleBirthday picks the first complete, valid past birthday', () => {
  assert.equal(
    parseGoogleBirthday({ birthdays: [{ date: { year: 1991, month: 9, day: 10 } }] }),
    '1991-09-10',
  );
  // Yearless birthdays cannot be shown meaningfully and are skipped.
  assert.equal(
    parseGoogleBirthday({
      birthdays: [
        { date: { month: 9, day: 10 } },
        { date: { year: 1985, month: 2, day: 28 } },
      ],
    }),
    '1985-02-28',
  );
  // Impossible calendar dates and future dates are refused.
  assert.equal(parseGoogleBirthday({ birthdays: [{ date: { year: 1991, month: 2, day: 30 } }] }), null);
  assert.equal(parseGoogleBirthday({ birthdays: [{ date: { year: 2999, month: 1, day: 1 } }] }), null);
  assert.equal(parseGoogleBirthday({ birthdays: [{ date: { year: 1850, month: 1, day: 1 } }] }), null);
  assert.equal(parseGoogleBirthday({}), null);
  assert.equal(parseGoogleBirthday(null), null);
});
