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
  AdminGate, AdminLoading, AdminSection, EmptyState, btnGhost, muted, srOnly, table, td, th,
  statCard, statGrid, statValue,
} from '../admin-ui';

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
  const data = res.data ?? null;
  const [busy, setBusy] = useState<'' | 'doctor' | 'sync'>('');
  const [msg, setMsg] = useState('');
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
    setBusy(kind);
    setMsg('');
    const path = kind === 'doctor' ? '/admin/storage/doctor' : '/admin/storage/sync';
    const out = await adminRequest<{ ok?: boolean }>(path, {
      method: 'POST',
      body: kind === 'sync' ? { limit: 5 } : undefined,
    });
    setBusy('');
    if (!out.ok) { setMsg(out.error ?? tr('error')); return; }
    if (kind === 'doctor') {
      setMsg(tr('storageDoctorDone', { state: out.data?.ok ? tr('storageHealthOk') : tr('storageHealthBad') }));
    } else {
      const r = (out.data ?? {}) as Record<string, unknown>;
      const detail = ['claimed', 'ready', 'failed'].map((k) => `${k}=${String(r[k] ?? 0)}`).join(' · ');
      setMsg(tr('storageSyncDone', { detail }));
    }
    res.retry();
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
            {msg && <p role="status" style={{ marginBottom: 12 }}>{msg}</p>}
            <div style={statGrid}>
              {cards.map(([label, value]) => (
                <div key={label} style={statCard}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>{label}</div>
                  <div style={statValue}>{value}</div>
                </div>
              ))}
            </div>
          </AdminSection>

          <AdminSection title={tr('storageRouting')}>
            <div className="adm-table-wrap">
              <table style={table} aria-labelledby="storage-routing-caption">
                <caption id="storage-routing-caption" style={srOnly}>{tr('storageRouting')}</caption>
                <tbody>
                  <tr><th scope="row" style={th}>{tr('storageRoutingMode')}</th><td style={td} dir="ltr"><code>{data.routing?.mode ?? data.mode}</code></td></tr>
                  <tr><th scope="row" style={th}>{tr('storageHotBase')}</th><td style={{ ...td, direction: 'ltr' }} dir="ltr">{data.routing?.hotBase ?? data.hotPublicBase ?? tr('dash')}</td></tr>
                  <tr><th scope="row" style={th}>{tr('storageCoverBase')}</th><td style={{ ...td, direction: 'ltr' }} dir="ltr">{data.routing?.coverBase ?? data.coverBase ?? tr('dash')}</td></tr>
                  <tr><th scope="row" style={th}>{tr('storageLastVerified')}</th><td style={td}>{data.lastVerifiedAt ? dateTime(data.lastVerifiedAt) : tr('dash')}</td></tr>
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
                  {data.replicas.map((r) => (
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
                          <td style={{ ...td, direction: 'ltr' }} dir="ltr">{r.lastError ?? tr('dash')}</td>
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
