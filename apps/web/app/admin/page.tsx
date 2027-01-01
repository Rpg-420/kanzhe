'use client';

/**
 * /admin — the overview.
 *
 * Reads only the ledgers it counts (jobs, downloads, dead-letter webhooks,
 * quarantine, duplicate clusters) plus the system-health probe, and turns them
 * into: a row of numbers, one "needs attention" list where every line is a link
 * into the module that owns the fix, and the dependency/storage panel.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale } from '../i18n';
import { IconActivity, IconImage, IconStethoscope } from '../components/Icons';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';
import { useAdmin } from './admin-context';
import { adminRequest } from './admin-fetch';
import { AdminSection, Badge, EmptyState, Kpi, muted } from './admin-ui';
import type { AuditRow, DeliveryRow, DownloadRow, DupCluster, QuarantineRow, ScheduledJobRow } from './types';

interface SystemHealth {
  db: { ok: boolean; latencyMs: number };
  binaries: { ffmpeg: boolean; ytdlp: boolean };
  /** Present only when a probe failed: the reason, for the tooltip. */
  binaryIssues?: { ffmpeg: string | null; ytdlp: string | null };
  process: { nodeVersion: string; uptimeSeconds: number; memoryRssMb: number };
  storage: {
    imports: { exists: boolean; files: number; bytes: number };
    quarantine: { exists: boolean; files: number; bytes: number };
    karaoke: { exists: boolean; files: number; bytes: number };
  };
  storagePlan?: {
    mode?: string;
    objects?: number;
    hotConfigured?: boolean;
    masterConfigured?: boolean;
    arvanConfigured?: boolean;
    coldAccounts?: number;
    replicas?: Array<{ backend: string; status: string; count: number }>;
    lastVerifiedAt?: string | null;
    lastBackup?: { name: string; at: string; bytes: number } | null;
    envErrors?: string[];
  };
}

const SIZE_UNIT_KEYS = [
  'adminSizeUnitBytes',
  'adminSizeUnitKB',
  'adminSizeUnitMB',
  'adminSizeUnitGB',
  'adminSizeUnitTB',
] as const;

