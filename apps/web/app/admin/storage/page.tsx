'use client';

/**
 * /admin/storage - archive/storage posture from `/admin/storage/overview`.
 * Read-only status plus the existing doctor/sync actions (bounded batches).
 */
import { useState } from 'react';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import {
  AdminGate, AdminLoading, AdminSection, Badge, EmptyState, btnGhost, h3, input, muted, srOnly, table, td, th,
  statCard, statGrid, statValue,
} from '../admin-ui';

interface StorageStatus {
  arvanConfigured?: boolean;
  bandwidthMeter?: boolean;
}

interface UsageReport {
  meterEnabled?: boolean;
  days: number;
  fromDay: string;
  rows: Array<{ day: string; route: string; bytes: number; requests: number }>;
  totals: { bytes: number; requests: number };
  byRoute: Array<{ route: string; bytes: number; requests: number }>;
}

interface Overview {
  mode: string;
  hotConfigured: boolean;
  masterConfigured: boolean;
  coldAccounts: number;
  hotPublicBase: string | null;
  coverBase: string | null;
  envErrors: string[];
  disk: { freeBytes?: number; totalBytes?: number };
  routing: { mode?: string; hotBase?: string; directBase?: string; coverBase?: string } | null;
  replicas: Array<{ backend: string; status: string; count: number }>;
  lastVerifiedAt: string | null;
  objects: number;
  audio: { count: number; bytes: number };
  cover: { count: number; bytes: number };
  tracks: {
    total: number; archived: number; directTotal: number; directArchived: number; directPending: number;
    pendingBySource: Array<{ source: string; count: number }>;
  };
  failedReplicas: Array<{ id: string; backend: string; key: string; lastError: string | null; attempts: number; updatedAt: string }>;
}

const pageWrap: React.CSSProperties = { maxWidth: 1040, padding: '8px 0 40px' };

