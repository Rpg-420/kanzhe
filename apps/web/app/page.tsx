'use client';

import { useEffect, useState } from 'react';
import PlayerPage from './home-view';
import { useLocale } from './i18n';
import { t } from '@jamiomusic/core';

/**
 * The home screen is entirely client-driven: every frame of it comes from the API
 * after mount, so its server render was only ever a loading spinner — and that
 * spinner is all the server could stream once the catalogue grew (the page segment
 * never arrived, and a hard load sat on «در حال بارگذاری…» forever while a
 * client-side navigation to the same route rendered perfectly).
 *
 * Mounting the view one tick later is the honest shape for a page like this: the
 * server sends a stable shell that hydrates immediately, then the view takes over.
 */
export default function HomePage() {
  const { locale } = useLocale();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  if (!mounted) {
    // A skeleton that mirrors the real layout (hero strip, then a rail of cards)
    // so the first paint does not jump when the view takes over. The loading
    // sentence stays for screen readers only.
    return (
      <main aria-busy="true" style={{ padding: 24, display: 'grid', gap: 18 }}>
        <p
          role="status"
          style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' }}
        >
          {t(locale, 'loading')}
        </p>
        <div className="jm-skeleton jm-skeleton-hero" aria-hidden="true" />
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }} aria-hidden="true">
          {[0, 1, 2, 3, 4].map((i) => <div key={i} className="jm-skeleton jm-skeleton-card" />)}
        </div>
      </main>
    );
  }
  return <PlayerPage />;
}