/** Human-readable size in the active locale's units. */
const sizeWords = (n: number, tr: ReturnType<typeof useLocale>['t']): { value: number; unit: string } => {
  if (!n) return { value: 0, unit: tr(SIZE_UNIT_KEYS[0]) };
  const i = Math.min(SIZE_UNIT_KEYS.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return { value: n / 1024 ** i, unit: tr(SIZE_UNIT_KEYS[i]!) };
};

export default function AdminOverviewPage() {
  const { t: tr, num, dateTime, locale } = useLocale();
  const { canRead, canWrite, readableModules } = useAdmin();
  const [healthMsg, setHealthMsg] = useState('');
  const [healthTone, setHealthTone] = useState<'ok' | 'error'>('ok');
  const [healthBusy, setHealthBusy] = useState(false);

  const canTracks = canRead('tracks');
  const canJobs = canRead('jobs');
  const canSourcesRead = canRead('sources');
  const canSourcesWrite = canWrite('sources');
  // Any readable admin module keeps the dashboard open — roles without
  // tracks/jobs access (moderator, config-only) still land here from the rail.
  const hasAnyAccess = readableModules.length > 0;

  const alertsRes = useResource<{ alerts?: Array<{ id: string; tone: 'bad' | 'warn'; count: number; href: string }> }>('/admin/alerts');

  const jobs = useResource<{ jobs?: ScheduledJobRow[] }>(canRead('jobs') ? '/admin/jobs' : null);
  const downloads = useResource<{ tasks?: DownloadRow[]; total?: number; counts?: Record<string, number> }>(canRead('downloads') ? '/admin/downloads' : null);
  const dead = useResource<{ deliveries?: DeliveryRow[]; total?: number }>(canRead('webhooks') ? '/admin/webhooks/deliveries/dead?limit=20' : null);
  const quarantine = useResource<{ items?: QuarantineRow[] }>(canRead('tracks') ? '/admin/quarantine' : null);
  const dups = useResource<{ clusters?: DupCluster[] }>(canRead('tracks') ? '/admin/duplicates' : null);
  const sysHealth = useResource<SystemHealth>(canRead('analytics') ? '/admin/system-health' : null);
  const recentAudit = useResource<{ entries?: AuditRow[] }>(canRead('audit') ? '/admin/audit?limit=8' : null);

  const loads = [alertsRes, ...(canJobs ? [jobs] : []), ...(canRead('downloads') ? [downloads] : []),
    ...(canRead('webhooks') ? [dead] : []), ...(canTracks ? [quarantine, dups] : [])];
  // Each counter is only trusted when its own source answered; a failed request
  // must read as "unknown" instead of a confident zero.
  const ok = (r: { status: string }) => r.status === 'ok';
  const failedJobs = (jobs.data?.jobs ?? []).filter((j) => j.lastStatus === 'FAILED').length;
  const failedDownloads = downloads.data?.counts?.FAILED ?? (downloads.data?.tasks ?? []).filter((d) => d.status === 'FAILED').length;
  // The DLQ endpoint returns a total; counting only the 20-row page under-reported.
  const failedDeliveries = dead.data?.total ?? (dead.data?.deliveries ?? []).length;
  const quarantined = quarantine.data?.items?.length ?? 0;
  const duplicateClusters = (dups.data?.clusters ?? []).filter((c) => c.tracks.length > 1).length;
  const failing = loads.filter((r) => ['unauthorized', 'forbidden', 'offline', 'notfound', 'error'].includes(r.status));
  const alertsOk = ok(alertsRes);
  const loading = loads.some((r) => r.status === 'loading' || r.status === 'idle');

  const health = sysHealth.data;
  const alertCount = (id: string) => (alertsRes.data?.alerts ?? []).find((a) => a.id === id)?.count ?? 0;
  const attention = [
    { show: canRead('moderation') && alertsOk, action: tr('adminAttentionReportAction'), count: alertCount('reports'), href: '/admin/reports' },
    { show: canRead('config') && alertsOk, action: tr('adminAttentionApprovalAction'), count: alertCount('approvals'), href: '/admin/approvals' },
    { show: canRead('config') && alertsOk, action: tr('adminAttentionMaintenanceAction'), count: alertCount('maintenance'), href: '/admin/settings' },
    { show: canRead('jobs') && ok(jobs), action: tr('adminAttentionJobAction'), count: failedJobs, href: '/admin/jobs' },
    { show: canRead('downloads') && ok(downloads), action: tr('adminAttentionDownloadAction'), count: failedDownloads, href: '/admin/downloads' },
    { show: canRead('webhooks') && ok(dead), action: tr('adminAttentionDeliveryAction'), count: failedDeliveries, href: '/admin/webhooks' },
    { show: canRead('tracks') && ok(quarantine), action: tr('adminAttentionQuarantineAction'), count: quarantined, href: '/admin/tracks' },
    { show: canRead('tracks') && ok(dups), action: tr('adminAttentionDuplicateAction'), count: duplicateClusters, href: '/admin/duplicates' },
  ].filter((i) => i.show && i.count > 0);
  const attentionTotal = attention.reduce((n, i) => n + i.count, 0);
  const attentionIncomplete = failing.length > 0 || !alertsOk;

  const runHealthAction = async (
    path: string,
    method: 'GET' | 'POST',
    ok: (data: { checked?: number; broken?: Array<unknown>; scanned?: number; updated?: number }) => string,
  ) => {
    setHealthBusy(true);
    setHealthMsg('');
    const res = await adminRequest<{ checked?: number; broken?: Array<unknown>; scanned?: number; updated?: number }>(
      path,
      { method },
    );
    setHealthBusy(false);
    if (res.ok && res.data) {
      setHealthMsg(ok(res.data));
      setHealthTone('ok');
    } else {
      setHealthMsg(res.error ?? tr('error'));
      setHealthTone('error');
    }
  };

  return (
    <>
      {!hasAnyAccess && (
        <EmptyState
          title={tr('errForbidden')}
          hint={tr('adminNoDashboardAccess')}
        />
      )}

      {hasAnyAccess && (
        <div className="adm-board-title">
          <h2><IconActivity size={20} />{locale === 'fa' ? 'وضعیت عملیات' : 'Operations'}</h2>
          <button type="button" className="adm-btn" data-size="sm" disabled={loading} onClick={() => {
            for (const resource of loads) resource.retry();
            if (canRead('audit')) recentAudit.retry();
            if (canRead('analytics')) sysHealth.retry();
          }}>{locale === 'fa' ? 'به‌روزرسانی' : 'Refresh'}</button>
        </div>
      )}
      {hasAnyAccess && loading && (
        <div className="adm-kpis">
          {[0, 1, 2, 3].map((i) => <div key={i} className="adm-skeleton" style={{ height: 84, borderRadius: 14 }} />)}
        </div>
      )}

      {hasAnyAccess && failing.length > 0 && (
        <ResourceMessage
          status={failing[0].status}
          error={failing[0].error}
          retry={() => { for (const r of loads) r.retry(); }}
        />
      )}

      {hasAnyAccess && !loading && (
        <>
          <div className="adm-kpis adm-summary">
            <Kpi
              label={tr('adminAttentionLabel')}
              value={attentionIncomplete ? '—' : num(attentionTotal)}
              hint={attentionIncomplete
                ? tr('adminAttentionIncomplete')
                : attentionTotal === 0 ? tr('adminAttentionClear') : tr('adminOpenItems', { n: num(attentionTotal) })}
              tone={attentionIncomplete ? 'warn' : attentionTotal === 0 ? 'ok' : 'warn'}
            />
            {canTracks && (
              <>
                <Kpi label={tr('adminKpiQuarantined')} value={ok(quarantine) ? num(quarantined) : '—'} href="/admin/tracks"
                  hint={ok(quarantine) ? (quarantined ? tr('adminKpiQuarantinedBroken') : tr('adminKpiQuarantinedAllPlayable')) : undefined}
                  tone={!ok(quarantine) ? 'warn' : quarantined ? 'warn' : 'ok'} />
                <Kpi label={tr('adminKpiDuplicateClusters')} value={ok(dups) ? num(duplicateClusters) : '—'} href="/admin/duplicates"
                  hint={ok(dups) ? (duplicateClusters ? tr('adminKpiDuplicateReady') : tr('adminKpiDuplicateNone')) : undefined}
                  tone={!ok(dups) ? 'warn' : duplicateClusters ? 'warn' : 'ok'} />
              </>
            )}
            {canJobs && (
              <Kpi
                label={tr('adminKpiFailedJobs')}
                value={ok(jobs) ? num(failedJobs) : '—'}
                tone={!ok(jobs) ? 'warn' : failedJobs ? 'bad' : 'ok'}
                href="/admin/jobs"
              />
            )}
          </div>

        </>
      )}
      <div className="adm-board">
        {hasAnyAccess && !loading && (
          <AdminSection
            title={tr('adminNextStepTitle')}
            actions={<span className="adm-hint">{attentionIncomplete ? tr('adminAttentionIncomplete') : tr('adminNeedsAttention', { n: num(attentionTotal) })}</span>}
          >
            {!alertsOk && (
              <p role="status" style={{ margin: '0 0 10px', fontSize: 12.5, color: 'var(--warning)' }}>
                {tr('adminAlertsUnavailable')}
              </p>
            )}
            {attention.length === 0 && !attentionIncomplete ? (
              <EmptyState title={tr('adminAttentionClear')} hint={tr('adminNoOpenLedgers')} />
            ) : attention.length === 0 ? (
              <p style={{ ...muted, margin: 0 }}>{tr('adminAttentionPartial')}</p>
            ) : (
              <ul className="adm-list">
                {attention.map((item) => (
                  <li key={item.href}>
                    <Link href={item.href} className="adm-list-item adm-issue">
                      <span aria-hidden="true" className="adm-share" style={{ width: `${100 * item.count / attentionTotal}%` }} />
                      <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        <span className="adm-dot" data-tone="warn" />
                        <span>{item.action}</span>
                      </span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Badge tone="warn">{num(item.count)}</Badge>
                        <span aria-hidden="true" className="adm-arrow">{locale === 'fa' ? '←' : '→'}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </AdminSection>
        )}

        {canRead('audit') && recentAudit.status !== 'ok' && recentAudit.status !== 'loading' && recentAudit.status !== 'idle' && (
          <ResourceMessage status={recentAudit.status} error={recentAudit.error} retry={recentAudit.retry} />
        )}

        {canRead('audit') && recentAudit.data !== null && (
          <AdminSection
            title={tr('adminRecentActivityTitle')}
            actions={(
              <Link href="/admin/audit" style={{ color: 'var(--accent)', fontSize: 13 }}>
                {tr('adminRecentActivityAll')}
              </Link>
            )}
          >
            {(recentAudit.data.entries ?? []).length === 0 ? (
              <EmptyState title={tr('adminRecentActivityEmpty')} />
            ) : (
              <ul className="adm-list adm-history">
                {(recentAudit.data.entries ?? []).map((entry) => (
                  <li key={entry.id} className="adm-list-item" style={{ cursor: 'default' }}>
                    <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                      <span className="adm-mono" dir="ltr">{entry.action}</span>
                      {entry.actorEmail && (
                        <span style={{ ...muted, marginInlineStart: 8, fontSize: 12 }} dir="ltr">{entry.actorEmail}</span>
                      )}
                    </span>
                    <span style={{ ...muted, fontSize: 12, whiteSpace: 'nowrap' }}>{dateTime(entry.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </AdminSection>
        )}

      </div>

      {canRead('analytics') && sysHealth.status !== 'ok' && sysHealth.status !== 'loading' && sysHealth.status !== 'idle' && (
        <ResourceMessage status={sysHealth.status} error={sysHealth.error} retry={sysHealth.retry} />
      )}

      {canRead('analytics') && health && (
        <AdminSection
          title={tr('adminSystemStatusTitle')}
          actions={<Badge tone={health.db.ok ? 'ok' : 'bad'}>{health.db.ok ? tr('adminDbHealthy') : tr('adminDbDown')}</Badge>}
        >
          <div className="adm-kpis" style={{ marginBottom: 14 }}>
            <div className="adm-kpi">
              <span className="adm-kpi-label">{tr('adminDashDatabase')}</span>
              <span
                className="adm-kpi-value adm-kpi-value-sm"
                style={{ color: health.db.ok ? 'var(--accent)' : 'var(--danger-fg)' }}
              >
                {health.db.ok ? tr('adminDbHealthyLatency', { ms: num(health.db.latencyMs) }) : tr('adminDbDown')}
              </span>
            </div>
            <div className="adm-kpi">
              <span className="adm-kpi-label">{tr('adminDashMediaTools')}</span>
              <span className="adm-kpi-value adm-kpi-value-sm" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Badge tone={health.binaries.ffmpeg ? 'ok' : 'bad'} title={health.binaryIssues?.ffmpeg ?? undefined}>
                  ffmpeg
                </Badge>
                <Badge tone={health.binaries.ytdlp ? 'ok' : 'bad'} title={health.binaryIssues?.ytdlp ?? undefined}>
                  yt-dlp
                </Badge>
              </span>
            </div>
            <div className="adm-kpi">
              <span className="adm-kpi-label">{tr('adminApiMemory')}</span>
              <span className="adm-kpi-value adm-kpi-value-sm" style={{ textAlign: 'start' }}>
                {tr('adminMemoryUsage', { size: `${num(health.process.memoryRssMb)} ${tr('adminSizeUnitMB')}` })}
              </span>
              <span className="adm-kpi-hint adm-mono" dir="ltr">{health.process.nodeVersion}</span>
            </div>
            <div className="adm-kpi">
              <span className="adm-kpi-label">{tr('adminDiskArchive')}</span>
              <span className="adm-kpi-value adm-kpi-value-xs">
                {tr('adminFileCount', { n: num(health.storage.imports.files) })}
                {' · '}
                {num(Number(sizeWords(health.storage.imports.bytes, tr).value.toFixed(1)))}{' '}
                {sizeWords(health.storage.imports.bytes, tr).unit}
              </span>
              <span className="adm-kpi-hint">
                {tr('adminDiskQuarantineKaraoke', { q: num(health.storage.quarantine.files), k: num(health.storage.karaoke.files) })}
              </span>
            </div>
            {health.storagePlan && (() => {
              const plan = health.storagePlan!;
              const readyReplicas = (plan.replicas ?? []).filter((x) => x.status === 'READY').reduce((n, x) => n + x.count, 0);
              const failedReplicas = (plan.replicas ?? []).filter((x) => x.status === 'FAILED').reduce((n, x) => n + x.count, 0);
              return (
                <div className="adm-kpi">
                  <span className="adm-kpi-label">{tr('adminStoragePlanLabel')}</span>
                  <span className="adm-kpi-value adm-kpi-value-xs" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Badge tone={plan.mode ? 'ok' : undefined}>
                      {plan.mode === 'hot' ? tr('adminStorageModeHot') : plan.mode === 'mock' ? tr('adminStorageModeMock') : plan.mode === 'local' ? tr('adminStorageModeLocal') : plan.mode ?? tr('dash')}
                    </Badge>
                    {failedReplicas > 0 && <Badge tone="bad">{tr('adminStorageReplicaFailed', { n: num(failedReplicas) })}</Badge>}
                  </span>
                  <span className="adm-kpi-hint">
                    {tr('adminStoragePlanSummary', { objects: num(plan.objects ?? 0), ready: num(readyReplicas), cold: num(plan.coldAccounts ?? 0) })}
                  </span>
                  {plan.lastBackup && (
                    <span className="adm-kpi-hint">
                      {tr('adminStorageLastBackup', { when: dateTime(plan.lastBackup.at) })}
                    </span>
                  )}
                  {(plan.envErrors?.length ?? 0) > 0 && (
                    <span className="adm-kpi-hint" style={{ color: 'var(--warning)' }}>{tr('adminStorageEnvErrors', { n: num(plan.envErrors!.length) })}</span>
                  )}
                </div>
              );
            })()}
          </div>

          <div className="adm-inline">
            {canSourcesRead && (
              <button
                type="button"
                className="adm-btn"
                data-busy={healthBusy}
                disabled={healthBusy}
                onClick={() => runHealthAction('/admin/health/broken-links', 'GET', (d) =>
                  tr('adminBrokenLinksScanDone', { checked: num(d.checked ?? 0), broken: num(d.broken?.length ?? 0) }))}
              >
                <IconStethoscope size={15} /> {tr('adminScanBrokenLinks')}
              </button>
            )}
            {canSourcesWrite && (
              <button
                type="button"
                className="adm-btn"
                data-busy={healthBusy}
                disabled={healthBusy}
                onClick={() => runHealthAction('/admin/health/enrich-covers', 'POST', (d) =>
                  tr('adminCoversHdDone', { updated: num(d.updated ?? 0), scanned: num(d.scanned ?? 0) }))}
              >
                <IconImage size={15} /> {tr('adminFillHdCovers')}
              </button>
            )}
            {healthMsg && (
              <span
                role={healthTone === 'error' ? 'alert' : 'status'}
                style={{ fontSize: 12.5, color: healthTone === 'error' ? 'var(--danger-fg)' : 'var(--accent)' }}
              >
                {healthMsg}
              </span>
            )}
          </div>
        </AdminSection>
      )}
    </>
  );
}