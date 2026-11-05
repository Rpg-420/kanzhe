'use client';

/**
 * Admin shell — grouped section navigation for the /admin surface. The page
 * keeps its own `<main id="main">` (skip-link target); this adds the sidebar
 * grid around it and offers deep links to every real section via anchors.
 */
import { useLocale } from '../i18n';
import type { MessageKey } from '@jamiomusic/core';

interface AdminNavItem {
  id: string;
  labelKey: MessageKey;
  hash: string;
  params?: Record<string, string | number>;
}

interface AdminNavGroup {
  id: string;
  titleKey: MessageKey;
  items: AdminNavItem[];
}

const GROUPS: AdminNavGroup[] = [
  {
    id: 'overview',
    titleKey: 'adminNavOverview',
    items: [{ id: 'dashboard', labelKey: 'adminTitle', hash: '#admin-analytics' }],
  },
  {
    id: 'sections',
    titleKey: 'adminNavSections',
    items: [
      { id: 'analytics', labelKey: 'analyticsTitle', hash: '#admin-analytics' },
      { id: 'sources', labelKey: 'sourcesTitle', hash: '#admin-sources' },
      { id: 'ingest', labelKey: 'ingestTitle', hash: '#admin-ingest' },
      { id: 'downloads', labelKey: 'downloadsTitle', hash: '#admin-downloads' },
      { id: 'flags', labelKey: 'flagsTitle', hash: '#admin-flags' },
      { id: 'keys', labelKey: 'keysTitle', hash: '#admin-keys' },
      { id: 'webhooks', labelKey: 'webhooksTitle', hash: '#admin-webhooks' },
      { id: 'ledger', labelKey: 'ledgerTitle', hash: '#admin-ledger' },
      { id: 'users', labelKey: 'usersTitle', hash: '#admin-users', params: { n: 0 } },
      { id: 'edits', labelKey: 'editTracks', hash: '#admin-edits' },
      { id: 'quarantine', labelKey: 'quarantineTitle', hash: '#admin-quarantine', params: { n: 0 } },
      { id: 'dups', labelKey: 'duplicatesTitle', hash: '#admin-dups', params: { n: 0 } },
      { id: 'backups', labelKey: 'backupsTitle', hash: '#admin-backups', params: { n: 0 } },
      { id: 'jobs', labelKey: 'jobsTitle', hash: '#admin-jobs', params: { n: 0 } },
      { id: 'audit', labelKey: 'auditTitle', hash: '#admin-audit', params: { n: 0 } },
    ],
  },
];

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
        {GROUPS.map((group) => (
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
