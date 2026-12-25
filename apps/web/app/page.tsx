'use client';

import { useEffect, useState } from 'react';
import KanzheHome from './kanzhe-home';
import { useLocale } from './i18n';
import { t } from '@kanzhe/core';

/**
 * The home screen is entirely client-driven: every frame of it comes from the API
 * after mount, so its server render is only a skeleton that mirrors the Pro
 * layout (greeting row, quick picks, hero, rails).
 */
export default function HomePage() {
  const { locale } = useLocale();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  if (!mounted) {
    return (
      <main aria-busy="true" style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <p
          role="status"
          style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' }}
        >
          {t(locale, 'loading')}
        </p>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }} aria-hidden="true">
          <div className="kz-skel" style={{ width: 240, height: 30 }} />
          <div className="kz-skel" style={{ width: 200, height: 38, borderRadius: 999 }} />
        </div>
        <div className="kz-skel" style={{ height: 38 }} aria-hidden="true" />
        <div className="quick-grid" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="kz-skel" style={{ height: 58 }} />)}
        </div>
        <div className="kz-skel" style={{ height: 236 }} aria-hidden="true" />
        <div style={{ display: 'flex', gap: 12 }} aria-hidden="true">
          {[0, 1, 2, 3].map((i) => <div key={i} className="kz-skel" style={{ width: 176, height: 210, flex: 'none' }} />)}
        </div>
      </main>
    );
  }
  return <KanzheHome />;
}
