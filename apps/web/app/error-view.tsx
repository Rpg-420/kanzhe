'use client';

/**
 * The body of every route-level `error.tsx`.
 *
 * Next mounts an error boundary per segment; the eight route files are one-line
 * wrappers around this so the copy, the retry button and the "back to the
 * player" escape hatch stay identical everywhere.
 */
import { useEffect } from 'react';
import Link from 'next/link';
import { useLocale } from './i18n';

export function RouteErrorView({ error, reset }: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { t } = useLocale();

  // The boundary swallows the throw; keep it in the console for the report.
  useEffect(() => { console.error(error); }, [error]);

  return (
    <main id="main" style={wrap}>
      <h1 style={title}>{t('errorPageTitle')}</h1>
      <p style={{ color: 'var(--muted)', marginTop: 0 }}>{t('errorPageBody')}</p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <button onClick={reset} style={btn}>{t('retryAction')}</button>
        <Link href="/" style={ghost}>{t('backToPlayer')}</Link>
      </div>
      {error.digest && <p style={{ color: 'var(--muted)', fontSize: 11, marginTop: 12 }} dir="ltr">{error.digest}</p>}
    </main>
  );
}

const wrap: React.CSSProperties = { maxWidth: 640, marginInline: 'auto', padding: '60px 20px' };
const title: React.CSSProperties = { fontSize: 26, margin: '0 0 10px' };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '9px 18px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const ghost: React.CSSProperties = { border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 8, padding: '8px 16px', textDecoration: 'none' };
