'use client';

/**
 * One safety net for every cover in the app.
 *
 * Covers are hotlinked from wherever a track was ingested, and those URLs rot:
 * a host blocks hotlinking, a file is deleted, a CDN renames a path. The
 * <img> then renders the browser's broken-image glyph, which looks worse than
 * no art at all. Rather than wrapping all ~15 next/image call sites, one
 * capture-phase listener swaps a failed image for the neutral placeholder.
 *
 * The element keeps its box, alt text and layout; only the source changes, and
 * a data flag stops an infinite error loop if the placeholder itself fails.
 */
import { useEffect } from 'react';

const PLACEHOLDER = '/cover-placeholder.svg';

export function ImageFallback() {
  useEffect(() => {
    const onError = (event: Event) => {
      const el = event.target;
      if (!(el instanceof HTMLImageElement) || el.dataset.fallback === '1') return;
      el.dataset.fallback = '1';
      el.src = PLACEHOLDER;
    };
    document.addEventListener('error', onError, true);
    return () => document.removeEventListener('error', onError, true);
  }, []);
  return null;
}
