import type { MessageKey } from '@jamiomusic/core';

/**
 * Admin module registry — the single source of truth for the /admin sidebar.
 *
 * Each item is a real route (one screen per module, so a screen loads only its
 * own endpoints). `module` names the permission the API gates that route with;
 * the shell hides an item the caller cannot read, but the API stays the source
 * of truth — hiding is presentation only.
 */
export interface AdminNavItem {
  id: string;
  labelKey: MessageKey;
  /** Route the item links to, e.g. `/admin/users`. */
  href: string;
  /** Permission module that gates the item (read). Omit = always visible. */
  module?: string;
  /** Require `write` on `module` instead of `read` (e.g. the rule builder). */
  write?: boolean;
  /**
   * Alternative capabilities that also make the item visible (OR). Used for
   * screens whose page accepts more than one permission.
   */
  anyOf?: Array<{ module: string; access?: 'read' | 'write' }>;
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
    items: [{ id: 'dashboard', labelKey: 'adminTitle', href: '/admin' }],
  },
  {
    id: 'sections',
    titleKey: 'adminNavSections',
    items: [
      { id: 'analytics', labelKey: 'analyticsTitle', href: '/admin/analytics', module: 'analytics' },
      { id: 'sources', labelKey: 'sourcesTitle', href: '/admin/sources', module: 'sources' },
      { id: 'downloads', labelKey: 'downloadsTitle', href: '/admin/downloads', module: 'downloads' },
      { id: 'flags', labelKey: 'flagsTitle', href: '/admin/config', module: 'config' },
      { id: 'branding', labelKey: 'adminNavBranding', href: '/admin/branding', module: 'config' },
      { id: 'keys', labelKey: 'keysTitle', href: '/admin/keys', module: 'keys' },
      { id: 'webhooks', labelKey: 'webhooksTitle', href: '/admin/webhooks', module: 'webhooks' },
      { id: 'users', labelKey: 'adminNavUsers', href: '/admin/users', module: 'users' },
      // Track editing, quarantine and track/playlist creation are one screen.
      { id: 'edits', labelKey: 'editTracks', href: '/admin/tracks', module: 'tracks', anyOf: [{ module: 'ingest', access: 'write' }] },
      { id: 'artists', labelKey: 'adminNavArtists', href: '/admin/artists', module: 'tracks' },
      { id: 'dups', labelKey: 'adminNavDuplicates', href: '/admin/duplicates', module: 'tracks' },
      { id: 'approvals', labelKey: 'adminNavApprovals', href: '/admin/approvals', module: 'config' },
      // Auto-playlist rules live under the same permission as the track editor:
      // the API gates the whole module with `tracks:write`.
      { id: 'rules', labelKey: 'rulePlaylistsTitle', href: '/admin/rules', module: 'tracks', write: true },
      { id: 'backups', labelKey: 'adminNavBackups', href: '/admin/backups', module: 'backup' },
      { id: 'podcasts', labelKey: 'adminNavPodcasts', href: '/admin/podcasts', module: 'ingest' },
      { id: 'jobs', labelKey: 'adminNavJobs', href: '/admin/jobs', module: 'jobs' },
      { id: 'metrics', labelKey: 'adminNavMetrics', href: '/admin/metrics', module: 'analytics' },
      { id: 'comments', labelKey: 'adminNavComments', href: '/admin/comments', module: 'tracks' },
      { id: 'rooms', labelKey: 'adminNavRooms', href: '/admin/rooms', module: 'users' },
      { id: 'audit', labelKey: 'adminNavAudit', href: '/admin/audit', module: 'audit' },
    ],
  },
];
