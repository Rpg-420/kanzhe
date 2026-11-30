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
    return (
      <main aria-busy="true">
        <p role="status" style={{ padding: 24, color: 'var(--muted)' }}>{t(locale, 'loading')}</p>
      </main>
    );
  }
  return <PlayerPage />;
}
