'use client';

/**
 * /admin/health — what the catalogue is missing, and the repair for each gap.
 *
 * The numbers come from `/admin/catalogue/health`; the three buttons run one
 * bounded batch each (`/admin/catalogue/action`), so the page stays a dashboard
 * instead of pretending a click finishes 18k lookups. Every run reports how many
 * rows it actually touched, and the cards refresh from the server afterwards.
 */
import { useState } from 'react';
import { useLocale } from '../../i18n';
import { IconRefresh } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import {
  AdminGate,
  AdminLoading,
  AdminSection,
  btnGhost,
  srOnly,
  table,
  td,
  th,
  h3,
  statCard,
  statGrid,
  statValue,
} from '../admin-ui';

/** Local layout tokens: the shared module exports sections, not page wrappers. */
const pageWrap: React.CSSProperties = { maxWidth: 1040, padding: '8px 0 40px' };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 16, padding: 16 };


interface Health {
  total: number;
  persianTitles: number;
  noLyrics: number;
  noCover: number;
  unverifiedStream: number;
  resolverRows: number;
  resolverUnverified: number;
  addedLast24h: number;
  topSources: Array<{ source: string; count: number }>;
}

type Action = 'lyrics' | 'covers' | 'warm';

export default function CatalogueHealthPage() {
  const { t: tr, num } = useLocale();
  const { canRead, canWrite } = useAdmin();
  const allowed = canRead('tracks');
  const res = useResource<{ ok: boolean; health: Health }>(allowed ? '/admin/catalogue/health' : null);
  const health = res.data?.health ?? null;
  const writable = canWrite('tracks');

  const [busy, setBusy] = useState<Action | ''>('');
  const [msg, setMsg] = useState('');
  const [msgTone, setMsgTone] = useState<'ok' | 'error'>('ok');

  async function run(action: Action) {
    setBusy(action);
    setMsg('');
    const out = await adminRequest<{ ok: boolean; result: Record<string, number> }>('/admin/catalogue/action', {
      method: 'POST',
      body: { action, limit: action === 'covers' ? 30 : action === 'warm' ? 150 : 300 },
    });
    setBusy('');
    if (!out.ok || !out.data) {
      setMsg(out.error ?? tr('adminHealthActionFailed'));
      setMsgTone('error');
      return;
    }
    const r = out.data.result ?? {};
    const fieldLabels: Record<string, Parameters<typeof tr>[0]> = {
      filled: 'adminHealthFieldFilled',
      missed: 'adminHealthFieldMissed',
      scanned: 'adminHealthFieldScanned',
      queued: 'adminHealthFieldQueued',
    };
    const detail = Object.entries(r)
      .filter(([k]) => k in fieldLabels)
      .map(([k, v]) => `${tr(fieldLabels[k])}: ${num(Number(v))}`)
      .join(' · ');
    setMsg(tr('adminHealthDone', { detail: detail || tr('adminHealthNoDetails') }));
    setMsgTone('ok');
    res.retry();
  }

  const cards: Array<[string, number, string]> = health
    ? [
        [tr('adminHealthTotal'), health.total, tr('adminHealthTotalHint')],
        [tr('adminHealthPersianTitles'), health.persianTitles, tr('adminHealthPersianHint')],
        [tr('adminHealthNoLyrics'), health.noLyrics, tr('adminHealthNoLyricsHint')],
        [tr('adminHealthNoCover'), health.noCover, tr('adminHealthNoCoverHint')],
        [tr('adminHealthUnverifiedStream'), health.unverifiedStream, tr('adminHealthUnverifiedHint')],
        [tr('adminHealthResolverUnverified'), health.resolverUnverified, tr('adminHealthResolverHint', { n: num(health.resolverRows) })],
        [tr('adminHealthAdded24h'), health.addedLast24h, tr('adminHealthAddedHint')],
      ]
    : [];

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />

      {health && (
        <div style={pageWrap}>
          <AdminSection
            title={tr('adminHealthTitle')}
            actions={
              <button type="button" onClick={res.retry} style={btnGhost} title={tr('adminRefresh')}>
                <IconRefresh size={14} /> {tr('adminRefresh')}
              </button>
            }
          >
            <div style={{ ...statGrid, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
              {cards.map(([label, value, hint]) => (
                <div key={label} style={statCard} title={hint}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>{label}</div>
                  <div style={statValue}>{num(value)}</div>
                  <div style={{ fontSize: 11, color: 'var(--muted)' }}>{hint}</div>
                </div>
              ))}
            </div>
          </AdminSection>

          <AdminSection title={tr('adminHealthBulkTitle')}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                style={btnGhost}
                disabled={!writable || busy !== ''}
                onClick={() => void run('lyrics')}
                title={tr('adminHealthLyricsTip')}
              >
                {busy === 'lyrics' ? tr('adminHealthLyricsBusy') : tr('adminHealthLyricsAction')}
              </button>
              <button
                type="button"
                style={btnGhost}
                disabled={!writable || busy !== ''}
                onClick={() => void run('covers')}
                title={tr('adminHealthCoversTip')}
              >
                {busy === 'covers' ? tr('adminHealthCoversBusy') : tr('adminHealthCoversAction')}
              </button>
              <button
                type="button"
                style={btnGhost}
                disabled={!writable || busy !== ''}
                onClick={() => void run('warm')}
                title={tr('adminHealthWarmTip')}
              >
                {busy === 'warm' ? tr('adminHealthWarmBusy') : tr('adminHealthWarmAction')}
              </button>
            </div>
            {!writable && (
              <p style={{ margin: '10px 0 0', fontSize: 12.5, color: 'var(--muted)' }}>{tr('adminHealthReadOnly')}</p>
            )}
            {msg && (
              <div
                role={msgTone === 'error' ? 'alert' : 'status'}
                style={{ marginTop: 12, color: msgTone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)', fontSize: 13 }}
              >
                {msg}
              </div>
            )}
          </AdminSection>

          <AdminSection title={tr('adminHealthSourcesTitle')}>
            <div style={card}>
              <h3 style={h3}>{tr('adminHealthTopSources')}</h3>
                            <div className="adm-table-wrap">
<table style={table}>
                <caption style={srOnly}>{tr('adminHealthTopSources')}</caption>
                <thead>
                  <tr>
                    <th scope="col" style={th}>{tr('colSource')}</th>
                    <th scope="col" style={th}>{tr('adminColTracks')}</th>
                  </tr>
                </thead>
                <tbody>
                  {health.topSources.length === 0 ? (
                    <tr>
                      <td style={td} colSpan={2}>
                        <span style={{ color: 'var(--muted)' }}>{tr('adminHealthSourcesEmpty')}</span>
                      </td>
                    </tr>
                  ) : health.topSources.map((row) => (
                    <tr key={row.source}>
                      <td style={td} dir="ltr"><code>{row.source}</code></td>
                      <td style={td}>{num(row.count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          </AdminSection>
        </div>
      )}
    </AdminGate>
  );
}
