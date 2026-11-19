import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WAVEFORM_MAX_BINS,
  WAVEFORM_MIN_BAR_HEIGHT,
  sanitizeWaveform,
  waveformColumns,
} from './waveform';

const bins = (n: number, value: number) => Array.from({ length: n }, () => value);

test('sanitizeWaveform rounds and clamps the API payload', () => {
  assert.deepEqual(sanitizeWaveform([0, 42.6, 100, -3, 140]), [0, 43, 100, 0, 100]);
});

test('sanitizeWaveform refuses anything that is not a real bin list', () => {
  assert.equal(sanitizeWaveform(null), null);
  assert.equal(sanitizeWaveform('wave'), null);
  assert.equal(sanitizeWaveform([]), null);
  assert.equal(sanitizeWaveform([1, 2, Number.NaN]), null);
  assert.equal(sanitizeWaveform([1, '2']), null);
  assert.equal(sanitizeWaveform(bins(WAVEFORM_MAX_BINS + 1, 1)), null);
});

test('a full bin paints the full height, silence keeps the 2px line', () => {
  const [loud, silent] = waveformColumns([100, 0], 100, 40);
  assert.equal(loud.height, 40);
  assert.equal(loud.y, 0);
  assert.equal(silent.height, WAVEFORM_MIN_BAR_HEIGHT);
  assert.equal(silent.y, 40 - WAVEFORM_MIN_BAR_HEIGHT);
});

test('bar heights are proportional to the bins', () => {
  const columns = waveformColumns([50, 25, 0], 30, 40);
  assert.equal(columns[0]?.height, 20);
  assert.equal(columns[1]?.height, 10);
  assert.equal(columns[2]?.height, 2);
});

test('200 bins tile the strip left to right without overlapping', () => {
  const columns = waveformColumns(bins(200, 60), 600, 30, 0, { gap: 1 });
  assert.equal(columns.length, 200);
  assert.equal(columns[0]?.x, 0);
  assert.equal(columns[0]?.width, 2); // 3px slot, 1px gap
  assert.equal(columns[199]?.x, 597);
  for (let i = 1; i < columns.length; i += 1) {
    const previous = columns[i - 1];
    const current = columns[i];
    assert.ok(previous && current);
    assert.ok(current.x >= previous.x + previous.width, 'columns must not overlap');
  }
});

test('a strip narrower than its bin count still draws at least 1px bars', () => {
  for (const column of waveformColumns(bins(200, 80), 100, 24)) assert.ok(column.width >= 1);
});

test('the playhead splits played from remaining at the column centre', () => {
  const columns = waveformColumns(bins(10, 50), 100, 20, 0.5);
  assert.equal(columns.filter((c) => c.played).length, 5);
  assert.equal(columns[4]?.played, true);
  assert.equal(columns[5]?.played, false);

  const start = waveformColumns(bins(10, 50), 100, 20, 0);
  assert.equal(start.filter((c) => c.played).length, 0);

  const end = waveformColumns(bins(10, 50), 100, 20, 1);
  assert.equal(end.filter((c) => c.played).length, 10);
});

test('progress outside 0…1 and a NaN are clamped instead of throwing', () => {
  assert.equal(waveformColumns(bins(4, 10), 40, 10, 4).every((c) => c.played), true);
  assert.equal(waveformColumns(bins(4, 10), 40, 10, -2).some((c) => c.played), false);
  assert.equal(waveformColumns(bins(4, 10), 40, 10, Number.NaN).some((c) => c.played), false);
});

test('a zero-sized strip or an empty bin list yields no columns', () => {
  assert.deepEqual(waveformColumns(bins(10, 10), 0, 20), []);
  assert.deepEqual(waveformColumns(bins(10, 10), 100, 0), []);
  assert.deepEqual(waveformColumns([], 100, 20), []);
});

test('a minHeight larger than the strip is clipped to the strip', () => {
  const [column] = waveformColumns([0], 10, 4, 0, { minHeight: 50 });
  assert.equal(column?.height, 4);
  assert.equal(column?.y, 0);
});