export default function StoragePage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite } = useAdmin();
  const allowed = canRead('config');
  const res = useResource<Overview>(allowed ? '/admin/storage/overview' : null);
  const statusRes = useResource<StorageStatus>(allowed ? '/admin/storage/status' : null);
  const usageAllowed = allowed && canRead('analytics');
  const [usageDays, setUsageDays] = useState(30);
  const usageRes = useResource<UsageReport>(usageAllowed ? `/admin/storage/usage?days=${usageDays}` : null);
  const data = res.data ?? null;
  const status = statusRes.data;
  const usage = usageRes.data;
  const [busy, setBusy] = useState<'' | 'doctor' | 'sync' | 'flush'>('');
  const [msg, setMsg] = useState('');
  const [msgTone, setMsgTone] = useState<'ok' | 'error'>('ok');
  const [flushMsg, setFlushMsg] = useState('');
  const [flushError, setFlushError] = useState('');
  const canSync = canWrite('jobs');

  const fmtBytes = (bytes: number) => {
    const units = [
      tr('adminSizeUnitBytes'), tr('adminSizeUnitKB'), tr('adminSizeUnitMB'),
      tr('adminSizeUnitGB'), tr('adminSizeUnitTB'),
    ];
    let v = Math.max(0, bytes);
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
    return `${num(Math.round(v * 10) / 10)} ${units[i]}`;
  };

  async function run(kind: 'doctor' | 'sync') {
    if (busy !== '') return;
    setBusy(kind);
    setMsg('');
    setMsgTone('ok');
    const path = kind === 'doctor' ? '/admin/storage/doctor' : '/admin/storage/sync';
    const out = await adminRequest<{ ok?: boolean }>(path, {
      method: 'POST',
      body: kind === 'sync' ? { limit: 5 } : undefined,
    });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'));
      setMsgTone('error');
      return;
    }
    if (kind === 'doctor') {
      setMsg(tr('storageDoctorDone', { state: out.data?.ok ? tr('storageHealthOk') : tr('storageHealthBad') }));
    } else {
      const r = (out.data ?? {}) as Record<string, unknown>;
      const detail = [
        `${tr('storageSyncClaimed')}=${num(Number(r.claimed ?? 0))}`,
        `${tr('storageSyncReady')}=${num(Number(r.ready ?? 0))}`,
        `${tr('storageSyncFailed')}=${num(Number(r.failed ?? 0))}`,
      ].join(' · ');
      setMsg(tr('storageSyncDone', { detail }));
    }
    res.retry();
    statusRes.retry();
  }

  async function flushBandwidth() {
    if (busy !== '') return;
    setBusy('flush');
    setFlushMsg('');
    setFlushError('');
    const out = await adminRequest<{ flushed?: number; bytes?: number; requests?: number }>(
      '/admin/storage/bandwidth/flush',
      { method: 'POST' },
    );
    setBusy('');
    if (!out.ok) {
      setFlushError(out.error ?? tr('error'));
      return;
    }
    const bytes = out.data?.bytes ?? 0;
    const requests = out.data?.requests ?? 0;
    setFlushMsg(tr('storageFlushDone', {
      flushed: num(out.data?.flushed ?? 0),
      bytes: fmtBytes(bytes),
      requests: num(requests),
    }));
    usageRes.retry();
    statusRes.retry();
  }

  const cards: Array<[string, string]> = data ? [
    [tr('storageTracksTotal'), num(data.tracks.total)],
    [tr('storageArchived'), num(data.tracks.archived)],
    [tr('storageDirectArchived'), `${num(data.tracks.directArchived)} / ${num(data.tracks.directTotal)}`],
    [tr('storageDirectPending'), num(data.tracks.directPending)],
    [tr('storageAudioBytes'), fmtBytes(data.audio.bytes)],
    [tr('storageCoverBytes'), fmtBytes(data.cover.bytes)],
    [tr('storageObjects'), num(data.objects)],
    [tr('storageDiskFree'), data.disk?.freeBytes !== undefined ? fmtBytes(data.disk.freeBytes) : '–'],
  ] : [];

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {data && (
        <div style={pageWrap}>
          <AdminSection
            title={tr('storageTitle')}
            actions={<>
              <button type="button" style={btnGhost} onClick={() => void run('doctor')} disabled={busy !== ''}>
                {busy === 'doctor' ? '…' : tr('storageDoctor')}
              </button>{' '}
              {canSync && (
                <button type="button" style={btnGhost} onClick={() => void run('sync')} disabled={busy !== ''}>
                  {busy === 'sync' ? '…' : tr('storageSync')}
                </button>
              )}
            </>}
          >
            <p style={{ ...muted, marginTop: 0 }}>{tr('storageDesc')}</p>
            {msg && (
              <p
                role={msgTone === 'error' ? 'alert' : 'status'}
                style={{ marginBottom: 12, color: msgTone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)' }}
              >
                {msg}
              </p>
            )}
            <div style={statGrid}>
              {cards.map(([label, value]) => (
                <div key={label} style={statCard}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>{label}</div>
                  <div style={statValue}>{value}</div>
                </div>
              ))}
            </div>
          </AdminSection>

          {usageAllowed && (
            <>
              <AdminLoading status={usageRes.status} hasData={usageRes.data !== null} />
              <ResourceMessage status={usageRes.status} error={usageRes.error} retry={usageRes.retry} />
              {usage && (
                <AdminSection
                  title={tr('storageMeterTitle')}
                  actions={<>
                    <label htmlFor="storage-usage-days" style={{ ...muted, alignSelf: 'center' }}>{tr('storageUsageDays')}</label>
                    <select
                      id="storage-usage-days"
                      value={usageDays}
                      onChange={(e) => setUsageDays(Number(e.target.value))}
                      style={{ ...input, width: 'auto' }}
                    >
                      {[7, 30, 90].map((d) => (
                        <option key={d} value={d}>{tr('storageUsageLastDays', { n: num(d) })}</option>
                      ))}
                    </select>
                    {canSync && (
                      <button type="button" style={btnGhost} disabled={busy !== ''} onClick={() => void flushBandwidth()}>
                        {busy === 'flush' ? '…' : tr('storageFlush')}
                      </button>
                    )}
                  </>}
                >
                  <p style={{ ...muted, marginTop: 0 }}>{tr('storageMeterDesc')}</p>
                  <p style={{ margin: '0 0 10px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Badge tone={usage.meterEnabled ? 'ok' : undefined}>
                      {usage.meterEnabled ? tr('storageMeterEnabled') : tr('storageMeterDisabled')}
                    </Badge>
                    <span style={muted}>
                      {tr('storageUsageTotals', {
                        days: num(usage.days),
                        bytes: fmtBytes(usage.totals.bytes),
                        requests: num(usage.totals.requests),
                      })}
                    </span>
                  </p>
                  {flushMsg && <p role="status" style={{ color: 'var(--accent-text)', fontSize: 13 }}>{flushMsg}</p>}
                  {flushError && <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 13 }}>{flushError}</p>}
                  {usage.rows.length === 0 ? <EmptyState title={tr('storageUsageEmpty')} /> : (
                    <>
                      <h3 style={h3}>{tr('storageUsageByRoute')}</h3>
                      <div className="adm-table-wrap">
                        <table style={table} aria-labelledby="storage-usage-route-caption">
                          <caption id="storage-usage-route-caption" style={srOnly}>{tr('storageUsageByRoute')}</caption>
                          <thead><tr>
                            <th scope="col" style={th}>{tr('storageColRoute')}</th>
                            <th scope="col" style={th}>{tr('storageColBytes')}</th>
                            <th scope="col" style={th}>{tr('storageColRequests')}</th>
                          </tr></thead>
                          <tbody>
                            {usage.byRoute.map((r) => (
                              <tr key={r.route}>
                                <td style={td} dir="ltr"><code>{r.route}</code></td>
                                <td style={td}>{fmtBytes(r.bytes)}</td>
                                <td style={td}>{num(r.requests)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <h3 style={h3}>{tr('storageUsageRows')}</h3>
                      <div className="adm-table-wrap" style={{ maxHeight: 420, overflowY: 'auto' }}>
                        <table style={table} aria-labelledby="storage-usage-rows-caption">
                          <caption id="storage-usage-rows-caption" style={srOnly}>{tr('storageUsageRows')}</caption>
                          <thead><tr>
                            <th scope="col" style={th}>{tr('storageColDay')}</th>
                            <th scope="col" style={th}>{tr('storageColRoute')}</th>
                            <th scope="col" style={th}>{tr('storageColBytes')}</th>
                            <th scope="col" style={th}>{tr('storageColRequests')}</th>
                          </tr></thead>
                          <tbody>
                            {usage.rows.map((r) => (
                              <tr key={`${r.day}-${r.route}`}>
                                <td style={td} dir="ltr">{r.day}</td>
                                <td style={td} dir="ltr"><code>{r.route}</code></td>
                                <td style={td}>{fmtBytes(r.bytes)}</td>
                                <td style={td}>{num(r.requests)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </AdminSection>
              )}
            </>
          )}

          <AdminSection title={tr('storageRouting')}>
            <AdminLoading status={statusRes.status} hasData={statusRes.data !== null} />
            <ResourceMessage status={statusRes.status} error={statusRes.error} retry={statusRes.retry} />
            <div className="adm-table-wrap">
              <table style={table} aria-labelledby="storage-routing-caption">
                <caption id="storage-routing-caption" style={srOnly}>{tr('storageRouting')}</caption>
                <tbody>
                  <tr><th scope="row" style={th}>{tr('storageRoutingMode')}</th><td style={td} dir="ltr"><code>{data.routing?.mode ?? data.mode}</code></td></tr>
                  <tr><th scope="row" style={th}>{tr('storageHotBase')}</th><td style={td}><span dir="ltr">{data.routing?.hotBase ?? data.hotPublicBase ?? tr('dash')}</span></td></tr>
                  <tr><th scope="row" style={th}>{tr('storageCoverBase')}</th><td style={td}><span dir="ltr">{data.routing?.coverBase ?? data.coverBase ?? tr('dash')}</span></td></tr>
                  <tr><th scope="row" style={th}>{tr('storageLastVerified')}</th><td style={td}>{data.lastVerifiedAt ? dateTime(data.lastVerifiedAt) : tr('dash')}</td></tr>
                  {status && (
                    <>
                      <tr>
                        <th scope="row" style={th}>{tr('storageArvanConfigured')}</th>
                        <td style={td}>{status.arvanConfigured ? tr('adminYes') : tr('adminNo')}</td>
                      </tr>
                      <tr>
                        <th scope="row" style={th}>{tr('storageBandwidthMeter')}</th>
                        <td style={td}>
                          <Badge tone={status.bandwidthMeter ? 'ok' : undefined}>
                            {status.bandwidthMeter ? tr('storageMeterEnabled') : tr('storageMeterDisabled')}
                          </Badge>
                        </td>
                      </tr>
                    </>
                  )}
                </tbody>
              </table>
            </div>
          </AdminSection>

          <AdminSection title={tr('storageReplicas')}>
            <div className="adm-table-wrap">
              <table style={table} aria-labelledby="storage-replicas-caption">
                <caption id="storage-replicas-caption" style={srOnly}>{tr('storageReplicas')}</caption>
                <thead><tr>
                  <th scope="col" style={th}>{tr('storageColBackend')}</th>
                  <th scope="col" style={th}>{tr('storageColStatus')}</th>
                  <th scope="col" style={th}>{tr('storageColCount')}</th>
                </tr></thead>
                <tbody>
                  {data.replicas.length === 0 ? (
                    <tr>
                      <td style={td} colSpan={3}>
                        <span style={{ color: 'var(--muted)' }}>{tr('storageNoReplicas')}</span>
                      </td>
                    </tr>
                  ) : data.replicas.map((r) => (
                    <tr key={`${r.backend}-${r.status}`}>
                      <td style={td} dir="ltr"><code>{r.backend}</code></td><td style={td} dir="ltr"><code>{r.status}</code></td><td style={td}>{num(r.count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </AdminSection>

          <AdminSection title={tr('storagePendingSources')}>
            {data.tracks.pendingBySource.length === 0
              ? <EmptyState title={tr('storageNoPending')} />
              : (
                <div className="adm-table-wrap">
                  <table style={table} aria-labelledby="storage-pending-caption">
                    <caption id="storage-pending-caption" style={srOnly}>{tr('storagePendingSources')}</caption>
                    <thead><tr>
                      <th scope="col" style={th}>{tr('storageColSource')}</th>
                      <th scope="col" style={th}>{tr('storageColCount')}</th>
                    </tr></thead>
                    <tbody>
                      {data.tracks.pendingBySource.map((s) => (
                        <tr key={s.source}><td style={td} dir="ltr"><code>{s.source}</code></td><td style={td}>{num(s.count)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </AdminSection>

          <AdminSection title={tr('storageFailedReplicas')}>
            {data.failedReplicas.length === 0
              ? <EmptyState title={tr('storageNoFailed')} />
              : (
                <div className="adm-table-wrap">
                  <table style={table} aria-labelledby="storage-failed-caption">
                    <caption id="storage-failed-caption" style={srOnly}>{tr('storageFailedReplicas')}</caption>
                    <thead><tr>
                      <th scope="col" style={th}>{tr('storageColBackend')}</th>
                      <th scope="col" style={th}>{tr('storageColError')}</th>
                      <th scope="col" style={th}>{tr('colTime')}</th>
                    </tr></thead>
                    <tbody>
                      {data.failedReplicas.map((r) => (
                        <tr key={r.id}>
                          <td style={td} dir="ltr"><code>{r.backend}</code></td>
                          <td style={td}><span dir="ltr">{r.lastError ?? tr('dash')}</span></td>
                          <td style={td}>{dateTime(r.updatedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </AdminSection>
        </div>
      )}
    </AdminGate>
  );
}
