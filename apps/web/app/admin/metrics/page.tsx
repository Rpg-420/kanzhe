'use client';

/**
 * /admin/metrics - the detailed operations board.
 *
 * One read from `/admin/metrics/dashboard`: real DB counts, a 14-day play
 * series from PlayEvent, and the in-memory counter registry with its label
 * buckets. The panel is presentation only; the API enforces `analytics:read`.
 * The refresh button re-runs the same read via `useResource.retry()`.
 */
import { useState } from 'react';
import { useLocale } from '../../i18n';
import { IconRefresh } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import {
  AdminGate,
  AdminLoading,
  AdminSection,
  bar,
  barCol,
  barLabel,
  btnGhost,
  chart,
  h3,
  muted,
  srOnly,
  statCard,
  statGrid,
  statValue,
  table,
  td,
  th,
} from '../admin-ui';

interface CounterEntry {
  name: string;
  total: number;
  byLabel: Record<string, number>;
}

interface MetricsDashboard {
  generatedAt: string;
  window: { days: number; from: string; to: string };
  counts: {
    users: number;
    tracks: number;
    playsToday: number;
    webhookDlq: number;
    sourceFailures24h: number;
  };
  byDay: Array<{ day: string; plays: number }>;
  counters: CounterEntry[];
}

interface OpsMetrics {
  generatedAt: string;
  backup: { latestName: string | null; latestAt: string | null; ageSeconds: number | null; bytes: number | null; restorable: boolean };
  relay: { configured: boolean; ok: boolean; status: number | null; latencyMs: number | null };
  queue: { ytQueued: number; ytInflight: number; ytMaxQueue: number; ytMaxInflight: number; scheduledFailed: number; ingestPending: number };
  backlogs: { scrobblePending: number; scrobbleFailed: number; webhookFailed: number };
  coverage: { tileTracks: number };
}

