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
      { id: 'users', labelKey: 'adminNavUsers', hash: '#admin-users' },
      { id: 'edits', labelKey: 'editTracks', hash: '#admin-edits' },
      { id: 'quarantine', labelKey: 'adminNavQuarantine', hash: '#admin-quarantine' },
      { id: 'dups', labelKey: 'adminNavDuplicates', hash: '#admin-dups' },
      { id: 'backups', labelKey: 'adminNavBackups', hash: '#admin-backups' },
      { id: 'jobs', labelKey: 'adminNavJobs', hash: '#admin-jobs' },
      { id: 'audit', labelKey: 'adminNavAudit', hash: '#admin-audit' },
    ],
  },
];
