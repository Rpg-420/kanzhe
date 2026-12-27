/**
 * Admin command surface — the two feeds behind the control room:
 *
 *   • GET /api/v1/admin/search        one query across users, tracks, artists
 *                                     and playlists. Every group is gated by
 *                                     the caller's own permission, so the
 *                                     search never reveals a row from a module
 *                                     the caller cannot read.
 *   • GET /api/v1/admin/ops/overview  one rounded picture of what needs
 *                                     attention: alert feed, scoped counters,
 *                                     recent audit activity, maintenance state
 *                                     and the existing ops probes. A section
 *                                     is null (not empty) when the caller may
 *                                     not read its module.
 *
 * Both routes are read-only and deliberately Config-free. They compose what
 * already exists instead of duplicating it: the alert rules mirror
 * /admin/alerts, the probes come from collectOpsMetrics().
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { can, hasAnyAdmin } from './acl';
import { collectOpsMetrics, type OpsMetrics } from './ops-metrics';
import { currentMaintenanceState } from './maintenance-mode';

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 120;
/** Rows per group: the search page is a jump pad, not a report. */
export const SEARCH_GROUP_LIMIT = 6;
/** Rows on the control-room activity timeline. */
export const OPS_ACTIVITY_LIMIT = 12;

export type SearchGroupId = 'users' | 'tracks' | 'artists' | 'playlists';

export interface SearchItem {
  id: string;
  title: string;
  subtitle?: string;
  href: string;
}

export interface SearchGroup {
  id: SearchGroupId;
  items: SearchItem[];
  /** How many rows matched in total, so the UI can say "6 of 43". */
  total: number;
}

export interface SearchResponse {
  query: string;
  groups: SearchGroup[];
}

export type OpsAlertTone = 'bad' | 'warn';

export interface OpsAlert {
  id: string;
  tone: OpsAlertTone;
  count: number;
  href: string;
}

export interface OpsActivityRow {
  id: string;
  action: string;
  actorEmail: string | null;
  targetType: string | null;
  targetId: string | null;
  createdAt: string;
}

export interface OpsCounts {
  users?: number;
  tracks?: number;
  openReports?: number;
  pendingApprovals?: number;
  pendingIngest?: number;
  failedJobs?: number;
  failedDownloads?: number;
}

export interface OpsOverviewResponse {
  generatedAt: string;
  alerts: OpsAlert[];
  counts: OpsCounts;
  activity: OpsActivityRow[] | null;
  ops: OpsMetrics | null;
  maintenance: {
    active: boolean;
    mode: 'readonly' | 'full';
    until: string | null;
    message: string;
  } | null;
}

/**
 * Collapse whitespace and cap the length. Returns '' for anything shorter than
 * SEARCH_MIN_LENGTH so the route can answer with an empty result rather than
 * running four LIKE scans for a single keystroke.
 */
export function normalizeSearchQuery(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length < SEARCH_MIN_LENGTH) return '';
  return collapsed.slice(0, SEARCH_MAX_LENGTH);
}

/** Bad alerts first, then warn, then stable by id (matches /admin/alerts). */
export function sortOpsAlerts(alerts: OpsAlert[]): OpsAlert[] {
  return [...alerts].sort((a, b) => (a.tone === b.tone ? a.id.localeCompare(b.id) : a.tone === 'bad' ? -1 : 1));
}

/** The admin screen that owns a track row; the tracks page reads ?q=. */
export function trackSearchHref(title: string): string {
  return `/admin/tracks?q=${encodeURIComponent(title)}`;
}

export function userSearchHref(id: string): string {
  return `/admin/users/${encodeURIComponent(id)}`;
}

async function searchUsers(q: string): Promise<SearchGroup> {
  const where = {
    OR: [
      { displayName: { contains: q, mode: 'insensitive' as const } },
      { email: { contains: q, mode: 'insensitive' as const } },
      { username: { contains: q, mode: 'insensitive' as const } },
      { phone: { contains: q } },
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: SEARCH_GROUP_LIMIT,
      select: { id: true, displayName: true, email: true, username: true, role: true },
    }),
    prisma.user.count({ where }),
  ]);
  return {
    id: 'users',
    total,
    items: rows.map((row) => ({
      id: row.id,
      title: row.displayName,
      subtitle: [row.username ? `@${row.username}` : null, row.email, row.role].filter(Boolean).join(' · '),
      href: userSearchHref(row.id),
    })),
  };
}

