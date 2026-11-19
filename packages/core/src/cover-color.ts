/**
 * Cover-art accent — a dominant, readable colour picked from raw pixels.
 *
 * Pure on purpose: the caller hands in a flat RGBA array (the canvas in the web
 * app reads it, which is the only browser-bound part), so this runs and is
 * tested under plain `node --test` with no DOM.
 *
 * "Dominant" is a coarse histogram (4 bits per channel → 4096 bins), not a full
 * quantiser: a cover is 48×48 after downscaling, so the cheap version costs
 * microseconds and cannot block a frame. Bins that cannot be read as text on the
 * dark player — near-white, near-black, or nearly grey — never win, and the
 * winner is lifted until it clears WCAG AA against the player background, or
 * dropped (the caller keeps the theme accent) when it cannot.
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** WCAG AA for normal text. */
export const ACCENT_MIN_CONTRAST = 4.5;
/** The player's card background (--card #14171c); the accent must read on it. */
export const ACCENT_BACKGROUND: Rgb = { r: 20, g: 23, b: 28 };

/** 4 bits per channel: 16 levels each, 4096 buckets. */
const BITS = 4;
const SHIFT = 8 - BITS;
const ALPHA_FLOOR = 128;
/** Below this size an image has too few pixels to trust a histogram. */
const MIN_PIXELS = 4;

/** Unreadable bands: pastel/near-white, near-black, and near-grey. */
const MIN_LIGHTNESS = 0.12;
const MAX_LIGHTNESS = 0.9;
const MIN_SATURATION = 0.2;

const clamp255 = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));

/** WCAG relative luminance of an 8-bit sRGB colour. */
export function relativeLuminance({ r, g, b }: Rgb): number {
  const channel = (value: number): number => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio, 1 (identical) … 21 (black on white). */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** HSL lightness/saturation of a colour, 0…1 — only what the filter needs. */
function lightnessAndSaturation({ r, g, b }: Rgb): { l: number; s: number } {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const l = (max + min) / 2;
  const denom = 1 - Math.abs(2 * l - 1);
  const s = denom === 0 ? 0 : (max - min) / denom;
  return { l, s };
}

/** `#rrggbb` — the only form a CSS custom property can carry. */
export function hexOf({ r, g, b }: Rgb): string {
  const part = (value: number): string => clamp255(value).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

/**
 * Push a colour away from the background until it clears `minContrast`.
 * Against the dark player this means lightening; the hue is preserved by
 * scaling all three channels, which keeps the accent recognisably "that cover".
 * Returns null when even an almost-white version would not clear the bar.
 */
export function ensureContrast(
  colour: Rgb,
  background: Rgb = ACCENT_BACKGROUND,
  minContrast = ACCENT_MIN_CONTRAST,
): Rgb | null {
  const base = { r: clamp255(colour.r), g: clamp255(colour.g), b: clamp255(colour.b) };
  if (contrastRatio(base, background) >= minContrast) return base;

  // Move toward white on a dark background, toward black on a light one.
  const toward = relativeLuminance(background) > 0.5 ? 0 : 255;
  const maxMix = 0.92;
  for (let mix = 0.05; mix <= maxMix + 1e-9; mix += 0.05) {
    const candidate: Rgb = {
      r: clamp255(base.r + (toward - base.r) * mix),
      g: clamp255(base.g + (toward - base.g) * mix),
      b: clamp255(base.b + (toward - base.b) * mix),
    };
    if (contrastRatio(candidate, background) >= minContrast) return candidate;
  }
  return null;
}

interface Bucket {
  count: number;
  r: number;
  g: number;
  b: number;
}

/**
 * The dominant readable colour in a flat RGBA buffer, or null when the image
 * has nothing usable (all white/black/grey/transparent, empty or malformed).
 */
export function dominantAccent(
  pixels: ArrayLike<number>,
  background: Rgb = ACCENT_BACKGROUND,
  minContrast = ACCENT_MIN_CONTRAST,
): Rgb | null {
  if (!pixels || pixels.length < MIN_PIXELS * 4) return null;

  const buckets = new Map<number, Bucket>();
  let counted = 0;

  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < ALPHA_FLOOR) continue; // transparent pixels are padding
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const { l, s } = lightnessAndSaturation({ r, g, b });
    if (l > MAX_LIGHTNESS || l < MIN_LIGHTNESS || s < MIN_SATURATION) continue;

    const key = ((r >> SHIFT) << (BITS * 2)) | ((g >> SHIFT) << BITS) | (b >> SHIFT);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.count += 1;
      bucket.r += r;
      bucket.g += g;
      bucket.b += b;
    } else {
      buckets.set(key, { count: 1, r, g, b });
    }
    counted += 1;
  }

  if (counted < MIN_PIXELS) return null;

  // Count wins; saturation breaks a tie so a flat sky does not beat a vivid detail.
  let best: Bucket | null = null;
  let bestSaturation = 0;
  for (const bucket of buckets.values()) {
    const average: Rgb = {
      r: bucket.r / bucket.count,
      g: bucket.g / bucket.count,
      b: bucket.b / bucket.count,
    };
    const saturation = lightnessAndSaturation(average).s;
    if (!best || bucket.count > best.count || (bucket.count === best.count && saturation > bestSaturation)) {
      best = bucket;
      bestSaturation = saturation;
    }
  }
  if (!best) return null;

  return ensureContrast(
    { r: best.r / best.count, g: best.g / best.count, b: best.b / best.count },
    background,
    minContrast,
  );
}

/** Convenience for callers that only need the CSS value. */
export function dominantAccentHex(pixels: ArrayLike<number>): string | null {
  const accent = dominantAccent(pixels);
  return accent ? hexOf(accent) : null;
}
