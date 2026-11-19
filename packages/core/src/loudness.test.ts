import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linearFactor, loudnessFactor, TRUE_PEAK_CEILING } from './loudness';

const close = (actual: number, expected: number, eps = 1e-6) =>
  assert.ok(Math.abs(actual - expected) < eps, `${actual} ≉ ${expected}`);

test('linearFactor converts decibels to a linear multiplier', () => {
  close(linearFactor(0), 1);
  close(linearFactor(-6), 0.5011872336);
  close(linearFactor(6), 1.995262315);
});

test('loudnessFactor is 1 without usable data', () => {
  for (const [db, peak] of [
    [undefined, 0.8],
    [null, 0.8],
    [-6, undefined],
    [-6, null],
    [NaN, 0.8],
    [-6, NaN],
    [Infinity, 0.8],
    [-6, 0],
    [-6, -0.5],
  ] as Array<[number | null | undefined, number | null | undefined]>) {
    assert.equal(loudnessFactor(db, peak), 1, `${String(db)} dB / peak ${String(peak)}`);
  }
});

test('a quiet track is lifted by its gain when the peak allows it', () => {
  // -6 dB on a quiet master: 0.5 * 0.5012 = 0.25, far below the ceiling.
  close(loudnessFactor(-6, 0.5), 0.5011872336);
});

test('a loud track is attenuated without touching the peak', () => {
  close(loudnessFactor(-12, 0.4), 0.2511886432);
});

test('the factor is clamped so peak × factor never exceeds the ceiling', () => {
  // +6 dB would need 1.995×, but a 0.6 peak only leaves 0.99/0.6 = 1.65×.
  close(loudnessFactor(6, 0.6), TRUE_PEAK_CEILING / 0.6);
  assert.ok(0.6 * loudnessFactor(6, 0.6) <= TRUE_PEAK_CEILING + 1e-12);
  // Even a unity gain is capped on a master that already peaks above the ceiling.
  close(loudnessFactor(0, 1), TRUE_PEAK_CEILING);
});

test('the clamp never inflates a factor that already fits', () => {
  close(loudnessFactor(-3, 0.2), linearFactor(-3));
});