async function searchTracks(q: string): Promise<SearchGroup> {
  const where = {
    OR: [
      { title: { contains: q, mode: 'insensitive' as const } },
      { artistName: { contains: q, mode: 'insensitive' as const } },
      { slug: { contains: q, mode: 'insensitive' as const } },
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.track.findMany({
      where,
      orderBy: [{ title: 'asc' }, { id: 'asc' }],
      take: SEARCH_GROUP_LIMIT,
      select: { id: true, title: true, artistName: true, slug: true, hiddenFromPublic: true },
    }),
    prisma.track.count({ where }),
  ]);
  return {
    id: 'tracks',
    total,
    items: rows.map((row) => ({
      id: row.id,
      title: row.title,
      subtitle: row.artistName + (row.hiddenFromPublic ? ' · پنهان' : ''),
      href: trackSearchHref(row.title),
    })),
  };
}

async function searchArtists(q: string): Promise<SearchGroup> {
  const where = {
    OR: [
      { name: { contains: q, mode: 'insensitive' as const } },
      { slug: { contains: q, mode: 'insensitive' as const } },
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.artist.findMany({
      where,
      orderBy: [{ name: 'asc' }],
      take: SEARCH_GROUP_LIMIT,
      select: { id: true, name: true, slug: true, verified: true, _count: { select: { tracks: true } } },
    }),
    prisma.artist.count({ where }),
  ]);
  return {
    id: 'artists',
    total,
    items: rows.map((row) => ({
      id: row.id,
      title: row.name,
      subtitle: `${row._count.tracks} ترک${row.verified ? ' · تأییدشده' : ''}`,
      href: `/admin/artists?q=${encodeURIComponent(row.name)}`,
    })),
  };
}

async function searchPlaylists(q: string): Promise<SearchGroup> {
  const where = { title: { contains: q, mode: 'insensitive' as const } };
  const [rows, total] = await Promise.all([
    prisma.playlist.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: SEARCH_GROUP_LIMIT,
      select: {
        id: true, title: true, isPublic: true, isAuto: true,
        owner: { select: { displayName: true } },
        _count: { select: { items: true } },
      },
    }),
    prisma.playlist.count({ where }),
  ]);
  return {
    id: 'playlists',
    total,
    items: rows.map((row) => ({
      id: row.id,
      title: row.title,
      subtitle: [
        row.owner?.displayName,
        `${row._count.items} ترک`,
        row.isAuto ? 'خودکار' : row.isPublic ? 'عمومی' : 'خصوصی',
      ].filter(Boolean).join(' · '),
      href: `/admin/playlists?q=${encodeURIComponent(row.title)}`,
    })),
  };
}

