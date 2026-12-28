import type { MessageKey } from '@kanzhe/core';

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
  /**
   * Keep the route but drop it from the rail/palette: used for a screen that is
   * a drill-down of another one (`/admin/metrics` lives inside «آمار و متریک»),
   * so the menu stops listing two entries for one job.
   */
  hidden?: boolean;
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
    items: [
      { id: 'dashboard', labelKey: 'adminTitle', href: '/admin' },
      // Control room: live alerts, counts, ops probes and the event timeline.
      // No module gate — every admin role lands on the screen it can read.
      { id: 'ops', labelKey: 'adminNavOps', href: '/admin/ops' },
      // Prioritized next-step list, scoped to what this admin may read.
      { id: 'assistant', labelKey: 'adminNavAssistant', href: '/admin/assistant' },
      // One queue for failed jobs, deliveries, downloads, replicas and 5xx.
      { id: 'errors', labelKey: 'adminNavErrors', href: '/admin/errors' },
      // Shared team to-dos + assistant suggestions promoted to tasks.
      { id: 'tasks', labelKey: 'adminNavTasks', href: '/admin/tasks' },
      // Global search lives in the palette; keep it in the registry so the
      // breadcrumb and page title resolve, but not in the rail.
      { id: 'search', labelKey: 'adminSearchTitle', href: '/admin/search', hidden: true },
      // One entry for analytics: the totals board and the ops/metrics board are
      // the same job, and the metrics route is linked from inside the page.
      { id: 'analytics', labelKey: 'adminNavAnalytics', href: '/admin/analytics', module: 'analytics' },
      { id: 'metrics', labelKey: 'adminNavMetrics', href: '/admin/metrics', module: 'analytics', hidden: true },
    ],
  },
  {
    id: 'content',
    titleKey: 'adminNavContent',
    items: [
      // Track editing, quarantine and track/playlist creation are one screen.
      { id: 'edits', labelKey: 'editTracks', href: '/admin/tracks', module: 'tracks', anyOf: [{ module: 'ingest', access: 'write' }] },
      { id: 'artists', labelKey: 'adminNavArtists', href: '/admin/artists', module: 'tracks' },
      { id: 'dups', labelKey: 'adminNavDuplicates', href: '/admin/duplicates', module: 'tracks' },
      // What the catalogue is missing, with a one-click repair for each gap.
      { id: 'health', labelKey: 'adminNavHealth', href: '/admin/health', module: 'tracks' },
      // Ops health: archive queues, worker freshness, stream-link health (API snapshot /admin/infra).
      { id: 'infra', labelKey: 'adminNavInfra', href: '/admin/infra', module: 'tracks' },
      // Auto-playlist rules live under the same permission as the track editor:
      // the API gates the whole module with `tracks:write`.
      { id: 'rules', labelKey: 'rulePlaylistsTitle', href: '/admin/rules', module: 'tracks', write: true },
      { id: 'podcasts', labelKey: 'adminNavPodcasts', href: '/admin/podcasts', module: 'ingest' },
      { id: 'playlists', labelKey: 'adminNavPlaylists', href: '/admin/playlists', module: 'tracks' },
      { id: 'comments', labelKey: 'adminNavComments', href: '/admin/comments', module: 'moderation' },
      // Persian/Latin artist alias pairs (routes.ts artist search uses them).
      { id: 'aliases', labelKey: 'adminNavAliases', href: '/admin/aliases', module: 'tracks' },
    ],
  },
  {
    id: 'ingest',
    titleKey: 'adminNavIngest',
    items: [
      { id: 'sources', labelKey: 'sourcesTitle', href: '/admin/sources', module: 'sources' },
      { id: 'downloads', labelKey: 'downloadsTitle', href: '/admin/downloads', module: 'downloads' },
      { id: 'jobs', labelKey: 'adminNavJobs', href: '/admin/jobs', module: 'jobs' },
    ],
  },
  {
    id: 'community',
    titleKey: 'adminNavCommunity',
    items: [
      { id: 'users', labelKey: 'adminNavUsers', href: '/admin/users', module: 'users' },
      // Role matrix + admin roster: visible to every admin (the roster inside
      // needs users:read; the API drops it otherwise).
      { id: 'access', labelKey: 'adminNavAccess', href: '/admin/access' },
      { id: 'reports', labelKey: 'adminNavReports', href: '/admin/reports', module: 'moderation' },
      { id: 'rooms', labelKey: 'adminNavRooms', href: '/admin/rooms', module: 'moderation' },
    ],
  },
  {
    id: 'system',
    titleKey: 'adminNavSystem',
    items: [
      { id: 'settings', labelKey: 'adminNavSettings', href: '/admin/settings', module: 'config' },
      { id: 'flags', labelKey: 'flagsTitle', href: '/admin/config', module: 'config' },
      { id: 'mail', labelKey: 'adminNavMail', href: '/admin/mail', module: 'config' },
      { id: 'campaigns', labelKey: 'adminNavCampaigns', href: '/admin/campaigns', module: 'config' },
      // In-app announcements shown on the profile page (no SMS/Telegram).
      { id: 'notices', labelKey: 'adminNavNotices', href: '/admin/notices', module: 'config' },
      // Live robots.txt / sitemap.xml preview for search engines.
      { id: 'seo', labelKey: 'adminNavSeo', href: '/admin/seo', module: 'config' },
      { id: 'branding', labelKey: 'adminNavBranding', href: '/admin/branding', module: 'config' },
      { id: 'approvals', labelKey: 'adminNavApprovals', href: '/admin/approvals', module: 'config' },
      { id: 'keys', labelKey: 'keysTitle', href: '/admin/keys', module: 'keys' },
      { id: 'webhooks', labelKey: 'webhooksTitle', href: '/admin/webhooks', module: 'webhooks' },
      // Archive coverage, gaps and missing-track requests (archive-transparency.ts).
      { id: 'archive', labelKey: 'adminNavArchive', href: '/admin/archive', module: 'config' },
      { id: 'storage', labelKey: 'adminNavStorage', href: '/admin/storage', module: 'config' },
      { id: 'backups', labelKey: 'adminNavBackups', href: '/admin/backups', module: 'backup' },
      { id: 'audit', labelKey: 'adminNavAudit', href: '/admin/audit', module: 'audit' },
    ],
  },
];
