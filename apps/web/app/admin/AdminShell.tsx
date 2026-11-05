'use client';

/**
 * Admin shell — grouped section navigation for the /admin surface. The page
 * keeps its own `<main id="main">` (skip-link target); this adds the sidebar
 * grid around it and offers deep links to every real section via anchors.
 */
import { useLocale } from '../i18n';
import { ADMIN_NAV_GROUPS, type AdminNavGroup } from './modules';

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

export function AdminShell({ children }: { children: React.ReactNode }) {
  const { t: tr } = useLocale();
  return (
    <div style={shellStyle}>
      <nav aria-label={tr('adminNavLabel')} style={navStyle}>
        {ADMIN_NAV_GROUPS.map((group: AdminNavGroup) => (
          <div key={group.id}>
            <div style={navGroupTitle}>{tr(group.titleKey)}</div>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 2 }}>
              {group.items.map((item) => (
                <li key={item.id}>
                  <a href={item.hash} style={navItem}>
                    {tr(item.labelKey, item.params)}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div style={contentStyle}>{children}</div>
    </div>
  );
}
