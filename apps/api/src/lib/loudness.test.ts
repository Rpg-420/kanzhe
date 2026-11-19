import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gainFactor, hasLoudness, PEAK_CEILING } from './loudness';

const close = (actual: number, expected: number, digits = 4) =>
  assert.ok(Math.abs(actual - expected) < 10 ** -digits, `${actual} ≠ ${expected}`);

test('gainFactor returns unity when the gain was never measured', () => {
  assert.equal(gainFactor(null), 1);
  assert.equal(gainFactor(undefined), 1);
  assert.equal(gainFactor(Number.NaN, 0.9), 1);
});

test('gainFactor applies the dB curve when there is no peak to bound it', () => {
  close(gainFactor(6), 1.9953);
  assert.equal(gainFactor(0), 1);
});

test('gainFactor never lets peak * factor exceed the ceiling (anti-clipping)', () => {
  const factor = gainFactor(12, 1);
  // +12 dB alone would be ~3.98x; the peak clamp holds it at 0.99.
  assert.ok(factor * 1 <= PEAK_CEILING + 1e-9, `${factor}`);
  close(factor, PEAK_CEILING / 1);

  const halfPeak = gainFactor(12, 0.5);
  close(halfPeak, PEAK_CEILING / 0.5);
  assert.ok(0.5 * halfPeak <= PEAK_CEILING + 1e-9);
});

test('gainFactor attenuates on negative gain and the peak clamp stays out of the way', () => {
  const factor = gainFactor(-6, 1);
  close(factor, 0.5012);
  assert.ok(factor < 1);
  assert.ok(1 * factor <= PEAK_CEILING);
});

test('gainFactor treats a zero/absent peak as unbounded', () => {
  close(gainFactor(6, 0), 1.9953);
  close(gainFactor(6, null), 1.9953);
});

test('hasLoudness requires a finite gain and a positive peak', () => {
  assert.equal(hasLoudness(-7.2, 0.98), true);
  assert.equal(hasLoudness(null, 0.98), false);
  assert.equal(hasLoudness(-7.2, 0), false);
  assert.equal(hasLoudness(-7.2, undefined), false);
});
