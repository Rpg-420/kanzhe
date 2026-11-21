'use client';

/**
 * /admin/sources — the ingest sources and the recent-run ledger they report.
 * One read (`/admin/sources`) carries both halves, so it is the only fetch.
 */
import { useLocale } from '../../i18n';
import { relativeTime } from '../../relative-time';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btn, btnGhost, muted, row, srOnly, table, td, th } from '../admin-ui';
import { localeTag } from '@jamiomusic/core';
import type { JobRow, SourceHealthRow, SourceRow } from '../types';

/** Circuit-breaker state reported by GET /admin/sources/breakers. */
type BreakerState = 'closed' | 'open' | 'half-open';
interface BreakerSnapshot {
  state: BreakerState;
  failures: number;
}

export default function SourcesPage() {
  const { t: tr, num, dateTime, locale } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const allowed = canRead('sources');
  const res = useResource<{ sources?: SourceRow[]; recentJobs?: JobRow[] }>(allowed ? '/admin/sources' : null);
  /**
   * The rate-limit board is its own read: it aggregates a different ledger and
   * a slow ingest summary must not hold the source list hostage.
   */
  const health = useResource<{ sources?: SourceHealthRow[] }>(allowed ? '/admin/source-health' : null);
  /**
   * Breaker state is its own read: an open circuit refuses runs, so the panel
   * must show that reason beside the Run button instead of a silent no-op.
   */
  const breakers = useResource<{ breakers?: Record<string, BreakerSnapshot> }>(
    allowed ? '/admin/sources/breakers' : null,
  );
  const sources = res.data?.sources ?? [];
  const jobs = res.data?.recentJobs ?? [];
  const healthRows = health.data?.sources ?? [];
  const breakerRows = breakers.data?.breakers ?? {};
  const now = Date.now();

  async function runSource(key: string) {
    setBusy(key);
    setMsg('');
    const out = await adminRequest<{ saved?: number; seen?: number }>(`/admin/sources/${key}/run`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok
      ? tr('msgSourceRun', { key, saved: num(out.data?.saved ?? 0), seen: num(out.data?.seen ?? 0) })
      : (out.error ?? tr('error')));
    res.retry();
  }

  async function toggleSource(key: string, enabled: boolean) {
    setMsg('');
    const out = await adminRequest(`/admin/source-config/${key}`, { method: 'POST', body: { enabled } });
    setMsg(out.ok
      ? tr('msgSourceToggled', { key, state: enabled ? tr('enabled') : tr('disabled') })
      : (out.error ?? tr('error')));
    res.retry();
  }

  async function resetBreaker(key: string) {
    setBusy(`breaker-${key}`);
    setMsg('');
    const out = await adminRequest(`/admin/sources/breakers/${key}/reset`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok
      ? tr('msgFormOk', { label: `${key}: circuit` })
      : (out.error ?? tr('error')));
    breakers.retry();
    res.retry();
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      <ResourceMessage status={breakers.status} error={breakers.error} retry={breakers.retry} />
      {res.data !== null && (
        <>
          <AdminSection title={tr('sourcesTitle')}>
            <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
              {sources.map((s) => (
                <li key={s.key} style={row}>
                  <div style={{ flex: 1 }}>
                    <b>{s.label}</b>
                    <span style={{ marginInlineStart: 8, fontSize: 12, color: s.enabled ? 'var(--accent)' : '#e05565' }}>
                      {s.enabled ? tr('enabledDot') : tr('disabledDot')}
                    </span>
                    <div style={muted}>
                      {tr('sourceStats', {
                        n: num(s.totalItems),
                        when: s.lastRunAt ? dateTime(s.lastRunAt) : tr('dash'),
                      })}
                    </div>
                    <div style={{ ...muted, fontSize: 12 }}>
                      {'Circuit: '}
                      <span style={{
                        color: breakerRows[s.key]?.state === 'closed' ? 'var(--accent)' : breakerRows[s.key] ? '#e8a33d' : 'var(--muted)',
                        fontWeight: breakerRows[s.key]?.state === 'closed' ? undefined : 700,
                      }}>
                        {breakerRows[s.key]?.state === 'open'
                          ? `${tr('disabled')} (open)`
                          : breakerRows[s.key]?.state === 'half-open'
                            ? 'half-open'
                            : breakerRows[s.key]
                              ? breakerRows[s.key].state
                              : tr('dash')}
                        {(breakerRows[s.key]?.failures ?? 0) > 0
                          ? ` · ${num(breakerRows[s.key]?.failures ?? 0)} ${tr('colError')}`
                          : ''}
                      </span>
                    </div>
                  </div>
                  {canWrite('sources') && (
                    <>
                      <button style={btnGhost} onClick={() => void toggleSource(s.key, !s.enabled)}>
                        {s.enabled ? tr('disableSource') : tr('enableSource')}
                      </button>
                      {breakerRows[s.key] && (
                        <button
                          style={btnGhost}
                          disabled={busy === `breaker-${s.key}`}
                          onClick={() => void resetBreaker(s.key)}
                        >
                          {busy === `breaker-${s.key}` ? tr('loading') : 'Reset circuit'}
                        </button>
                      )}
                      <button style={btn} disabled={busy === s.key || !s.enabled} onClick={() => void runSource(s.key)}>
                        {busy === s.key ? tr('runningAction') : tr('runAction')}
                      </button>
                    </>
                  )}
                </li>
              ))}
              {sources.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('noSources')}</li>}
            </ul>
          </AdminSection>

          <AdminSection title={tr('ledgerTitle')}>
            <table style={table} aria-labelledby="ledger-caption">
              <caption id="ledger-caption" style={srOnly}>{tr('ledgerTitle')}</caption>
              <thead><tr>
                <th scope="col" style={th}>{tr('colSource')}</th>
                <th scope="col" style={th}>{tr('colStatus')}</th>
                <th scope="col" style={th}>{tr('colItems')}</th>
                <th scope="col" style={th}>{tr('colMessage')}</th>
                <th scope="col" style={th}>{tr('colTime')}</th>
              </tr></thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td style={{ ...td, direction: 'ltr' }}>{j.source}</td>
                    <td style={{ ...td, color: j.status === 'COMPLETED' ? 'var(--accent)' : j.status === 'FAILED' ? '#e05565' : 'inherit' }}>{j.status}</td>
                    <td style={td}>{num(j.itemsCount)}</td>
                    <td style={td}>{j.message ?? tr('dash')}</td>
                    <td style={td}>{dateTime(j.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </AdminSection>

          <AdminSection title={tr('rateLimitsTitle')}>
            <p style={{ ...muted, marginTop: 0 }}>{tr('rateLimitsCaption')}</p>
            <ResourceMessage status={health.status} error={health.error} retry={health.retry} />
            {health.status === 'loading' && health.data === null && <p style={muted}>{tr('loading')}</p>}
            {health.data !== null && (
              <table style={table} aria-labelledby="rate-limits-caption">
                <caption id="rate-limits-caption" style={srOnly}>{tr('rateLimitsTitle')}</caption>
                <thead><tr>
                  <th scope="col" style={th}>{tr('colSource')}</th>
                  <th scope="col" style={th}>{tr('colLastRun')}</th>
                  <th scope="col" style={th}>{tr('colRuns24h')}</th>
                  <th scope="col" style={th}>{tr('colFailures24h')}</th>
                  <th scope="col" style={th}>{tr('colThrottled24h')}</th>
                  <th scope="col" style={th}>{tr('colLastThrottle')}</th>
                </tr></thead>
                <tbody>
                  {healthRows.map((s) => {
                    const throttled = s.throttled24h > 0;
                    const lastRun = s.lastRunAt ? relativeTime(s.lastRunAt, localeTag(locale), now) : null;
                    return (
                      <tr key={s.key} style={throttled ? { background: 'rgba(232,163,61,.08)' } : undefined}>
                        <td style={td}>{s.label}</td>
                        <td style={td}>
                          {lastRun ?? tr('dash')}
                          {s.lastStatus && (
                            <span style={{
                              marginInlineStart: 6,
                              fontSize: 11,
                              color: s.lastStatus === 'FAILED' ? '#e05565' : 'var(--accent)',
                            }}>
                              · {s.lastStatus}
                            </span>
                          )}
                        </td>
                        {/* A source that never ran has no numbers to report. */}
                        <td style={td}>{s.runs24h > 0 ? num(s.runs24h) : tr('dash')}</td>
                        <td style={{ ...td, color: s.failures24h > 0 ? '#e05565' : undefined }}>
                          {s.failures24h > 0 ? num(s.failures24h) : tr('dash')}
                        </td>
                        <td style={{ ...td, color: throttled ? '#e8a33d' : undefined, fontWeight: throttled ? 700 : undefined }}>
                          {throttled ? num(s.throttled24h) : tr('dash')}
                        </td>
                        <td style={td}>{s.lastThrottleAt ? dateTime(s.lastThrottleAt) : tr('dash')}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </AdminSection>
        </>
      )}
    </AdminGate>
  );
}
