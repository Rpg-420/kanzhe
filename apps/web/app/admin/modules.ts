import type { MessageKey } from '@jamiomusic/core';

/**
 * Admin module registry — the single source of truth for the /admin sidebar.
 *
 * Groups of navigable sections. The overview group maps straight onto the
 * analytics section (`#admin-analytics`); every other group item deep-links to
 * a real `<section id="...">` rendered by the admin page. When the panel grows
 * sub-routes (`/admin/[module]`), both the nav and the page read from here.
 */
export interface AdminNavItem {
  id: string;
  labelKey: MessageKey;
  hash: string;
  params?: Record<string, string | number>;
}

export interface AdminNavGroup {
  id: string;
  titleKey: MessageKey;
  items: AdminNavItem[];
}

export const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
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
