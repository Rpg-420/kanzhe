'use client';

/**
 * /admin/ops — the control room.
 *
 * One read from `/admin/ops/overview`: the alert feed, every counter this
 * caller may see, the ops probes (backup freshness, relay, queues, backlogs)
 * and the recent audit timeline. Refreshes itself every 30 seconds and on
 * demand; the API scopes each section to the caller's own permissions, so a
 * missing section simply is not rendered.
 */
import { useEffect } from 'react';
import Link from 'next/link';
import type { MessageKey } from '@kanzhe/core';
import { useLocale } from '../../i18n';
import { IconRefresh } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { AdminLoading, AdminSection, Badge, EmptyState, Kpi, muted, srOnly } from '../admin-ui';

interface OpsAlert {
  id: string;
  tone: 'bad' | 'warn';
  count: number;
  href: string;
}

interface OpsActivityRow {
  id: string;
  action: string;
  actorEmail: string | null;
  targetType: string | null;
  targetId: string | null;
  createdAt: string;
}

interface OpsOverview {
  generatedAt: string;
  alerts: OpsAlert[];
  counts: {
    users?: number;
    tracks?: number;
    openReports?: number;
    pendingApprovals?: number;
    pendingIngest?: number;
    failedJobs?: number;
    failedDownloads?: number;
  };
  activity: OpsActivityRow[] | null;
  ops: {
    generatedAt: string;
    backup: { latestName: string | null; latestAt: string | null; ageSeconds: number | null; bytes: number | null; restorable: boolean };
    relay: { configured: boolean; ok: boolean; status: number | null; latencyMs: number | null };
    queue: { ytQueued: number; ytInflight: number; ytMaxQueue: number; ytMaxInflight: number; scheduledFailed: number; ingestPending: number };
    backlogs: { scrobblePending: number; scrobbleFailed: number; webhookFailed: number };
    coverage: { tileTracks: number };
  } | null;
  maintenance: { active: boolean; mode: 'readonly' | 'full'; until: string | null; message: string } | null;
}

/** One label per alert id from /admin/alerts (passed through by the overview). */
const ALERT_LABEL_KEYS: Record<string, MessageKey> = {
  reports: 'adminAlertReports',
  approvals: 'adminAlertApprovals',
  maintenance: 'adminAlertMaintenance',
  jobs: 'adminAlertJobs',
  downloads: 'adminAlertDownloads',
};

const REFRESH_MS = 30_000;

