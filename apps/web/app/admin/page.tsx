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
import { api } from '../api';
import { useLocale } from '../i18n';
import { IconImage, IconStethoscope } from '../components/Icons';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';
import { useAdmin } from './admin-context';
import { AdminSection, Badge, EmptyState, Kpi } from './admin-ui';
import type { DeliveryRow, DownloadRow, DupCluster, QuarantineRow, ScheduledJobRow } from './types';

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
  const { t: tr, num } = useLocale();
  const { canRead, canWrite } = useAdmin();
  const [healthMsg, setHealthMsg] = useState('');
  const [healthBusy, setHealthBusy] = useState(false);

  const canTracks = canRead('tracks');
  const canJobs = canRead('jobs');
  const canDownloads = canRead('downloads');
  const canWebhooks = canRead('webhooks');
  const canAnalytics = canRead('analytics');
  const canSourcesRead = canRead('sources');
  const canSourcesWrite = canWrite('sources');
  const hasAnyAccess = canTracks || canJobs || canDownloads || canWebhooks || canAnalytics;

  const jobs = useResource<{ jobs?: ScheduledJobRow[] }>(canRead('jobs') ? '/admin/jobs' : null);
  const downloads = useResource<{ tasks?: DownloadRow[] }>(canRead('downloads') ? '/admin/downloads' : null);
  const dead = useResource<{ deliveries?: DeliveryRow[] }>(canRead('webhooks') ? '/admin/webhooks/deliveries/dead?limit=20' : null);
  const quarantine = useResource<{ items?: QuarantineRow[] }>(canRead('tracks') ? '/admin/quarantine' : null);
  const dups = useResource<{ clusters?: DupCluster[] }>(canRead('tracks') ? '/admin/duplicates' : null);
  const sysHealth = useResource<SystemHealth>(canRead('analytics') ? '/admin/system-health' : null);

  const loads = [jobs, downloads, dead, quarantine, dups];
  const failedJobs = (jobs.data?.jobs ?? []).filter((j) => j.lastStatus === 'FAILED').length;
  const failedDownloads = (downloads.data?.tasks ?? []).filter((d) => d.status === 'FAILED').length;
  const failedDeliveries = (dead.data?.deliveries ?? []).filter((d) => d.status === 'FAILED').length;
  const quarantined = quarantine.data?.items?.length ?? 0;
  const duplicateClusters = (dups.data?.clusters ?? []).filter((c) => c.tracks.length > 1).length;
  const failing = loads.filter((r) => ['unauthorized', 'forbidden', 'offline', 'notfound', 'error'].includes(r.status));
  const loading = loads.some((r) => r.status === 'loading');

  const health = sysHealth.data;
  const attention = [
    { show: canRead('jobs'), action: tr('adminAttentionJobAction'), count: failedJobs, href: '/admin/jobs' },
    { show: canRead('downloads'), action: tr('adminAttentionDownloadAction'), count: failedDownloads, href: '/admin/downloads' },
    { show: canRead('webhooks'), action: tr('adminAttentionDeliveryAction'), count: failedDeliveries, href: '/admin/webhooks' },
    { show: canRead('tracks'), action: tr('adminAttentionQuarantineAction'), count: quarantined, href: '/admin/tracks' },
    { show: canRead('tracks'), action: tr('adminAttentionDuplicateAction'), count: duplicateClusters, href: '/admin/duplicates' },
  ].filter((i) => i.show && i.count > 0);
  const attentionTotal = attention.reduce((n, i) => n + i.count, 0);

  const runHealthAction = async (
    path: string,
    method: 'GET' | 'POST',
    ok: (data: { checked?: number; broken?: Array<unknown>; scanned?: number; updated?: number }) => string,
  ) => {
    setHealthBusy(true);
    const res = method === 'GET'
      ? await api.get<{ checked?: number; broken?: Array<unknown>; scanned?: number; updated?: number }>(path)
      : await api.post<{ checked?: number; broken?: Array<unknown>; scanned?: number; updated?: number }>(path);
    setHealthBusy(false);
    setHealthMsg(res.ok && res.data ? ok(res.data) : res.error ?? tr('error'));
  };

  return (
    <>
      {!hasAnyAccess && (
        <EmptyState
          title={tr('errForbidden')}
          hint={tr('adminNoDashboardAccess')}
        />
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

      {hasAnyAccess && !loading && failing.length === 0 && (
        <>
          <div className="adm-kpis">
            <Kpi
              label={tr('adminAttentionLabel')}
              value={num(attentionTotal)}
              hint={attentionTotal === 0 ? tr('adminAttentionClear') : tr('adminOpenItems', { n: num(attentionTotal) })}
              tone={attentionTotal === 0 ? 'ok' : 'warn'}
            />
            {canTracks && (
              <>
                <Kpi label={tr('adminKpiQuarantined')} value={num(quarantined)} href="/admin/tracks"
                  hint={quarantined ? tr('adminKpiQuarantinedBroken') : tr('adminKpiQuarantinedAllPlayable')}
                  tone={quarantined ? 'warn' : 'ok'} />
                <Kpi label={tr('adminKpiDuplicateClusters')} value={num(duplicateClusters)} href="/admin/duplicates"
                  hint={duplicateClusters ? tr('adminKpiDuplicateReady') : tr('adminKpiDuplicateNone')}
                  tone={duplicateClusters ? 'warn' : 'ok'} />
              </>
            )}
            {canJobs && (
              <Kpi
                label={tr('adminKpiFailedJobs')}
                value={num(failedJobs)}
                tone={failedJobs ? 'bad' : 'ok'}
                href="/admin/jobs"
              />
            )}
          </div>

          <AdminSection
            title={tr('adminNextStepTitle')}
            actions={<span className="adm-hint">{tr('adminNeedsAttention', { n: num(attentionTotal) })}</span>}
          >
            {attention.length === 0 ? (
              <EmptyState title={tr('adminAttentionClear')} hint={tr('adminNoOpenLedgers')} />
            ) : (
              <ul className="adm-list">
                {attention.map((item) => (
                  <li key={item.href}>
                    <Link href={item.href} className="adm-list-item">
                      <span>{item.action}</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Badge tone="warn">{num(item.count)}</Badge>
                        <span aria-hidden="true" style={{ color: 'var(--muted)' }}>→</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </AdminSection>
        </>
      )}

      {health && (
        <AdminSection
          title={tr('adminSystemStatusTitle')}
          actions={<Badge tone={health.db.ok ? 'ok' : 'bad'}>{health.db.ok ? tr('adminDbHealthy') : tr('adminDbDown')}</Badge>}
        >
          <div className="adm-kpis" style={{ marginBottom: 14 }}>
            <div className="adm-kpi">
              <span className="adm-kpi-label">PostgreSQL</span>
              <span
                className="adm-kpi-value"
                style={{ fontSize: 18, color: health.db.ok ? 'var(--accent)' : 'var(--danger-fg)' }}
              >
                {health.db.ok ? tr('adminDbHealthyLatency', { ms: num(health.db.latencyMs) }) : tr('adminDbDown')}
              </span>
            </div>
            <div className="adm-kpi">
              <span className="adm-kpi-label">ffmpeg / yt-dlp</span>
              <span className="adm-kpi-value" style={{ fontSize: 18, display: 'flex', gap: 8 }}>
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
              <span className="adm-kpi-value" dir="ltr" style={{ fontSize: 18, textAlign: 'start' }}>
                {num(health.process.memoryRssMb)} MB
              </span>
              <span className="adm-kpi-hint adm-mono" dir="ltr">{health.process.nodeVersion}</span>
            </div>
            <div className="adm-kpi">
              <span className="adm-kpi-label">{tr('adminDiskArchive')}</span>
              <span className="adm-kpi-value" style={{ fontSize: 15 }}>
                {tr('adminFileCount', { n: num(health.storage.imports.files) })}
                {' · '}
                {num(Number(sizeWords(health.storage.imports.bytes, tr).value.toFixed(1)))}{' '}
                {sizeWords(health.storage.imports.bytes, tr).unit}
              </span>
              <span className="adm-kpi-hint">
                {tr('adminDiskQuarantineKaraoke', { q: num(health.storage.quarantine.files), k: num(health.storage.karaoke.files) })}
              </span>
            </div>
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
            {healthMsg && <span className="adm-hint" role="status">{healthMsg}</span>}
          </div>
        </AdminSection>
      )}
    </>
  );
}
