'use client';

/**
 * First-entry brand beat for the web app: the animated avatar plays once while the
 * document finishes loading (fonts + hydration), then fades out over 300ms. A
 * session flag and the inline script in layout.tsx keep it from replaying on later
 * reloads, and framed pages (the /embed player) never show it.
 *
 * The motion is an SVG <img> (SMIL), so it adds no blocking JavaScript; under
 * prefers-reduced-motion <picture> swaps in the still frame instead.
 */
import { useEffect, useState } from 'react';

/** Shortest time the beat stays on screen, so a warm cache still feels intentional. */
const MIN_MS = 600;
/** Hard ceiling: the splash never holds the app hostage when `load` is slow. */
const MAX_MS = 1800;
/** Matches the overlay's 300ms fade in globals.css. */
const OUT_MS = 320;

export function BootSplash({ label }: { label: string }) {
  const [out, setOut] = useState(false);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    if (document.documentElement.getAttribute('data-boot') === 'skip') {
      setGone(true);
      return;
    }
    const started = performance.now();
    let outTimer = 0;
    let doneTimer = 0;
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      const wait = Math.max(0, MIN_MS - (performance.now() - started));
      outTimer = window.setTimeout(() => {
        setOut(true);
        doneTimer = window.setTimeout(() => setGone(true), OUT_MS);
      }, wait);
    };

    const release = () => {
      if (document.fonts) document.fonts.ready.then(finish, finish);
      else finish();
    };

    if (document.readyState === 'complete') release();
    else window.addEventListener('load', release, { once: true });
    const ceiling = window.setTimeout(finish, MAX_MS);

    return () => {
      window.clearTimeout(outTimer);
      window.clearTimeout(doneTimer);
      window.clearTimeout(ceiling);
      window.removeEventListener('load', release);
    };
  }, []);

  if (gone) return null;

  return (
    <div className={out ? 'jm-boot jm-boot--out' : 'jm-boot'} role="status" aria-live="polite" aria-label={label}>
      <picture>
        <source srcSet="/kanzhe-boot-still.svg" media="(prefers-reduced-motion: reduce)" />
        <img className="jm-boot-mark" src="/kanzhe-boot.svg" alt="" width={200} height={200} />
      </picture>
    </div>
  );
}