export default function MetricsPage() {
  const { t: tr, num, date, dateTime } = useLocale();
  const { canRead } = useAdmin();
  const allowed = canRead('analytics');
  const res = useResource<MetricsDashboard>(allowed ? '/admin/metrics/dashboard' : null);
  const opsRes = useResource<OpsMetrics>(allowed ? '/admin/metrics/operations' : null);
  const ops = opsRes.data;
  const data = res.data;
  const [counterLimit, setCounterLimit] = useState(50);
  const counters = data?.counters ?? [];
  const visibleCounters = counters.slice(0, counterLimit);
  const series = data?.byDay ?? [];
  const chartMax = Math.max(...series.map((point) => point.plays), 1);
  const noPlays = series.every((point) => point.plays === 0);

  const cards = data ? ([
    [tr('analyticsUsers'), data.counts.users],
    [tr('analyticsTracks'), data.counts.tracks],
    [tr('analyticsToday'), data.counts.playsToday],
    [tr('adminMetricsWebhookDlq'), data.counts.webhookDlq],
    [tr('colFailures24h'), data.counts.sourceFailures24h],
  ] as const) : [];

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {data !== null && data && (
        <AdminSection
          title={tr('adminNavMetrics')}
          actions={(
            <button
              type="button"
              onClick={() => { res.retry(); opsRes.retry(); }}
              style={btnGhost}
              title={tr('adminRefresh')}
              aria-label={tr('adminRefresh')}
            >
              <IconRefresh size={14} /> {tr('adminRefresh')}
            </button>
          )}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', marginBottom: 12 }}>
            <span style={muted}>
              {tr('adminMetricsGeneratedAt')}: {dateTime(data.generatedAt)}
              {res.status === 'loading' ? ` · ${tr('loading')}` : ''}
            </span>
            <span style={muted}>
              {tr('analyticsByDay')}: {num(data.window.days)} ({date(`${data.window.from}T00:00:00`)} · {date(`${data.window.to}T00:00:00`)})
            </span>
          </div>

          <div style={statGrid}>
            {cards.map(([label, value]) => (
              <div key={label} style={statCard}>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>{label}</div>
                <div style={statValue}>{num(value)}</div>
              </div>
            ))}
          </div>

          <h3 style={h3}>{tr('analyticsByDay')}</h3>
          <div style={chart} dir="ltr" role="img" aria-label={tr('analyticsByDay')}>
            {series.map((point) => (
              <div
                key={point.day}
                style={barCol}
                title={`${date(`${point.day}T00:00:00`)} · ${num(point.plays)}`}
              >
                <div style={{ ...bar, height: `${Math.max((point.plays / chartMax) * 100, 2)}%` }} />
                <span style={barLabel}>{date(`${point.day}T00:00:00`, { month: 'short', day: 'numeric' })}</span>
              </div>
            ))}
          </div>
          {noPlays && <p style={muted}>{tr('analyticsNoData')}</p>}

          <h3 style={h3}>{tr('adminMetricsCounters')}</h3>
          {counters.length === 0 ? (
            <p style={muted}>{tr('analyticsNoData')}</p>
          ) : (
                        <div className="adm-table-wrap">
<table style={table}>
              <caption style={srOnly}>{tr('adminNavMetrics')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={th}>{tr('adminMetricsCounter')}</th>
                  <th scope="col" style={th}>{tr('adminMetricsTotal')}</th>
                  <th scope="col" style={th}>{tr('adminMetricsLabels')}</th>
                </tr>
              </thead>
              <tbody>
                {visibleCounters.map((counter) => {
                  const labels = Object.entries(counter.byLabel).sort(([a], [b]) => a.localeCompare(b));
                  return (
                    <tr key={counter.name}>
                      <td style={td}><code dir="ltr">{counter.name}</code></td>
                      <td style={td}>{num(counter.total)}</td>
                      <td style={td}>
                        {labels.length === 0 ? (
                          <span style={muted}>·</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {labels.map(([key, count]) => (
                              <span
                                key={key}
                                style={{ ...statCard, padding: '4px 8px', fontSize: 11 }}
                                dir="ltr"
                                title={key === '' ? tr('dash') : key}
                              >
                                {key === '' ? `(${tr('dash')})` : key}: <b>{num(count)}</b>
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          )}
          {counters.length > visibleCounters.length && (
            <div style={{ marginTop: 10 }}>
              <button
                type="button"
                style={btnGhost}
                onClick={() => setCounterLimit((n) => n + 50)}
              >
                {tr('loadMore')}
              </button>
            </div>
          )}
        </AdminSection>
      )}
      {allowed && (
        <AdminSection title={tr('adminOpsTitle')}>
          <AdminLoading status={opsRes.status} hasData={opsRes.data !== null} />
          <ResourceMessage status={opsRes.status} error={opsRes.error} retry={opsRes.retry} />
          {ops && (<div style={statGrid}>
            <div style={statCard}>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('adminOpsBackupAge')}</div>
              <div style={statValue}>{ops.backup.ageSeconds === null ? tr('dash') : tr('minutesShortAdmin', { n: num(Math.round(ops.backup.ageSeconds / 60)) })}</div>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>{ops.backup.restorable ? tr('adminOpsRestorable') : tr('adminOpsNotRestorable')}</div>
            </div>
            <div style={statCard}>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('adminOpsRelay')}</div>
              <div style={statValue}>{!ops.relay.configured ? tr('dash') : ops.relay.ok ? tr('adminMs', { n: num(ops.relay.latencyMs ?? 0) }) : tr('adminOpsDown')}</div>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>{ops.relay.status ?? ''}</div>
            </div>
            <div style={statCard}>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('adminOpsYtQueue')}</div>
              <div style={statValue}>{num(ops.queue.ytQueued)} / {num(ops.queue.ytInflight)}</div>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>{tr('adminOpsYtMax', { queued: num(ops.queue.ytMaxQueue), inflight: num(ops.queue.ytMaxInflight) })}</div>
            </div>
            <div style={statCard}>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('adminOpsFailedJobs')}</div>
              <div style={statValue}>{num(ops.queue.scheduledFailed)}</div>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>{tr('adminOpsIngestPending', { n: num(ops.queue.ingestPending) })}</div>
            </div>
            <div style={statCard}>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('adminOpsBacklogs')}</div>
              <div style={statValue}>{num(ops.backlogs.scrobblePending + ops.backlogs.webhookFailed)}</div>
              <div style={{ color: 'var(--muted)', fontSize: 11 }}>
                {tr('adminOpsBacklogsLine', { pending: num(ops.backlogs.scrobblePending), failed: num(ops.backlogs.scrobbleFailed), webhook: num(ops.backlogs.webhookFailed) })}
              </div>
            </div>
            <div style={statCard}>
              <div style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('adminOpsTemporaryCovers')}</div>
              <div style={statValue}>{num(ops.coverage.tileTracks)}</div>
            </div>
          </div>)}
        </AdminSection>
      )}
    </AdminGate>
  );
}
