/**
 * Admin assistant — turns the live operational snapshot into a short,
 * prioritized list of things to do next.
 *
 * Pure by design: the route collects whatever the caller is allowed to read and
 * passes it in; every rule here is a plain function over numbers and dates so
 * it can be unit-tested without a database. Each item carries an `id` that the
 * panel translates and a route to jump to; no copy lives in the API response.
 */

export type AssistantSeverity = 'bad' | 'warn' | 'info';

export interface AssistantItem {
  id: string;
  severity: AssistantSeverity;
  href: string;
  count: number;
}

export interface AssistantSnapshot {
  maintenanceActive?: boolean;
  failedJobs?: number;
  failedDownloads?: number;
  pendingIngest?: number;
  openReports?: number;
  pendingApprovals?: number;
  backupCount?: number;
  latestBackupAt?: string | null;
  /** Public tracks whose stream was never verified playable. */
  unverifiedStream?: number;
  /** Public tracks with a missing or placeholder cover. */
  noCover?: number;
}

export interface AssistantResult {
  items: AssistantItem[];
  healthy: boolean;
  generatedAt: string;
}

export const BACKUP_STALE_MS = 24 * 3600 * 1000;

const SEVERITY_RANK: Record<AssistantSeverity, number> = { bad: 0, warn: 1, info: 2 };

/**
 * Rules, in priority order. Undefined fields mean "the caller may not read
 * that module" and are skipped rather than treated as zero.
 */
export function buildAssistant(snapshot: AssistantSnapshot, now: number = Date.now()): AssistantResult {
  const items: AssistantItem[] = [];
  const push = (id: string, severity: AssistantSeverity, href: string, count = 1) => {
    items.push({ id, severity, href, count });
  };

  if (snapshot.maintenanceActive) push('maintenance', 'warn', '/admin/settings');
  if (typeof snapshot.failedJobs === 'number' && snapshot.failedJobs > 0) {
    push('jobs', 'bad', '/admin/jobs', snapshot.failedJobs);
  }
  if (typeof snapshot.failedDownloads === 'number' && snapshot.failedDownloads > 0) {
    push('downloads', 'bad', '/admin/downloads', snapshot.failedDownloads);
  }
  if (typeof snapshot.openReports === 'number' && snapshot.openReports > 0) {
    push('reports', 'warn', '/admin/reports', snapshot.openReports);
  }
  if (typeof snapshot.pendingApprovals === 'number' && snapshot.pendingApprovals > 0) {
    push('approvals', 'warn', '/admin/approvals', snapshot.pendingApprovals);
  }
  if (typeof snapshot.unverifiedStream === 'number' && snapshot.unverifiedStream > 0) {
    push('catalogue-unverified', 'warn', '/admin/health', snapshot.unverifiedStream);
  }
  if (typeof snapshot.noCover === 'number' && snapshot.noCover > 0) {
    push('catalogue-covers', 'info', '/admin/health', snapshot.noCover);
  }
  if (typeof snapshot.pendingIngest === 'number' && snapshot.pendingIngest > 0) {
    push('ingest', 'info', '/admin/downloads', snapshot.pendingIngest);
  }
  if (typeof snapshot.backupCount === 'number') {
    if (snapshot.backupCount === 0) {
      push('backup-none', 'warn', '/admin/backups');
    } else if (snapshot.backupCount > 0) {
      const latest = snapshot.latestBackupAt ? Date.parse(snapshot.latestBackupAt) : Number.NaN;
      // A missing or unparsable timestamp on an existing snapshot is treated as
      // stale: better one redundant check than a silently unverified backup.
      if (!Number.isFinite(latest) || now - latest > BACKUP_STALE_MS) {
        push('backup-stale', 'warn', '/admin/backups');
      }
    }
  }

  items.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  return {
    items,
    healthy: items.length === 0,
    generatedAt: new Date(now).toISOString(),
  };
}
