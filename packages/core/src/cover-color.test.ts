import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCENT_BACKGROUND,
  ACCENT_MIN_CONTRAST,
  contrastRatio,
  dominantAccent,
  dominantAccentHex,
  ensureContrast,
  hexOf,
  relativeLuminance,
  type Rgb,
} from './cover-color';

/** Build a flat RGBA buffer from [r,g,b,(a)] runs. */
function pixels(...colours: Array<[number, number, number] | [number, number, number, number]>): number[] {
  const out: number[] = [];
  for (const [r, g, b, a = 255] of colours) out.push(r, g, b, a);
  return out;
}

const repeat = (rgba: number[], times: number): number[] =>
  Array.from({ length: times }, () => rgba).flat();

test('relative luminance and contrast match the WCAG definitions', () => {
  assert.equal(relativeLuminance({ r: 0, g: 0, b: 0 }), 0);
  assert.ok(Math.abs(relativeLuminance({ r: 255, g: 255, b: 255 }) - 1) < 1e-9);
  assert.ok(Math.abs(contrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }) - 21) < 1e-9);
  assert.equal(contrastRatio({ r: 90, g: 90, b: 90 }, { r: 90, g: 90, b: 90 }), 1);
});

test('hexOf pads and clamps every channel', () => {
  assert.equal(hexOf({ r: 255, g: 0, b: 8 }), '#ff0008');
  assert.equal(hexOf({ r: 300, g: -4, b: 12.6 }), '#ff000d');
});

test('a blank, transparent or grey cover yields no accent', () => {
  assert.equal(dominantAccent(repeat(pixels([255, 255, 255]), 40)), null, 'all white');
  assert.equal(dominantAccent(repeat(pixels([4, 4, 6]), 40)), null, 'all black');
  assert.equal(dominantAccent(repeat(pixels([128, 128, 128]), 40)), null, 'all grey');
  assert.equal(dominantAccent(repeat(pixels([200, 20, 20, 10]), 40)), null, 'transparent');
  assert.equal(dominantAccent([]), null, 'empty buffer');
  assert.equal(dominantAccent([255, 0]), null, 'truncated buffer');
  assert.equal(dominantAccent(pixels([255, 0, 0]), ACCENT_BACKGROUND, ACCENT_MIN_CONTRAST), null, 'far too few pixels');
});

test('the dominant coloured bin wins over a white background', () => {
  const accent = dominantAccent([...repeat(pixels([255, 255, 255]), 60), ...repeat(pixels([220, 40, 40]), 8)]);
  assert.ok(accent, 'red should survive a white background');
  assert.ok(accent && accent.r > accent.g + 60 && accent.r > accent.b + 60, 'stays red');
});

test('a vivid minority beats a dull grey majority of the same lightness', () => {
  const accent = dominantAccent([...repeat(pixels([90, 96, 100]), 30), ...repeat(pixels([20, 120, 220]), 10)]);
  assert.ok(accent);
  assert.ok(accent && accent.b > accent.r, 'the blue is picked, not the grey');
});

test('a dark cover colour is lifted until it reads on the player', () => {
  const accent = dominantAccent(repeat(pixels([0, 0, 139]), 30));
  assert.ok(accent, 'navy is a real accent');
  assert.ok(contrastRatio(accent, ACCENT_BACKGROUND) >= ACCENT_MIN_CONTRAST);
  assert.ok(accent.b > accent.r, 'the hue survives the lift');
});

test('ensureContrast leaves a readable colour alone and returns null when hopeless', () => {
  const bright: Rgb = { r: 240, g: 60, b: 60 };
  assert.deepEqual(ensureContrast(bright, ACCENT_BACKGROUND), bright);
  // A dim red is lifted — same hue, readable.
  const lifted = ensureContrast({ r: 120, g: 10, b: 10 }, ACCENT_BACKGROUND);
  assert.ok(lifted);
  assert.ok(lifted && contrastRatio(lifted, ACCENT_BACKGROUND) >= ACCENT_MIN_CONTRAST);
  // Pure black against pure black cannot reach 21:1 by mixing.
  assert.equal(ensureContrast({ r: 0, g: 0, b: 0 }, { r: 0, g: 0, b: 0 }, 21), null);
});

test('the histogram is deterministic', () => {
  const buffer = [...repeat(pixels([255, 255, 255]), 20), ...repeat(pixels([30, 160, 90]), 20)];
  assert.equal(dominantAccentHex(buffer), dominantAccentHex(buffer));
  assert.match(dominantAccentHex(buffer) ?? '', /^#[0-9a-f]{6}$/);
});

test('an image whose only colour is white has no hex accent', () => {
  assert.equal(dominantAccentHex(repeat(pixels([250, 252, 255]), 16)), null);
});
