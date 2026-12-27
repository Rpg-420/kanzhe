import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fillCountDays, growth } from './analytics-growth';

test('growth reports delta and one-decimal percent', () => {
  assert.deepEqual(growth(15, 10), { current: 15, previous: 10, delta: 5, percent: 50 });
  assert.deepEqual(growth(10, 10), { current: 10, previous: 10, delta: 0, percent: 0 });
  assert.deepEqual(growth(3, 4), { current: 3, previous: 4, delta: -1, percent: -25 });
  assert.deepEqual(growth(2, 3), { current: 2, previous: 3, delta: -1, percent: -33.3 });
});

test('growth returns null percent when the previous window is empty', () => {
  assert.deepEqual(growth(5, 0), { current: 5, previous: 0, delta: 5, percent: null });
  assert.deepEqual(growth(0, 0), { current: 0, previous: 0, delta: 0, percent: null });
});

test('growth tolerates non-finite and negative input', () => {
  assert.deepEqual(growth(Number.NaN, 4), { current: 0, previous: 4, delta: -4, percent: -100 });
  assert.deepEqual(growth(6, Number.POSITIVE_INFINITY), { current: 6, previous: 0, delta: 6, percent: null });
  assert.deepEqual(growth(-3, -2), { current: 0, previous: 0, delta: 0, percent: null });
});

test('fillCountDays emits one point per day ending today, filling gaps with zero', () => {
  const out = fillCountDays(
    [{ day: '2026-03-21', count: 4 }, { day: '2026-03-18', count: 2 }, { day: '2026-03-01', count: 9 }],
    3,
    { year: 2026, month: 3, day: 21 },
  );
  assert.deepEqual(out, [
    { day: '2026-03-19', count: 0 },
    { day: '2026-03-20', count: 0 },
    { day: '2026-03-21', count: 4 },
  ]);
});

test('fillCountDays rolls across month boundaries', () => {
  const out = fillCountDays([{ day: '2026-03-01', count: 1 }], 3, { year: 2026, month: 3, day: 1 });
  assert.deepEqual(out.map((r) => r.day), ['2026-02-27', '2026-02-28', '2026-03-01']);
  assert.equal(out[2]?.count, 1);
});
