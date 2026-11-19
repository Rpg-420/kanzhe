'use client';

/**
 * Cover-art accent, browser half.
 *
 * The picking itself lives in `@jamiomusic/core` (pure, tested under
 * `node --test`); this module only reads pixels out of a decoded cover and turns
 * the result into a CSS value.
 *
 * Deliberate choices:
 *  • the cover is drawn into a 48×48 canvas, so a 2000px JPEG costs one cheap
 *    downscale instead of 24M pixel reads;
 *  • `crossOrigin = 'anonymous'` is requested so a CORS-enabled host stays
 *    readable — and when a host is not CORS-enabled, `getImageData` throws, the
 *    catch returns null and the theme accent stays;
 *  • the previous accent is kept while the next cover decodes, so switching
 *    tracks cannot strobe the panel, and no CSS transition is added at all —
 *    `prefers-reduced-motion` has nothing to suppress.
 */
import { useEffect, useState } from 'react';
import { dominantAccentHex } from '@jamiomusic/core';

/** Pixels read per axis. Big enough for a stable histogram, small enough to be free. */
const SAMPLE = 48;

/**
 * The dominant readable colour of a loaded image, or null when there is none
 * (missing cover, tainted canvas, all-white/black artwork).
 */
export function coverAccent(img: HTMLImageElement): string | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = SAMPLE;
    canvas.height = SAMPLE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE);
    const { data } = ctx.getImageData(0, 0, SAMPLE, SAMPLE); // throws on a tainted canvas
    return dominantAccentHex(data);
  } catch {
    return null;
  }
}

/** The accent for a cover URL; null until one is known or when none can be read. */
export function useCoverAccent(url: string | null | undefined): string | null {
  const [accent, setAccent] = useState<string | null>(null);

  useEffect(() => {
    if (!url) {
      setAccent(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    const onLoad = () => {
      if (!cancelled) setAccent(coverAccent(img));
    };
    const onError = () => {
      if (!cancelled) setAccent(null);
    };
    img.addEventListener('load', onLoad);
    img.addEventListener('error', onError);
    img.src = url;
    return () => {
      cancelled = true;
      img.removeEventListener('load', onLoad);
      img.removeEventListener('error', onError);
    };
  }, [url]);

  return accent;
}

/** Scoped custom properties to spread onto the now-playing element. */
export type AccentStyle = React.CSSProperties & Record<'--jm-cover-accent', string>;

export function accentVars(accent: string | null): AccentStyle {
  return { '--jm-cover-accent': accent ?? 'var(--accent)' };
}
