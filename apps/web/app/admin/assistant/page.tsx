'use client';

/**
 * /admin/assistant — prioritized next steps for the signed-in admin.
 *
 * Reads only `/admin/assistant`. The API scopes the snapshot to the caller's
 * own readable modules, so the list never mentions a section they cannot open.
 */
import Link from 'next/link';
import type { MessageKey } from '@kanzhe/core';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { AdminGate, AdminLoading, AdminSection, Badge, EmptyState, btnGhost, muted } from '../admin-ui';

interface AssistantItem {
  id: string;
  severity: 'bad' | 'warn' | 'info';
  href: string;
  count: number;
}

interface AssistantResult {
  items: AssistantItem[];
  healthy: boolean;
  generatedAt: string;
}

const ITEM_TITLE: Record<string, MessageKey> = {
  maintenance: 'adminAssistantItemMaintenance',
  jobs: 'adminAssistantItemJobs',
  downloads: 'adminAssistantItemDownloads',
  reports: 'adminAssistantItemReports',
  approvals: 'adminAssistantItemApprovals',
  ingest: 'adminAssistantItemIngest',
  'backup-none': 'adminAssistantItemBackupNone',
  'backup-stale': 'adminAssistantItemBackupStale',
  'catalogue-unverified': 'adminAssistantItemCatalogueUnverified',
  'catalogue-covers': 'adminAssistantItemCatalogueCovers',
};

const ITEM_HINT: Record<string, MessageKey> = {
  maintenance: 'adminAssistantHintMaintenance',
  jobs: 'adminAssistantHintJobs',
  downloads: 'adminAssistantHintDownloads',
  reports: 'adminAssistantHintReports',
  approvals: 'adminAssistantHintApprovals',
  ingest: 'adminAssistantHintIngest',
  'backup-none': 'adminAssistantHintBackupNone',
  'backup-stale': 'adminAssistantHintBackupStale',
  'catalogue-unverified': 'adminAssistantHintCatalogueUnverified',
  'catalogue-covers': 'adminAssistantHintCatalogueCovers',
};

export default function AssistantPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { readableModules } = useAdmin();
  const allowed = readableModules.length > 0;
  const res = useResource<AssistantResult>(allowed ? '/admin/assistant' : null);
  const data = res.data;

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {data !== null && (
        <AdminSection
          title={tr('adminAssistantTitle')}
          actions={(
            <button type="button" style={btnGhost} onClick={() => res.retry()}>
              {tr('adminAssistantRefresh')}
            </button>
          )}
        >
          <p style={{ ...muted, marginTop: 0 }}>{tr('adminAssistantDesc')}</p>
          {data.healthy ? (
            <EmptyState title={tr('adminAssistantHealthy')} />
          ) : (
            <ul className="adm-list">
              {data.items.map((item) => {
                const titleKey = ITEM_TITLE[item.id] ?? 'adminAssistantItemReports';
                const hintKey = ITEM_HINT[item.id] ?? 'adminAssistantHintReports';
                return (
                  <li key={item.id} className="adm-list-item" style={{ cursor: 'default', alignItems: 'flex-start' }}>
                    <span style={{ display: 'grid', gap: 4, minWidth: 0 }}>
                      <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <Badge tone={item.severity === 'bad' ? 'bad' : item.severity === 'warn' ? 'warn' : 'ok'}>
                          {tr(titleKey, { n: num(item.count) })}
                        </Badge>
                        {item.count > 1 && <span className="adm-mono">{num(item.count)}</span>}
                      </span>
                      <span style={{ ...muted, fontSize: 12.5 }}>{tr(hintKey, { n: num(item.count) })}</span>
                    </span>
                    <Link href={item.href} style={{ color: 'var(--accent)', fontSize: 13, whiteSpace: 'nowrap' }}>
                      {tr('adminAssistantOpen')}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          <p style={{ ...muted, marginBottom: 0 }}>
            {tr('adminAssistantGenerated', { time: dateTime(data.generatedAt) })}
          </p>
        </AdminSection>
      )}
    </AdminGate>
  );
}
