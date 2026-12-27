'use client';

/**
 * /admin/errors — one queue for failures that used to live on five screens:
 * failed operations/jobs, webhook deliveries, downloads, storage replicas and
 * live HTTP 5xx counters. Filters run server-side; retries reuse the endpoint
 * that owns each item (and stay hidden unless the caller may write it).
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { adminRequest } from '../admin-fetch';
import {
  AdminLoading, AdminSection, Badge, EmptyState, cellSelect, input, muted, statCard, statGrid, statValue,
} from '../admin-ui';

type Severity = 'bad' | 'warn' | 'info';
type Source = 'operation' | 'job' | 'webhook' | 'download' | 'replica' | 'http';

interface ErrorEvent {
  id: string;
  source: Source;
  severity: Severity;
  module: string;
  title: string;
  detail: string | null;
  at: string;
  count: number;
  href: string;
  retry?: { path: string; body?: Record<string, unknown> };
}

interface ErrorCenter {
  events: ErrorEvent[];
  counts: { bad: number; warn: number; info: number; total: number };
  availableModules: string[];
  truncated: boolean;
  generatedAt: string;
}

const MODULE_KEYS: Record<string, 'adminModuleJobs' | 'adminModuleWebhooks' | 'adminModuleDownloads' | 'adminModuleConfig' | 'adminModuleAnalytics'> = {
  jobs: 'adminModuleJobs',
  webhooks: 'adminModuleWebhooks',
  downloads: 'adminModuleDownloads',
  config: 'adminModuleConfig',
  analytics: 'adminModuleAnalytics',
};
const MODULE_OPTIONS = ['jobs', 'webhooks', 'downloads', 'config', 'analytics'];
const SOURCE_KEYS: Record<Source, 'adminErrorsSourceOperation' | 'adminErrorsSourceJob' | 'adminErrorsSourceWebhook' | 'adminErrorsSourceDownload' | 'adminErrorsSourceReplica' | 'adminErrorsSourceHttp'> = {
  operation: 'adminErrorsSourceOperation',
  job: 'adminErrorsSourceJob',
  webhook: 'adminErrorsSourceWebhook',
  download: 'adminErrorsSourceDownload',
  replica: 'adminErrorsSourceReplica',
  http: 'adminErrorsSourceHttp',
};
const SEVERITY_KEYS: Record<Severity, 'adminErrorsSeverityBad' | 'adminErrorsSeverityWarn' | 'adminErrorsSeverityInfo'> = {
  bad: 'adminErrorsSeverityBad',
  warn: 'adminErrorsSeverityWarn',
  info: 'adminErrorsSeverityInfo',
};

export default function ErrorsPage() {
  const { t: tr, num, dateTime } = useLocale();
  const [severity, setSeverity] = useState('');
  const [moduleFilter, setModuleFilter] = useState('');
  const [q, setQ] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [busyId, setBusyId] = useState('');
  const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setAppliedQ(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);

  const params = new URLSearchParams();
  if (severity) params.set('severity', severity);
  if (moduleFilter) params.set('module', moduleFilter);
  if (appliedQ) params.set('q', appliedQ);
  const qs = params.toString();
  const res = useResource<ErrorCenter>(`/admin/errors${qs ? `?${qs}` : ''}`);
  const data = res.data;
  const hasFilter = Boolean(severity || moduleFilter || appliedQ);

  async function retry(ev: ErrorEvent) {
    if (!ev.retry) return;
    setBusyId(ev.id);
    setMsg(null);
    const out = await adminRequest(ev.retry.path, { method: 'POST', body: ev.retry.body ?? {} });
    setBusyId('');
    setMsg({
      text: out.ok ? tr('adminErrorsRetried') : (out.error ?? tr('adminErrorsRetryFailed')),
      tone: out.ok ? 'ok' : 'error',
    });
    res.retry();
  }

  return (
    <>
      <AdminLoading status={res.status} hasData={data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {data && (
        <>
          <div style={statGrid}>
            <div style={statCard}>
              <div style={{ ...muted, fontWeight: 600 }}>{tr('adminErrorsSeverityBad')}</div>
              <div style={statValue}>{num(data.counts.bad)}</div>
            </div>
            <div style={statCard}>
              <div style={{ ...muted, fontWeight: 600 }}>{tr('adminErrorsSeverityWarn')}</div>
              <div style={statValue}>{num(data.counts.warn)}</div>
            </div>
            <div style={statCard}>
              <div style={{ ...muted, fontWeight: 600 }}>{tr('adminErrorsTotalStat')}</div>
              <div style={statValue}>{num(data.counts.total)}</div>
            </div>
          </div>

          <div style={{ marginTop: 16 }}>
            <AdminSection
              title={tr('adminErrorsTitle')}
              actions={
                <button type="button" className="adm-btn" data-size="sm" data-variant="ghost" onClick={() => res.retry()}>
                  {tr('adminErrorsRefresh')}
                </button>
              }
            >
              <p style={{ ...muted, marginTop: 0 }}>{tr('adminErrorsDesc')}</p>
              <div className="adm-toolbar">
                <input
                  type="search"
                  name="errorSearch"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder={tr('adminErrorsSearch')}
                  aria-label={tr('adminErrorsSearch')}
                  style={{ ...input, maxWidth: 300 }}
                />
                <select
                  name="errorSeverity"
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value)}
                  aria-label={tr('adminErrorsFilterSeverity')}
                  style={{ ...cellSelect, minHeight: 44, padding: '8px 10px' }}
                >
                  <option value="">{tr('adminErrorsSeverityAll')}</option>
                  {(['bad', 'warn', 'info'] as const).map((s) => (
                    <option key={s} value={s}>{tr(SEVERITY_KEYS[s])}</option>
                  ))}
                </select>
                <select
                  name="errorModule"
                  value={moduleFilter}
                  onChange={(e) => setModuleFilter(e.target.value)}
                  aria-label={tr('adminErrorsFilterModule')}
                  style={{ ...cellSelect, minHeight: 44, padding: '8px 10px' }}
                >
                  <option value="">{tr('adminErrorsModuleAll')}</option>
                  {MODULE_OPTIONS.filter((m) => data.availableModules.includes(m)).map((m) => (
                    <option key={m} value={m}>{tr(MODULE_KEYS[m])}</option>
                  ))}
                </select>
                {hasFilter && (
                  <button
                    type="button"
                    className="adm-btn"
                    data-size="sm"
                    data-variant="ghost"
                    onClick={() => { setSeverity(''); setModuleFilter(''); setQ(''); setAppliedQ(''); }}
                  >{tr('adminClear')}</button>
                )}
              </div>

              {msg && (
                <p
                  role={msg.tone === 'error' ? 'alert' : 'status'}
                  style={{
                    margin: '4px 0 10px',
                    fontSize: 13,
                    fontWeight: 600,
                    color: msg.tone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)',
                  }}
                >{msg.text}</p>
              )}
              {data.truncated && (
                <p role="status" style={{ margin: '0 0 8px', fontSize: 12.5, color: 'var(--warning)' }}>
                  {tr('adminErrorsTruncated')}
                </p>
              )}

              {data.events.length === 0 ? (
                <EmptyState title={tr('adminErrorsEmpty')} />
              ) : (
                <div className="adm-scroll-list">
                  <ul className="adm-ops-list">
                    {data.events.map((ev) => (
                      <li key={ev.id} className="adm-op-row">
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', minWidth: 0 }}>
                            <Badge tone={ev.severity === 'bad' ? 'bad' : ev.severity === 'warn' ? 'warn' : undefined}>
                              {tr(SEVERITY_KEYS[ev.severity])}
                            </Badge>
                            <span className="adm-mono" dir="ltr" style={{ color: 'var(--fg)', fontWeight: 600 }}>{ev.title}</span>
                            {ev.count > 1 && <Badge>{tr('adminErrorsCount', { n: num(ev.count) })}</Badge>}
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                            <span style={muted}>{tr(SOURCE_KEYS[ev.source])}</span>
                            <span style={muted}>{dateTime(ev.at)}</span>
                          </div>
                        </div>
                        {(ev.detail || ev.source === 'http') && (
                          <div style={{ ...muted, wordBreak: 'break-word' }}>
                            {ev.source === 'http' ? tr('adminErrorsHttpDetail') : ev.detail}
                          </div>
                        )}
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                          <Link href={ev.href} className="adm-btn" data-size="sm" data-variant="ghost" style={{ textDecoration: 'none' }}>
                            {tr('adminErrorsOpen')}
                          </Link>
                          {ev.retry && (
                            <button
                              type="button"
                              className="adm-btn"
                              data-size="sm"
                              data-variant="ghost"
                              disabled={busyId === ev.id}
                              onClick={() => void retry(ev)}
                            >
                              {busyId === ev.id ? '…' : tr('adminErrorsRetry')}
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </AdminSection>
          </div>
        </>
      )}
    </>
  );
}
