import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampEqBand, DEFAULT_AUDIO_PREFS, sanitizeAudioPrefs, EQ_PRESETS } from './prefs';

test('sanitizeAudioPrefs falls back to defaults for non-object JSON', () => {
  for (const raw of [null, undefined, 'x', 42, [1, 2], true]) {
    assert.deepEqual(sanitizeAudioPrefs(raw), DEFAULT_AUDIO_PREFS);
  }
});

test('sanitizeAudioPrefs keeps only offered crossfade values', () => {
  assert.equal(sanitizeAudioPrefs({ crossfade: 6 }).crossfade, 6);
  assert.equal(sanitizeAudioPrefs({ crossfade: '8' }).crossfade, 8, 'numeric string is accepted if offered');
  assert.equal(sanitizeAudioPrefs({ crossfade: 5 }).crossfade, 0, 'unoffered value is dropped');
  assert.equal(sanitizeAudioPrefs({ crossfade: NaN }).crossfade, 0);
  assert.equal(sanitizeAudioPrefs({ crossfade: 3 }, [0, 3]).crossfade, 3, 'custom choice list is honoured');
});

test('sanitizeAudioPrefs requires eqOn to be exactly true', () => {
  assert.equal(sanitizeAudioPrefs({ eqOn: true }).eqOn, true);
  for (const v of ['true', 1, {}]) assert.equal(sanitizeAudioPrefs({ eqOn: v }).eqOn, false);
});

test('sanitizeAudioPrefs clamps every band into ±12', () => {
  const out = sanitizeAudioPrefs({ bands: { low: 30, mid: -99, high: '4' } });
  assert.deepEqual(out.bands, { low: 12, mid: -12, high: 4 });
  assert.deepEqual(sanitizeAudioPrefs({ bands: { low: 'abc' } }).bands, { low: 0, mid: 0, high: 0 });
  assert.deepEqual(sanitizeAudioPrefs({ bands: 'nope' }).bands, DEFAULT_AUDIO_PREFS.bands);
  assert.deepEqual(sanitizeAudioPrefs({}).bands, DEFAULT_AUDIO_PREFS.bands);
});

test('clampEqBand maps any junk to a finite in-range gain', () => {
  assert.equal(clampEqBand(Infinity), 0);
  assert.equal(clampEqBand(undefined), 0);
  assert.equal(clampEqBand(-12.5), -12);
  assert.equal(clampEqBand(0), 0);
});

test('sanitizeAudioPrefs keeps only the known palettes', () => {
  assert.equal(sanitizeAudioPrefs({ theme: 'oled' }).theme, 'oled');
  assert.equal(sanitizeAudioPrefs({ theme: 'default' }).theme, 'default');
  assert.equal(sanitizeAudioPrefs({}).theme, 'default', 'older saved prefs have no theme');
  for (const junk of ['OLED', 'light', 'dark', '', 1, true, {}, [], null, 'oled ']) {
    assert.equal(sanitizeAudioPrefs({ theme: junk }).theme, 'default', String(junk));
  }
});

test('sanitizeAudioPrefs keeps theme even when the rest of the JSON is junk', () => {
  const out = sanitizeAudioPrefs({ theme: 'oled', crossfade: 99, bands: 'nope', eqOn: 'yes' });
  assert.equal(out.theme, 'oled');
  assert.equal(out.crossfade, 0);
  assert.deepEqual(out.bands, { low: 0, mid: 0, high: 0 });
  assert.equal(out.eqOn, false);
});

test('EQ_PRESETS provides valid within-limit bands for all presets', () => {
  for (const [name, bands] of Object.entries(EQ_PRESETS)) {
    assert.ok(bands.low >= -12 && bands.low <= 12, `${name} low in range`);
    assert.ok(bands.mid >= -12 && bands.mid <= 12, `${name} mid in range`);
    assert.ok(bands.high >= -12 && bands.high <= 12, `${name} high in range`);
  }
});
