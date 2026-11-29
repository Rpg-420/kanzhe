import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areKeysCompatible, planDjTransition } from './dj-transition';

test('areKeysCompatible validates relative major/minor and adjacent Camelot keys', () => {
  // Relative keys (same number, different letter)
  assert.equal(areKeysCompatible('8A', '8B'), true);
  assert.equal(areKeysCompatible('4A', '4B'), true);

  // Adjacent keys (same letter, +/- 1)
  assert.equal(areKeysCompatible('8A', '9A'), true);
  assert.equal(areKeysCompatible('8A', '7A'), true);

  // 12 to 1 clock wrap-around
  assert.equal(areKeysCompatible('12A', '1A'), true);
  assert.equal(areKeysCompatible('1B', '12B'), true);

  // Incompatible keys
  assert.equal(areKeysCompatible('8A', '10A'), false);
  assert.equal(areKeysCompatible('8A', '3B'), false);

  // Unknown keys are considered neutral/compatible
  assert.equal(areKeysCompatible(undefined, '8A'), true);
  assert.equal(areKeysCompatible(null, null), true);
});

test('planDjTransition computes mix-in point and tempo ratio', () => {
  const plan = planDjTransition(
    { duration: 180, bpm: 120, key: '8A' },
    { duration: 200, bpm: 126, key: '8A' },
    { crossfadeSeconds: 8 },
  );

  assert.equal(plan.mixInPoint, 172);
  assert.equal(plan.crossfadeDuration, 8);
  assert.equal(plan.tempoRatio, 1.05);
  assert.equal(plan.harmonicMatch, true);
  assert.equal(plan.curve, 'equal_power');
});
