'use client';

/**
 * /admin/archive — catalogue gaps (`/admin/archive/gaps`) and the user song
 * request queue (`/admin/archive/requests`, download tasks with source=REQUEST).
 */
import { useState } from 'react';
import Link from 'next/link';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import {
  AdminGate, AdminLoading, AdminSection, Badge, EmptyState, btnGhost, input, muted, srOnly, table, td, th,
  statCard, statGrid, statValue,
} from '../admin-ui';

interface Gaps {
  totalTracks: number;
  archivedTracks: number;
  coverage: Record<string, number>;
  missing: Record<string, number>;
  incompleteAlbums: { count: number; totalMissingTracks: number; albums: Array<{ artist: string; album: string; missing: number[] }> };
  requests: { pending: number; done: number; failed: number };
  artistCoverage: Array<{ artist: string; tracks: number; coverage: number }>;
}

interface ArchiveRequestRow {
  id: string;
  title: string;
  artist: string;
  status: string;
  trackId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  fulfilledAt: string | null;
}

const REQUEST_STATUSES = ['PENDING', 'DONE', 'FAILED'] as const;

export default function AdminArchivePage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  // The archive reads are open to any admin role on the API; editing requests
  // still needs downloads:write.
  const allowed = canRead('config') || canRead('downloads') || canRead('tracks');
  const writable = canWrite('downloads');
  const res = useResource<Gaps>(allowed ? '/admin/archive/gaps' : null);
  const [statusFilter, setStatusFilter] = useState('');
  const requestsPath = `/admin/archive/requests?limit=100${statusFilter ? `&status=${statusFilter}` : ''}`;
  const reqRes = useResource<{ requests?: ArchiveRequestRow[]; total?: number }>(allowed ? requestsPath : null);
  const d = res.data;
  const requests = reqRes.data?.requests ?? [];

  const statusLabel = (status: string) => {
    if (status === 'PENDING') return tr('archiveRequestPending');
    if (status === 'DONE') return tr('archiveRequestDone');
    if (status === 'FAILED') return tr('archiveRequestFailed');
    return status;
  };
  const statusTone = (status: string): 'ok' | 'warn' | 'bad' | undefined => {
    if (status === 'DONE') return 'ok';
    if (status === 'PENDING') return 'warn';
    if (status === 'FAILED') return 'bad';
    return undefined;
  };

  async function retryRequest(id: string) {
    if (busy) return;
    setBusy(`req-retry-${id}`);
    setMsg('');
    const out = await adminRequest(`/admin/downloads/${encodeURIComponent(id)}/retry`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('archiveRequestRetried') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      res.retry();
      reqRes.retry();
    }
  }

  async function deleteRequest(r: ArchiveRequestRow) {
    if (busy) return;
    if (!(await confirm(tr('archiveRequestDeleteConfirm', { title: r.title, artist: r.artist })))) return;
    setBusy(`req-delete-${r.id}`);
    setMsg('');
    const out = await adminRequest(`/admin/downloads/${encodeURIComponent(r.id)}`, { method: 'DELETE' });
    setBusy('');
    setMsg(out.ok ? tr('archiveRequestDeleted') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      res.retry();
      reqRes.retry();
    }
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {d && (
        <>
          <AdminSection title={tr('archiveGapsTitle')}>
            <p style={{ ...muted, marginTop: 0 }}>{tr('archiveDesc')}</p>
            <div style={statGrid}>
              {([
                ['archiveTotalTracks', num(d.totalTracks)],
                ['archiveArchived', num(d.archivedTracks)],
                ['archiveCover', `${num(d.coverage.cover)}٪`],
                ['archiveLyrics', `${num(d.coverage.lyrics)}٪`],
                ['archiveYear', `${num(d.coverage.year)}٪`],
                ['archiveGenre', `${num(d.coverage.genre)}٪`],
                ['archivePendingRequests', num(d.requests.pending)],
              ] as const).map(([key, value]) => (
                <div key={key} style={statCard}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>{tr(key)}</div>
                  <div style={statValue}>{value}</div>
                </div>
              ))}
            </div>
          </AdminSection>

          <AdminSection title={tr('archiveMissingTitle')}>
            <ul style={{ margin: 0, paddingInlineStart: 18, display: 'grid', gap: 6, fontSize: 13 }}>
              <li>{tr('archiveMissingCover')}: {num(d.missing.cover ?? 0)}</li>
              <li>{tr('archiveMissingLyrics')}: {num(d.missing.lyrics ?? 0)}</li>
              <li>{tr('archiveMissingYear')}: {num(d.missing.year ?? 0)}</li>
              <li>{tr('archiveMissingGenre')}: {num(d.missing.genre ?? 0)}</li>
              <li>{tr('archiveMissingIsrc')}: {num(d.missing.isrc ?? 0)}</li>
            </ul>
            <p style={{ marginBottom: 0, fontSize: 13 }}>
              {tr('archiveIncompleteAlbums', {
                count: num(d.incompleteAlbums.count),
                missing: num(d.incompleteAlbums.totalMissingTracks),
              })}
            </p>
          </AdminSection>

          <AdminSection title={tr('archiveArtistCoverageTitle')}>
            {d.artistCoverage.length === 0 ? <EmptyState title={tr('archiveArtistCoverageEmpty')} /> : (
              <ul className="adm-rank-list">
                {d.artistCoverage.map((a) => (
                  <li key={a.artist} className="adm-rank-row">
                    <span className="adm-rank-main">
                      <span className="adm-rank-title" style={{ fontWeight: 600 }}>{a.artist}</span>
                    </span>
                    <span className="adm-rank-meta">
                      {num(a.coverage)}٪ · {tr('analyticsTracks')}: {num(a.tracks)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </AdminSection>

          <ResourceMessage status={reqRes.status} error={reqRes.error} retry={reqRes.retry} />
          {reqRes.data !== null && (
            <AdminSection
              title={tr('archiveRequestsTitle', { n: num(requests.length) })}
              actions={(
                <>
                  <select
                    name="status"
                    aria-label={tr('archiveColStatus')}
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    style={{ ...input, width: 'auto' }}
                  >
                    <option value="">{tr('archiveRequestAll')}</option>
                    {REQUEST_STATUSES.map((s) => (
                      <option key={s} value={s}>{statusLabel(s)}</option>
                    ))}
                  </select>
                  <button type="button" style={btnGhost} onClick={() => { res.retry(); reqRes.retry(); }}>
                    {tr('adminRefresh')}
                  </button>
                </>
              )}
            >
              <p style={{ ...muted, marginTop: 0 }}>{tr('archiveRequestsDesc')}</p>
              {typeof reqRes.data.total === 'number' && reqRes.data.total > requests.length && (
                <p role="status" style={{ margin: '0 0 8px', fontSize: 12.5, color: 'var(--muted)' }}>
                  {tr('adminShowingOf', { shown: num(requests.length), total: num(reqRes.data.total) })}
                </p>
              )}
              {requests.length === 0 ? <EmptyState title={tr('archiveRequestsEmpty')} /> : (
                <div className="adm-table-wrap">
                  <table style={table} aria-labelledby="archive-requests-caption">
                    <caption id="archive-requests-caption" style={srOnly}>
                      {tr('archiveRequestsTitle', { n: num(requests.length) })}
                    </caption>
                    <thead><tr>
                      <th scope="col" style={th}>{tr('archiveColTitle')}</th>
                      <th scope="col" style={th}>{tr('archiveColArtist')}</th>
                      <th scope="col" style={th}>{tr('archiveColStatus')}</th>
                      <th scope="col" style={th}>{tr('archiveColCreated')}</th>
                      <th scope="col" style={th}>{tr('archiveColUpdated')}</th>
                      <th scope="col" style={th}>{tr('archiveColFulfilled')}</th>
                      <th scope="col" style={th}>{tr('archiveColError')}</th>
                      <th scope="col" style={th}><span style={srOnly}>{tr('colActions')}</span></th>
                    </tr></thead>
                    <tbody>
                      {requests.map((r) => (
                        <tr key={r.id}>
                          <td style={td}>{r.title}</td>
                          <td style={td}>{r.artist}</td>
                          <td style={td}>
                            <Badge tone={statusTone(r.status)}>{statusLabel(r.status)}</Badge>
                          </td>
                          <td style={td}>{dateTime(r.createdAt)}</td>
                          <td style={td}>{dateTime(r.updatedAt)}</td>
                          <td style={td}>{r.fulfilledAt ? dateTime(r.fulfilledAt) : tr('dash')}</td>
                          <td style={td}><span dir="ltr" style={{ display: 'inline-block', maxWidth: 220 }}>{r.error ?? tr('dash')}</span></td>
                          <td style={td}>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                              {r.trackId && (
                                <Link href={`/admin/tracks?q=${encodeURIComponent(r.title)}`} style={{ color: 'var(--accent)', fontSize: 12.5, fontWeight: 600 }}>
                                  {tr('archiveOpenTrack')}
                                </Link>
                              )}
                              {writable && r.status !== 'DONE' && (
                                <button
                                  type="button"
                                  style={btnGhost}
                                  disabled={busy !== ''}
                                  onClick={() => void retryRequest(r.id)}
                                >
                                  {busy === `req-retry-${r.id}` ? '…' : tr('archiveRequestRetry')}
                                </button>
                              )}
                              {writable && (
                                <button
                                  type="button"
                                  style={{ ...btnGhost, color: 'var(--danger-fg)' }}
                                  disabled={busy !== ''}
                                  onClick={() => void deleteRequest(r)}
                                >
                                  {tr('archiveRequestDelete')}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </AdminSection>
          )}
        </>
      )}
    </AdminGate>
  );
}
