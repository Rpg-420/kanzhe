'use client';

/**
 * /admin — the overview. Renders the "needs attention" rollup and links into
 * the module that holds each action.
 *
 * It loads only the ledgers it counts: jobs, downloads, the webhook dead-letter
 * queue, quarantine and duplicate clusters. Everything else lives on its own
 * route now, so opening the panel no longer costs sixteen requests.
 */
import Link from 'next/link';
import type { MessageKey } from '@jamiomusic/core';
import { useLocale } from '../i18n';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';
import { useAdmin } from './admin-context';
import { AdminLoading, AdminSection, attentionLink, muted } from './admin-ui';
import type { DeliveryRow, DownloadRow, DupCluster, QuarantineRow, ScheduledJobRow } from './types';

export default function AdminOverviewPage() {
  const { t: tr, num } = useLocale();
  const { role, canRead, readableModules } = useAdmin();

  const jobs = useResource<{ jobs?: ScheduledJobRow[] }>(canRead('jobs') ? '/admin/jobs' : null);
  const downloads = useResource<{ tasks?: DownloadRow[] }>(canRead('downloads') ? '/admin/downloads' : null);
  const dead = useResource<{ deliveries?: DeliveryRow[] }>(canRead('webhooks') ? '/admin/webhooks/deliveries/dead?limit=20' : null);
  const quarantine = useResource<{ items?: QuarantineRow[] }>(canRead('tracks') ? '/admin/quarantine' : null);
  const dups = useResource<{ clusters?: DupCluster[] }>(canRead('tracks') ? '/admin/duplicates' : null);

  const loads = [jobs, downloads, dead, quarantine, dups];
  const failedJobs = (jobs.data?.jobs ?? []).filter((j) => j.lastStatus === 'FAILED').length;
  const failedDownloads = (downloads.data?.tasks ?? []).filter((d) => d.status === 'FAILED').length;
  const failedDeliveries = (dead.data?.deliveries ?? []).filter((d) => d.status === 'FAILED').length;
  const quarantined = quarantine.data?.items?.length ?? 0;
  const duplicateClusters = (dups.data?.clusters ?? []).filter((c) => c.tracks.length > 1).length;

  // Real ledger signals only, each item links to the module that holds the fix.
  const attentionItems: Array<{ key: MessageKey; href: string; count: number }> = [];
  if (canRead('jobs')) attentionItems.push({ key: 'adminAttentionJobs', href: '/admin/jobs', count: failedJobs });
  if (canRead('downloads')) attentionItems.push({ key: 'adminAttentionDownloads', href: '/admin/downloads', count: failedDownloads });
  if (canRead('webhooks')) attentionItems.push({ key: 'adminAttentionDeliveries', href: '/admin/webhooks', count: failedDeliveries });
  if (canRead('tracks')) {
    attentionItems.push({ key: 'adminAttentionQuarantine', href: '/admin/tracks', count: quarantined });
    attentionItems.push({ key: 'adminAttentionDuplicates', href: '/admin/duplicates', count: duplicateClusters });
  }
  const attentionTotal = attentionItems.reduce((n, i) => n + i.count, 0);
  const failing = loads.filter((r) => r.status === 'unauthorized' || r.status === 'forbidden' || r.status === 'offline' || r.status === 'notfound' || r.status === 'error');
  const loading = loads.some((r) => r.status === 'loading');

  return (
    <>
      <p style={muted}>
        {tr('adminRoleLine', {
          role: role || tr('dash'),
          modules: readableModules.join(tr('listSeparator')) || tr('dash'),
        })}
      </p>

      {loading && <AdminLoading status="loading" />}
      {failing.length > 0 && (
        <ResourceMessage
          status={failing[0].status}
          error={failing[0].error}
          retry={() => { for (const r of loads) r.retry(); }}
        />
      )}

      {!loading && failing.length === 0 && (
        <AdminSection title={tr('adminNeedsAttention', { n: num(attentionTotal) })}>
          {attentionTotal === 0 ? (
            <p style={{ ...muted, margin: 0 }}>{tr('adminAttentionClear')}</p>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
              {attentionItems.filter((i) => i.count > 0).map((i) => (
                <li key={i.href}>
                  <Link href={i.href} style={attentionLink}>
                    <span>{tr(i.key, { n: num(i.count) })}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </AdminSection>
      )}
    </>
  );
}
