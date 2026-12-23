'use client';

import { useEffect, useState } from 'react';
import { useLocale } from '../i18n';
import { LocaleToggle } from '../i18n';

/**
 * Public status page shown while a scheduled maintenance window is active.
 * It performs no authenticated requests, so it stays reachable even when the
 * API is rejecting writes, and refreshes itself after a short delay.
 */
export default function MaintenancePage() {
  const { t: tr, num } = useLocale();
  const [seconds, setSeconds] = useState(30);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSeconds((value) => {
        if (value <= 1) {
          window.location.reload();
          return 30;
        }
        return value - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <main id="main" className="jm-page" style={{ maxWidth: 640, margin: '10vh auto', padding: '0 20px' }}>
      <section
        style={{
          background: 'var(--card)',
          border: '1px solid var(--border)',
          borderRadius: 16,
          padding: 28,
          display: 'grid',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
          <span style={{ color: 'var(--accent-text)', fontWeight: 800, fontSize: 12 }}>Radio Kanzhe</span>
          <LocaleToggle />
        </div>
        <h1 style={{ margin: 0, fontSize: 24 }}>{tr('maintenanceTitle')}</h1>
        <p style={{ margin: 0, color: 'var(--muted)', lineHeight: 1.9 }}>{tr('maintenanceBody')}</p>
        <p role="status" aria-live="polite" style={{ margin: 0, color: 'var(--accent-text)', fontSize: 13 }}>
          {tr('maintenanceRetry')}: {num(seconds)}s
        </p>
      </section>
    </main>
  );
}