export default function AdminOpsPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead } = useAdmin();
  const overview = useResource<OpsOverview>('/admin/ops/overview');
  const refresh = overview.retry;

  // A control room that only updates on click is a screenshot. Poll while the
  // screen is mounted; useResource ignores the late answer after unmount.
  useEffect(() => {
    const timer = setInterval(() => refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const data = overview.data;

  const kpis: Array<{ id: string; labelKey: MessageKey; value: number; href: string; tone?: 'ok' | 'warn' | 'bad' }> = [];
  if (data) {
    const c = data.counts;
    if (c.users !== undefined) kpis.push({ id: 'users', labelKey: 'adminOpsUsers', value: c.users, href: '/admin/users' });
    if (c.tracks !== undefined) kpis.push({ id: 'tracks', labelKey: 'adminOpsTracks', value: c.tracks, href: '/admin/tracks' });
    if (c.openReports !== undefined) {
      kpis.push({ id: 'openReports', labelKey: 'adminOpsOpenReports', value: c.openReports, href: '/admin/reports', tone: c.openReports > 0 ? 'warn' : 'ok' });
    }
    if (c.pendingApprovals !== undefined) {
      kpis.push({ id: 'pendingApprovals', labelKey: 'adminOpsPendingApprovals', value: c.pendingApprovals, href: '/admin/approvals', tone: c.pendingApprovals > 0 ? 'warn' : 'ok' });
    }
    if (c.pendingIngest !== undefined) {
      kpis.push({ id: 'pendingIngest', labelKey: 'adminOpsPendingIngest', value: c.pendingIngest, href: '/admin/downloads', tone: c.pendingIngest > 0 ? 'warn' : 'ok' });
    }
    if (c.failedJobs !== undefined) {
      kpis.push({ id: 'failedJobs', labelKey: 'adminOpsFailedJobs', value: c.failedJobs, href: '/admin/jobs', tone: c.failedJobs > 0 ? 'bad' : 'ok' });
    }
    if (c.failedDownloads !== undefined) {
      kpis.push({ id: 'failedDownloads', labelKey: 'adminOpsFailedDownloads', value: c.failedDownloads, href: '/admin/downloads', tone: c.failedDownloads > 0 ? 'bad' : 'ok' });
    }
  }

  const ops = data?.ops ?? null;
  const backup = ops?.backup;
  const relay = ops?.relay;
  const queue = ops?.queue;
  const backlogs = ops?.backlogs;
  const backlogFailures = backlogs ? backlogs.scrobbleFailed + backlogs.webhookFailed : 0;

  return (
    <>
      <div className="adm-toolbar">
        <button
          type="button"
          className="adm-btn"
          data-size="sm"
          data-variant="ghost"
          onClick={() => overview.retry()}
          disabled={overview.status === 'loading'}
        >
          <IconRefresh size={14} />
          {tr('adminRefresh')}
        </button>
        <span className="adm-hint">
          {tr('adminOpsAutoRefresh')}
          {data ? ` · ${dateTime(data.generatedAt)}` : ''}
        </span>
      </div>

      <AdminLoading status={overview.status} hasData={data !== null} />
      <ResourceMessage status={overview.status} error={overview.error} retry={overview.retry} />

      {data && (
        <>
          <AdminSection
            title={tr('adminOpsAttention')}
            actions={<Badge tone={data.alerts.length > 0 ? 'warn' : 'ok'}>{num(data.alerts.length)}</Badge>}
          >
            {data.alerts.length === 0 ? (
              <EmptyState title={tr('adminOpsNoAlerts')} />
            ) : (
              <ul className="adm-list">
                {data.alerts.map((alert) => (
                  <li key={alert.id}>
                    <Link href={alert.href} className="adm-list-item">
                      <span>{tr(ALERT_LABEL_KEYS[alert.id] ?? 'adminAlertsLabel', { n: num(alert.count) })}</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Badge tone={alert.tone}>{num(alert.count)}</Badge>
                        <span aria-hidden="true" style={{ color: 'var(--muted)' }}>←</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </AdminSection>

          <AdminSection title={tr('adminOpsCountsTitle')}>
            {kpis.length === 0 ? (
              <p style={{ ...muted, margin: 0 }}>{tr('adminOpsNoPermission')}</p>
            ) : (
              <div className="adm-kpis" style={{ marginBottom: 0 }}>
                {kpis.map((kpi) => (
                  <Kpi
                    key={kpi.id}
                    label={tr(kpi.labelKey)}
                    value={num(kpi.value)}
                    href={kpi.href}
                    tone={kpi.tone}
                  />
                ))}
              </div>
            )}
          </AdminSection>

          {ops && backup && relay && queue && backlogs && (
            <AdminSection
              title={tr('adminOpsSystem')}
              actions={canRead('analytics') ? (
                <Link href="/admin/metrics" className="adm-btn" data-size="sm" data-variant="ghost">
                  {tr('adminOpsOpsLink')}
                </Link>
              ) : undefined}
            >
              <div className="adm-kpis" style={{ marginBottom: 0 }}>
                <Kpi
                  label={tr('adminOpsBackup')}
                  value={backup.latestName
                    ? (backup.restorable ? tr('adminOpsRestorable') : tr('adminOpsNotRestorable'))
                    : '—'}
                  hint={backup.latestAt ? dateTime(backup.latestAt) : tr('adminOpsBackupNone')}
                  tone={!backup.latestName ? 'warn' : backup.restorable ? 'ok' : 'bad'}
                  href="/admin/backups"
                />
                <Kpi
                  label={tr('adminOpsRelay')}
                  value={!relay.configured ? tr('adminOpsRelayNotConfigured') : relay.ok ? tr('adminOpsHealthy') : tr('adminOpsDegraded')}
                  hint={relay.configured && relay.latencyMs !== null ? tr('adminMs', { n: num(relay.latencyMs) }) : undefined}
                  tone={!relay.configured ? undefined : relay.ok ? 'ok' : 'bad'}
                />
                <Kpi
                  label={tr('adminOpsQueue')}
                  value={`${num(queue.ytQueued)} / ${num(queue.ytInflight)}`}
                  hint={tr('adminOpsYtMax', { queued: num(queue.ytMaxQueue), inflight: num(queue.ytMaxInflight) })}
                  tone={queue.ytMaxQueue > 0 && queue.ytQueued >= queue.ytMaxQueue ? 'warn' : 'ok'}
                  href="/admin/jobs"
                />
                <Kpi
                  label={tr('adminOpsBacklogs')}
                  value={num(backlogs.scrobblePending + backlogFailures)}
                  hint={tr('adminOpsBacklogsLine', {
                    pending: num(backlogs.scrobblePending),
                    failed: num(backlogs.scrobbleFailed),
                    webhook: num(backlogs.webhookFailed),
                  })}
                  tone={backlogFailures > 0 ? 'warn' : 'ok'}
                />
              </div>
            </AdminSection>
          )}

          {data.activity !== null && (
            <AdminSection
              title={tr('adminOpsActivity')}
              actions={(
                <Link href="/admin/audit" className="adm-btn" data-size="sm" data-variant="ghost">
                  {tr('adminOpsAuditLink')}
                </Link>
              )}
            >
              {data.activity.length === 0 ? (
                <EmptyState title={tr('adminOpsNoActivity')} />
              ) : (
                <div className="adm-table-wrap">
                  <table className="adm-table">
                    <caption style={srOnly}>{tr('adminOpsActivity')}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{tr('colTime')}</th>
                        <th scope="col">{tr('colActor')}</th>
                        <th scope="col">{tr('colAction')}</th>
                        <th scope="col">{tr('colTarget')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.activity.map((row) => (
                        <tr key={row.id}>
                          <td style={{ whiteSpace: 'nowrap' }}>{dateTime(row.createdAt)}</td>
                          <td dir="auto">{row.actorEmail ?? '—'}</td>
                          <td><span className="adm-mono">{row.action}</span></td>
                          <td dir="auto">{row.targetType ? `${row.targetType}:${row.targetId ?? ''}` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </AdminSection>
          )}
        </>
      )}
    </>
  );
}
