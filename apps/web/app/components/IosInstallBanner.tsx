'use client';

import { useEffect, useState } from 'react';

const DISMISS_KEY = 'jm_ios_pwa_dismissed';

export function IosInstallBanner() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(DISMISS_KEY)) return;
      const ua = navigator.userAgent || '';
      const isIos = /iPad|iPhone|iPod/.test(ua) && !('MSStream' in window);
      const isStandalone = ('standalone' in navigator && (navigator as { standalone?: boolean }).standalone === true)
        || window.matchMedia?.('(display-mode: standalone)').matches;
      if (isIos && !isStandalone) setVisible(true);
    } catch {
      /* ignore */
    }
  }, []);

  if (!visible) return null;

  return (
    <div
      role="region"
      aria-label="نصب نسخه وب‌اپلیکیشن آیفون"
      style={{
        position: 'fixed',
        bottom: 82,
        insetInline: 12,
        zIndex: 45,
        background: 'var(--card, #12181d)',
        border: '1px solid var(--border, #26323a)',
        borderRadius: 14,
        padding: '10px 14px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        boxShadow: '0 10px 30px rgba(0,0,0,.35)',
        fontSize: 12.5,
      }}
    >
      <span style={{ color: 'var(--fg, #eef2f3)', lineHeight: 1.5 }}>
        برای نصب جمـیو روی آیفون: در سافاری روی <b>Share</b> بزنید و <b>Add to Home Screen</b> را انتخاب کنید.
      </span>
      <button
        type="button"
        onClick={() => {
          setVisible(false);
          try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* ignore */ }
        }}
        style={{
          background: 'transparent',
          border: '1px solid var(--border, #26323a)',
          color: 'var(--muted, #9aa6ad)',
          borderRadius: 8,
          padding: '4px 9px',
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        بستن
      </button>
    </div>
  );
}
