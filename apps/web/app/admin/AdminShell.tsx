'use client';

/**
 * Admin shell — the chrome around every /admin route: the grouped sidebar, the
 * panel heading, the shared status line, and the session gate that keeps a
 * module from mounting before the caller's permissions are known.
 *
 * Navigation items are real routes; an item is only shown when the caller can
 * read that module. The API still authorizes every request, so hiding here is
 * about not offering a dead end.
 */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LocaleToggle, useLocale } from '../i18n';
import { ResourceMessage } from '../resource-state';
import { ADMIN_NAV_GROUPS, type AdminNavGroup } from './modules';
import { useAdmin } from './admin-context';
import { btnGhost, headerRow, msgStyle, wrap } from './admin-ui';

const shellStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '220px minmax(0, 1fr)',
  gap: 24,
  maxWidth: 1120,
  marginInline: 'auto',
  padding: '28px 20px 90px',
  alignItems: 'start',
};
const navStyle: React.CSSProperties = { position: 'sticky', top: 16, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 12 };
const navGroupTitle: React.CSSProperties = { fontSize: 11, color: 'var(--muted)', margin: '10px 0 6px', textTransform: 'uppercase' as const };
const navItem: React.CSSProperties = { display: 'block', padding: '7px 10px', borderRadius: 8, color: 'var(--fg)', textDecoration: 'none', fontSize: 14 };
const contentStyle: React.CSSProperties = { minWidth: 0 };
const twoFaBannerStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  flexWrap: 'wrap',
  padding: '10px 12px',
  marginBottom: 14,
  border: '1px solid var(--danger, #e5484d)',
  borderRadius: 10,
  background: 'rgba(229, 72, 77, 0.08)',
  fontSize: 13,
};

/** Privileged roles are asked to enrol in 2FA; the banner never blocks a route. */
const TWO_FA_ROLES = ['editor', 'moderator', 'superadmin'];

export function AdminShell({ children }: { children: React.ReactNode }) {
  const { locale, t: tr } = useLocale();
  const pathname = usePathname();
  const { canRead, canWrite, session, msg, role, totpEnabled } = useAdmin();
  const needTwoFactor = TWO_FA_ROLES.includes(role) && totpEnabled !== true;
  const twoFaText = locale === 'fa'
    ? 'هشدار: رمز دو مرحله‌ای حساب شما فعّال نیست. حساب‌های دارای نقش مدیریتی باید رمز دو مرحله‌ای را فعّال کنند.'
    : 'Warning: two-factor authentication is not enabled on your account. Privileged roles must enable 2FA.';
  const twoFaLink = locale === 'fa' ? 'رفتن به تنظیمات امنیتی' : 'Go to security settings';

  return (
    <div style={shellStyle}>
      <nav aria-label={tr('adminNavLabel')} style={navStyle}>
        {ADMIN_NAV_GROUPS.map((group: AdminNavGroup) => {
          const items = group.items.filter((item) => {
            const gated = !item.module || (item.write ? canWrite(item.module) : canRead(item.module));
            return gated || (item.anyOf?.some((cap) =>
              cap.access === 'write' ? canWrite(cap.module) : canRead(cap.module)) ?? false);
          });
          if (items.length === 0) return null;
          return (
            <div key={group.id}>
              <div style={navGroupTitle}>{tr(group.titleKey)}</div>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 2 }}>
                {items.map((item) => {
                  const active = pathname === item.href;
                  return (
                    <li key={item.id}>
                      <Link
                        href={item.href}
                        aria-current={active ? 'page' : undefined}
                        style={{
                          ...navItem,
                          background: active ? 'var(--bg)' : 'transparent',
                          fontWeight: active ? 700 : 400,
                          color: active ? 'var(--accent)' : 'var(--fg)',
                        }}
                      >
                        {tr(item.labelKey, item.params)}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>
      <div style={contentStyle}>
        <main id="main" style={wrap}>
          <header style={headerRow}>
            <h1 style={{ fontSize: 26, margin: 0 }}>{tr('adminTitle')}</h1>
            <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <LocaleToggle style={btnGhost} />
              <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
            </span>
          </header>
          {msg && <p style={msgStyle} role="status" aria-live="polite">{msg}</p>}
          {needTwoFactor && (
            <div style={twoFaBannerStyle} role="status" aria-live="polite">
              <span>{twoFaText}</span>
              <Link href="/profile/security" style={{ color: 'var(--accent)', fontWeight: 700 }}>
                {twoFaLink}
              </Link>
            </div>
          )}
          {session.anonymous ? (
            <p style={{ color: 'var(--muted)' }}>{tr('adminNeedsLogin')}</p>
          ) : session.checking ? (
            <p style={{ color: 'var(--muted)' }}>{tr('loading')}</p>
          ) : session.ready ? (
            children
          ) : (
            <ResourceMessage status={session.status} error={session.error} retry={session.retry} />
          )}
          <p style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('adminFooter')}</p>
        </main>
      </div>
    </div>
  );
}
