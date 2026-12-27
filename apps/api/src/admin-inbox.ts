/**
 * In-panel alert inbox.
 *
 * Alerts are derived live from row counts (open reports, pending approvals,
 * failed jobs, active maintenance, failed downloads). "Read" is therefore a
 * per-admin snapshot of the counts the admin has already seen: an alert is
 * unread when it is new or its count grew past the snapshot. The snapshot lives
 * in the Config table under `adminInboxSeen:<userId>` (no migration) and is
 * only ever served to that same admin.
 */
import { prisma } from './db';
import { can } from './acl';
import { currentMaintenanceState } from './maintenance-mode';

export type AlertTone = 'bad' | 'warn';

export interface AdminAlert {
  id: string;
  tone: AlertTone;
  count: number;
  href: string;
}

export interface InboxItem extends AdminAlert {
  unread: boolean;
}

export interface InboxView {
  alerts: InboxItem[];
  unread: number;
  total: number;
}

export function inboxSeenKey(userId: string): string {
  return `adminInboxSeen:${userId}`;
}

/** Parse a stored snapshot; broken or hand-edited values read as "nothing seen". */
export function parseInboxSeen(raw: string | null | undefined): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) out[key] = Math.trunc(value);
    }
    return out;
  } catch {
    return {};
  }
}

export function buildInbox(alerts: AdminAlert[], seen: Record<string, number>): InboxView {
  const items: InboxItem[] = alerts.map((a) => {
    const previous = seen[a.id];
    // A shrinking count (e.g. one of five reports resolved) is not new work;
    // only an unseen id or growth past the snapshot is unread.
    const unread = previous === undefined || a.count > previous;
    return { ...a, unread };
  });
  return { alerts: items, unread: items.filter((i) => i.unread).length, total: items.length };
}

export function snapshotSeen(alerts: AdminAlert[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const a of alerts) out[a.id] = a.count;
  return out;
}

export interface AlertReader {
  id: string;
  role: string;
  scopes?: string[];
}

/** Live alert feed, scoped to the modules the caller may read. */
export async function collectAdminAlerts(user: AlertReader): Promise<AdminAlert[]> {
  const alerts: AdminAlert[] = [];
  const checks: Array<Promise<void>> = [];
  if (can(user.role, 'moderation', 'read', user.scopes)) {
    checks.push(prisma.contentReport.count({ where: { status: 'OPEN' } }).then((count) => {
      if (count > 0) alerts.push({ id: 'reports', tone: 'warn', count, href: '/admin/reports' });
    }).catch(() => undefined));
  }
  if (can(user.role, 'config', 'read', user.scopes)) {
    checks.push(prisma.approval.count({ where: { status: 'PENDING' } }).then((count) => {
      if (count > 0) alerts.push({ id: 'approvals', tone: 'warn', count, href: '/admin/approvals' });
    }).catch(() => undefined));
    checks.push(currentMaintenanceState().then((state) => {
      if (state.active) alerts.push({ id: 'maintenance', tone: 'bad', count: 1, href: '/admin/settings' });
    }).catch(() => undefined));
  }
  if (can(user.role, 'jobs', 'read', user.scopes)) {
    checks.push(prisma.scheduledJob.count({ where: { lastStatus: 'FAILED' } }).then((count) => {
      if (count > 0) alerts.push({ id: 'jobs', tone: 'bad', count, href: '/admin/jobs' });
    }).catch(() => undefined));
  }
  if (can(user.role, 'downloads', 'read', user.scopes)) {
    checks.push(prisma.downloadTask.count({ where: { status: 'FAILED' } }).then((count) => {
      if (count > 0) alerts.push({ id: 'downloads', tone: 'bad', count, href: '/admin/downloads' });
    }).catch(() => undefined));
  }
  await Promise.all(checks);
  alerts.sort((a, b) => (a.tone === b.tone ? a.id.localeCompare(b.id) : a.tone === 'bad' ? -1 : 1));
  return alerts;
}
