import { test } from 'node:test';
import assert from 'node:assert/strict';
import { silenceAwareCrossfade } from './waveform-crossfade';

test('silenceAwareCrossfade keeps the configured value without waveform data', () => {
  assert.equal(silenceAwareCrossfade(null, 6, 200), 6);
  assert.equal(silenceAwareCrossfade([], 6, 200), 6);
  assert.equal(silenceAwareCrossfade([1, 1], 6, 0), 6);
  assert.equal(silenceAwareCrossfade([1, 1], 0, 200), 0);
  assert.equal(silenceAwareCrossfade([1, 1], -3, 200), 0);
});

test('a quiet tail shortens the overlap, a loud tail keeps it', () => {
  const noisy = Array.from({ length: 100 }, (_, i) => (i < 80 ? 0.8 : 0.02));
  const loud = Array.from({ length: 100 }, () => 0.8);
  assert.ok(Math.abs(silenceAwareCrossfade(noisy, 6, 200) - 4.2) < 1e-9);
  assert.equal(silenceAwareCrossfade(loud, 6, 200), 6);
});
