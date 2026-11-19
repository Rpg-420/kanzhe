import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickVariant, qualityRung, type StreamVariantLike } from './variant-picker';

const ladder: StreamVariantLike[] = [
  { id: 'mid', bitrate: 160 },
  { id: 'low', bitrate: 96 },
  { id: 'high', bitrate: 320 },
];

test('qualityRung maps effectiveType to a rung', () => {
  assert.equal(qualityRung({ effectiveType: 'slow-2g' }), 'low');
  assert.equal(qualityRung({ effectiveType: '2g' }), 'low');
  assert.equal(qualityRung({ effectiveType: '3g' }), 'middle');
  assert.equal(qualityRung({ effectiveType: '4g' }), 'high');
  assert.equal(qualityRung({}), 'high');
  assert.equal(qualityRung(null), 'high');
  assert.equal(qualityRung(undefined), 'high');
});

test('qualityRung sends unknown shapes to the high rung', () => {
  for (const type of ['5g', 'wifi', '', '   ', 'nonsense']) {
    assert.equal(qualityRung({ effectiveType: type }), 'high', type);
  }
  assert.equal(qualityRung({ effectiveType: 3 as unknown as string }), 'high');
});

test('saveData outranks every estimate', () => {
  assert.equal(qualityRung({ effectiveType: '4g', saveData: true }), 'low');
  assert.equal(qualityRung({ effectiveType: '2g', saveData: false }), 'low');
  assert.equal(qualityRung({ saveData: true }), 'low');
});

test('pickVariant chooses the highest bitrate on 4g', () => {
  assert.equal(pickVariant(ladder, { effectiveType: '4g' })?.id, 'high');
  assert.equal(pickVariant(ladder, {})?.id, 'high', 'absent hint means highest');
  assert.equal(pickVariant(ladder)?.id, 'high');
});

test('pickVariant chooses the lowest bitrate on 2g or with saveData', () => {
  assert.equal(pickVariant(ladder, { effectiveType: '2g' })?.id, 'low');
  assert.equal(pickVariant(ladder, { effectiveType: 'slow-2g' })?.id, 'low');
  assert.equal(pickVariant(ladder, { effectiveType: '4g', saveData: true })?.id, 'low');
});

test('pickVariant chooses the middle bitrate on 3g', () => {
  assert.equal(pickVariant(ladder, { effectiveType: '3g' })?.id, 'mid');
  // Two tiers have no middle: 3g takes the cheaper half rather than the best one.
  assert.equal(pickVariant([{ id: 'a', bitrate: 128 }, { id: 'b', bitrate: 320 }], { effectiveType: '3g' })?.id, 'a');
  assert.equal(pickVariant(
    [{ id: 'd', bitrate: 320 }, { id: 'c', bitrate: 192 }, { id: 'b', bitrate: 128 }, { id: 'a', bitrate: 64 }],
    { effectiveType: '3g' },
  )?.id, 'b');
});

test('pickVariant returns a single variant whatever the rung', () => {
  const one = [{ id: 'only', bitrate: 192 }];
  for (const type of ['slow-2g', '2g', '3g', '4g', undefined]) {
    assert.equal(pickVariant(one, { effectiveType: type })?.id, 'only');
  }
});

test('pickVariant never throws on an empty or garbage list', () => {
  assert.equal(pickVariant([]), null);
  assert.equal(pickVariant(null), null);
  assert.equal(pickVariant(undefined), null);
  assert.equal(pickVariant('nope' as unknown as StreamVariantLike[]), null);
  assert.equal(pickVariant([null, undefined, 42, 'x', {}, [], { id: '' }, { id: '   ', bitrate: 3 }] as unknown as StreamVariantLike[]), null);
  assert.equal(pickVariant([{ id: 'bad', bitrate: Number.NaN }, { id: 'neg', bitrate: -1 }]), null);
  assert.equal(pickVariant([{ id: 'str', bitrate: '320' as unknown as number }]), null);
});

test('pickVariant ignores unplayable rows but keeps the good ones', () => {
  const mixed = [null, { id: 'ok', bitrate: 128 }, { id: '', bitrate: 999 }, { id: 'nan', bitrate: Number.NaN }];
  assert.equal(pickVariant(mixed as unknown as StreamVariantLike[], { effectiveType: '4g' })?.id, 'ok');
});

test('pickVariant is stable: highest bitrate wins ties, id breaks them', () => {
  const tied: StreamVariantLike[] = [
    { id: 'zeta', bitrate: 256 },
    { id: 'alpha', bitrate: 256 },
    { id: 'mid', bitrate: 128 },
  ];
  assert.equal(pickVariant(tied)?.id, 'alpha');
  // The same input twice, and the input reordered, must agree.
  assert.equal(pickVariant(tied)?.id, pickVariant(tied)?.id);
  const shuffled = [tied[2], tied[1], tied[0]];
  assert.equal(pickVariant(shuffled)?.id, 'alpha');
});

test('pickVariant does not mutate the caller list', () => {
  const copy = ladder.map((v) => ({ ...v }));
  pickVariant(ladder, { effectiveType: '3g' });
  assert.deepEqual(ladder, copy);
});
