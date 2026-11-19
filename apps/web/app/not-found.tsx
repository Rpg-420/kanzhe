import Link from 'next/link';
import { cookies } from 'next/headers';
import { LOCALE_COOKIE, resolveLocale, t } from '@jamiomusic/core';

/**
 * 404 for an unknown route. A server component: the locale lives in a cookie the
 * server can read, so the copy is right on the first paint.
 */
export default async function NotFound() {
  const locale = resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  return (
    <main id="main" style={wrap}>
      <h1 style={title}>{t(locale, 'notFoundTitle')}</h1>
      <p style={{ color: 'var(--muted)', marginTop: 0 }}>{t(locale, 'notFoundBody')}</p>
      <Link href="/" style={ghost}>{t(locale, 'backToPlayer')}</Link>
    </main>
  );
}

const wrap: React.CSSProperties = { maxWidth: 640, marginInline: 'auto', padding: '60px 20px' };
const title: React.CSSProperties = { fontSize: 26, margin: '0 0 10px' };
const ghost: React.CSSProperties = { border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 8, padding: '8px 16px', textDecoration: 'none', display: 'inline-block' };