export async function registerAdminCommandRoutes(app: FastifyInstance): Promise<void> {
  /* ── Global search ──────────────────────────────────────────────────── */

  app.get('/api/v1/admin/search', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasAnyAdmin(user.role, user.scopes)) return reply.code(403).send({ error: 'unauthorized' });
    const q = normalizeSearchQuery((req.query as { q?: unknown } | undefined)?.q);
    if (!q) return { query: '', groups: [] } satisfies SearchResponse;

    const tasks: Array<Promise<SearchGroup | null>> = [];
    if (can(user.role, 'users', 'read', user.scopes)) tasks.push(searchUsers(q).catch(() => null));
    if (can(user.role, 'tracks', 'read', user.scopes)) {
      tasks.push(searchTracks(q).catch(() => null));
      tasks.push(searchArtists(q).catch(() => null));
      tasks.push(searchPlaylists(q).catch(() => null));
    }
    const groups = (await Promise.all(tasks)).filter((g): g is SearchGroup => g !== null && g.items.length > 0);
    return { query: q, groups } satisfies SearchResponse;
  });

  /* ── Control room overview ──────────────────────────────────────────── */

  app.get('/api/v1/admin/ops/overview', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasAnyAdmin(user.role, user.scopes)) return reply.code(403).send({ error: 'unauthorized' });

    const canUsers = can(user.role, 'users', 'read', user.scopes);
    const canTracks = can(user.role, 'tracks', 'read', user.scopes);
    const canModeration = can(user.role, 'moderation', 'read', user.scopes);
    const canConfig = can(user.role, 'config', 'read', user.scopes);
    const canJobs = can(user.role, 'jobs', 'read', user.scopes);
    const canDownloads = can(user.role, 'downloads', 'read', user.scopes);
    const canIngest = can(user.role, 'ingest', 'read', user.scopes);
    const canAudit = can(user.role, 'audit', 'read', user.scopes);
    const canAnalytics = can(user.role, 'analytics', 'read', user.scopes);

    const alerts: OpsAlert[] = [];
    const counts: OpsCounts = {};
    let maintenance: OpsOverviewResponse['maintenance'] = null;
    const checks: Array<Promise<void>> = [];

    if (canUsers) {
      checks.push(prisma.user.count().then((n) => { counts.users = n; }).catch(() => undefined));
    }
    if (canTracks) {
      checks.push(prisma.track.count().then((n) => { counts.tracks = n; }).catch(() => undefined));
    }
    if (canModeration) {
      checks.push(prisma.contentReport.count({ where: { status: 'OPEN' } }).then((count) => {
        counts.openReports = count;
        if (count > 0) alerts.push({ id: 'reports', tone: 'warn', count, href: '/admin/reports' });
      }).catch(() => undefined));
    }
    if (canConfig) {
      checks.push(prisma.approval.count({ where: { status: 'PENDING' } }).then((count) => {
        counts.pendingApprovals = count;
        if (count > 0) alerts.push({ id: 'approvals', tone: 'warn', count, href: '/admin/approvals' });
      }).catch(() => undefined));
      checks.push(currentMaintenanceState().then((state) => {
        maintenance = {
          active: state.active,
          mode: state.mode,
          until: state.until,
          message: state.message,
        };
        if (state.active) alerts.push({ id: 'maintenance', tone: 'bad', count: 1, href: '/admin/settings' });
      }).catch(() => undefined));
    }
    if (canJobs) {
      checks.push(prisma.scheduledJob.count({ where: { lastStatus: 'FAILED' } }).then((count) => {
        counts.failedJobs = count;
        if (count > 0) alerts.push({ id: 'jobs', tone: 'bad', count, href: '/admin/jobs' });
      }).catch(() => undefined));
    }
    if (canDownloads) {
      checks.push(prisma.downloadTask.count({ where: { status: 'FAILED' } }).then((count) => {
        counts.failedDownloads = count;
        if (count > 0) alerts.push({ id: 'downloads', tone: 'bad', count, href: '/admin/downloads' });
      }).catch(() => undefined));
    }
    if (canIngest) {
      checks.push(prisma.ingestJob.count({ where: { status: 'PENDING' } }).then((count) => {
        counts.pendingIngest = count;
      }).catch(() => undefined));
    }

    const activityTask: Promise<OpsActivityRow[] | null> = canAudit
      ? prisma.auditLog.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: OPS_ACTIVITY_LIMIT,
        select: { id: true, action: true, actorEmail: true, targetType: true, targetId: true, createdAt: true },
      }).then((rows) => rows.map((row) => ({
        id: row.id,
        action: row.action,
        actorEmail: row.actorEmail,
        targetType: row.targetType,
        targetId: row.targetId,
        createdAt: row.createdAt.toISOString(),
      }))).catch(() => null)
      : Promise.resolve(null);

    const opsTask: Promise<OpsMetrics | null> = canAnalytics
      ? collectOpsMetrics().catch(() => null)
      : Promise.resolve(null);

    const [, activity, ops] = await Promise.all([
      Promise.all(checks),
      activityTask,
      opsTask,
    ]);

    return {
      generatedAt: new Date().toISOString(),
      alerts: sortOpsAlerts(alerts),
      counts,
      activity,
      ops,
      maintenance,
    } satisfies OpsOverviewResponse;
  });
}
