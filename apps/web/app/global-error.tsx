'use client';

/**
 * Last-resort boundary: this replaces the *root layout* when rendering blows up
 * outside it, so it must ship its own `<html>`/`<body>`, its own styles (no
 * globals.css, no font variable) and cannot use the locale provider. The locale
 * still comes from the cookie so a Persian reader gets Persian.
 *
 * The hard-coded font stack below is intentional: this document never receives
 * the root layout's `vazirmatnVariable` class, and importing globals.css here
 * would defeat the point of a self-contained last-resort boundary. System fonts
 * are the only fallback available to it.
 */
import { DEFAULT_LOCALE, LOCALE_COOKIE, dir, localeTag, resolveLocale, t } from '@jamiomusic/core';

function cookieLocale() {
  if (typeof document === 'undefined') return DEFAULT_LOCALE;
  const match = new RegExp(`${LOCALE_COOKIE}=([^;]+)`).exec(document.cookie);
  return resolveLocale(match?.[1] ?? null);
}

export default function GlobalError({ error, reset }: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const locale = cookieLocale();
  return (
    <html lang={localeTag(locale)} dir={dir(locale)}>
      <body style={{ margin: 0, background: '#0b0d10', color: '#f2f4f8', fontFamily: "'Segoe UI', Tahoma, sans-serif" }}>
        <main style={wrap}>
          <h1 style={title}>{t(locale, 'errorPageTitle')}</h1>
          <p style={{ color: '#9aa3ad', marginTop: 0 }}>{t(locale, 'errorPageBody')}</p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button onClick={reset} style={btn}>{t(locale, 'retryAction')}</button>
            {/* A full navigation: a broken render tree cannot be routed out of. */}
            <a href="/" style={ghost}>{t(locale, 'backToPlayer')}</a>
          </div>
          {error.digest && <p style={{ color: '#9aa3ad', fontSize: 11, marginTop: 12 }} dir="ltr">{error.digest}</p>}
        </main>
      </body>
    </html>
  );
}

const wrap: React.CSSProperties = { maxWidth: 640, marginInline: 'auto', padding: '60px 20px' };
const title: React.CSSProperties = { fontSize: 26, margin: '0 0 10px' };
const btn: React.CSSProperties = { background: '#1db9a3', color: '#04211d', border: 'none', borderRadius: 8, padding: '9px 18px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const ghost: React.CSSProperties = { border: '1px solid #23282f', color: '#f2f4f8', borderRadius: 8, padding: '8px 16px', textDecoration: 'none' };
