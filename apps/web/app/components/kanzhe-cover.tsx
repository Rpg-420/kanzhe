'use client';

import { useState } from 'react';

/**
 * Cover artwork for the Kanzhe Pro cards: the real cover when it loads, and a
 * restrained print-inspired placeholder when the catalogue row has none or the
 * host is unreachable. The placeholder only uses theme tokens, so it follows
 * every palette and light/OLED mode.
 */
export function Cover({ src, alt = '', seed = '' }: { src?: string | null; alt?: string; seed?: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        className="cover-img"
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
      />
    );
  }
  let hash = 7;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  const h = Math.abs(hash);
  const cx = 46 + (h % 110);
  const cy = 58 + ((h >> 3) % 70);
  const r = 42 + ((h >> 5) % 26);
  const bar = 96 + ((h >> 7) % 56);
  return (
    <span className="cover-fallback" aria-hidden="true">
      <svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid slice">
        <rect width="200" height="200" fill="var(--card-hover)" />
        <circle cx={cx} cy={cy} r={r} fill="var(--accent)" opacity="0.55" />
        <rect x="0" y="132" width="200" height="68" fill="var(--card)" opacity="0.86" />
        <path d={`M0 142 L40 114 L82 142 L126 ${bar} L168 142 L200 124 L200 154 L0 154 Z`} fill="var(--border-strong)" />
        <line x1="20" y1="166" x2="180" y2="166" stroke="var(--muted)" strokeOpacity="0.35" strokeWidth="1.5" />
      </svg>
    </span>
  );
}
