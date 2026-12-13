import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  JALALI_WEEKDAYS,
  formatJalali,
  formatJalaliNumeric,
  isLeapJalaliYear,
  jalaliMonthLength,
  jalaliWeekday,
  jalaliYearOfTehran,
  jalaliYearStartUtc,
  toGregorian,
  toJalali,
} from './jalali';

// Verified Nowruz anchors (Tehran midnight expressed in UTC): the boundary
// moves between March 20 and 21, which a Gregorian Jan 1 window gets wrong.
test('jalaliYearStartUtc matches known Nowruz instants', () => {
  assert.equal(jalaliYearStartUtc(1403).toISOString(), '2024-03-19T20:30:00.000Z');
  assert.equal(jalaliYearStartUtc(1404).toISOString(), '2025-03-20T20:30:00.000Z');
  assert.equal(jalaliYearStartUtc(1405).toISOString(), '2026-03-20T20:30:00.000Z');
  assert.equal(jalaliYearStartUtc(1406).toISOString(), '2027-03-20T20:30:00.000Z');
});

test('year start round-trips through jalaliYearOfTehran', () => {
  for (let y = 1390; y <= 1420; y += 1) {
    const start = jalaliYearStartUtc(y);
    assert.equal(jalaliYearOfTehran(start), y, `start of ${y}`);
    assert.equal(jalaliYearOfTehran(new Date(start.getTime() - 1)), y - 1, `instant before ${y}`);
    const next = jalaliYearStartUtc(y + 1);
    assert.equal(jalaliYearOfTehran(new Date(next.getTime() - 1)), y, `last instant of ${y}`);
  }
});

test('Tehran offset decides the year, not UTC midnight', () => {
  // 2024-03-19 20:30 UTC is Nowruz in Tehran (00:00 local).
  assert.equal(jalaliYearOfTehran(new Date('2024-03-19T20:29:59.999Z')), 1402);
  assert.equal(jalaliYearOfTehran(new Date('2024-03-19T20:30:00.000Z')), 1403);
  // Gregorian New Year sits mid-Jalali-year.
  assert.equal(jalaliYearOfTehran(new Date('2026-01-01T00:00:00.000Z')), 1404);
});

// The anchors below were taken from the platform's own Persian calendar
// (`Intl.DateTimeFormat('en-US-u-ca-persian')`), so the Borkowski
// implementation is checked against an independent one, not against itself.
test('toJalali matches the platform Persian calendar on known days', () => {
  assert.deepEqual(toJalali(new Date(2024, 2, 19)), { jy: 1402, jm: 12, jd: 29 });
  assert.deepEqual(toJalali(new Date(2024, 2, 20)), { jy: 1403, jm: 1, jd: 1 });
  assert.deepEqual(toJalali(new Date(2025, 2, 20)), { jy: 1403, jm: 12, jd: 30 });
  assert.deepEqual(toJalali(new Date(2026, 2, 21)), { jy: 1405, jm: 1, jd: 1 });
  assert.deepEqual(toJalali(new Date(2026, 8, 16)), { jy: 1405, jm: 6, jd: 25 });
});

test('Gregorian ⇄ Jalali round-trips every day of a decade', () => {
  const start = new Date(2016, 0, 1);
  for (let i = 0; i < 3653; i += 1) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const j = toJalali(day);
    const back = toGregorian(j.jy, j.jm, j.jd);
    assert.equal(
      `${back.getFullYear()}-${back.getMonth()}-${back.getDate()}`,
      `${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`,
      `round trip ${day.toDateString()}`,
    );
  }
});

test('Jalali leap rule drives the length of Esfand', () => {
  for (let jm = 1; jm <= 6; jm += 1) assert.equal(jalaliMonthLength(1405, jm), 31, `month ${jm}`);
  for (let jm = 7; jm <= 11; jm += 1) assert.equal(jalaliMonthLength(1405, jm), 30, `month ${jm}`);
  // 1403/12/30 exists (the platform calendar says 2025-03-20 is 1403/12/30) …
  assert.equal(isLeapJalaliYear(1403), true);
  assert.equal(jalaliMonthLength(1403, 12), 30);
  // … and 1404's Esfand stops at 29.
  assert.equal(isLeapJalaliYear(1404), false);
  assert.equal(jalaliMonthLength(1404, 12), 29);
});

test('Persian week starts on Saturday and dates read in Persian', () => {
  // 2026-03-21 is a Saturday: the first day of the Persian week.
  assert.equal(jalaliWeekday(new Date(2026, 2, 21)), 0);
  assert.equal(jalaliWeekday(new Date(2026, 2, 27)), 6);
  assert.equal(formatJalali(new Date(2026, 2, 21)), '۱ فروردین ۱۴۰۵');
  assert.equal(formatJalali(new Date(2026, 2, 21), { weekday: true }), 'شنبه، ۱ فروردین ۱۴۰۵');
  assert.equal(formatJalaliNumeric(new Date(2026, 2, 21)), '۱۴۰۵/۰۱/۰۱');
  assert.equal(JALALI_WEEKDAYS[0], 'شنبه');
});
