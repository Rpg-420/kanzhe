import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jalaliYearOfTehran, jalaliYearStartUtc } from './jalali';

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