'use client';

/**
 * /admin/downloads — the queue, discovery and manual stream attaching.
 * Reads only `/admin/downloads`.
 */
import { useState } from 'react';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, EmptyState, btn, btnGhost, h3, input, muted, row } from '../admin-ui';
import type { DownloadRow } from '../types';

interface ExternalResultItem {
  id: string;
  title: string;
  artist: string;
  album?: string;
  streamUrl: string;
  coverUrl?: string;
  duration: number;
  bitrate: number;
  source: string;
}

const DOWNLOAD_STATUS_LABEL_KEYS = {
  PENDING: 'adminDlPending',
  QUEUED: 'adminDlQueued',
  RUNNING: 'adminDlRunning',
  DONE: 'adminDlDone',
  FAILED: 'adminDlFailed',
  CANCELLED: 'adminDlCancelled',
} as const;
const downloadStatusLabel = (tr: ReturnType<typeof useLocale>['t'], s: string) =>
  s in DOWNLOAD_STATUS_LABEL_KEYS ? tr(DOWNLOAD_STATUS_LABEL_KEYS[s as keyof typeof DOWNLOAD_STATUS_LABEL_KEYS]) : s;

export default function DownloadsPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('downloads');
  const res = useResource<{ tasks?: DownloadRow[] }>(allowed ? '/admin/downloads' : null);
  const downloads = res.data?.tasks ?? [];
  const writable = canWrite('downloads');

  const [extQuery, setExtQuery] = useState('');
  const [extItems, setExtItems] = useState<ExternalResultItem[]>([]);
  const [extSearching, setExtSearching] = useState(false);
  const [mediaUrl, setMediaUrl] = useState('');
  const [resolvingUrl, setResolvingUrl] = useState(false);

  async function resolveMediaUrl(e: React.FormEvent) {
    e.preventDefault();
    if (resolvingUrl || !mediaUrl.trim()) return;
    setResolvingUrl(true);
    setMsg('');
    const out = await adminRequest<{ ok?: boolean; resolved?: { title: string; artist: string } }>('/admin/downloads/resolve-url', {
      method: 'POST',
      body: { url: mediaUrl.trim() },
    });
    setResolvingUrl(false);
    if (out.ok && out.data?.resolved) {
      setMsg(tr('adminResolvedAdded', { title: out.data.resolved.title, artist: out.data.resolved.artist }));
      setMediaUrl('');
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function searchExternal(e: React.FormEvent) {
    e.preventDefault();
    if (extSearching || !extQuery.trim()) return;
    setExtSearching(true);
    setMsg('');
    const out = await adminRequest<{ items?: ExternalResultItem[] }>(`/discover/search?q=${encodeURIComponent(extQuery.trim())}`);
    setExtSearching(false);
    if (out.ok && out.data?.items) {
      setExtItems(out.data.items);
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function importExternal(item: ExternalResultItem) {
    if (busy) return;
    setBusy(`import-${item.id}`);
    setMsg('');
    const out = await adminRequest('/discover/import', {
      method: 'POST',
      body: {
        title: item.title,
        artist: item.artist,
        album: item.album,
        streamUrl: item.streamUrl,
        coverUrl: item.coverUrl,
        duration: item.duration,
        bitrate: item.bitrate,
        source: item.source,
      },
    });
    setBusy('');
    setMsg(out.ok ? tr('adminAddedToArchive') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  async function discover(kind: 'chart' | 'podcasts', q: string, limit: number) {
    if (busy) return;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      setMsg(tr('adminChartsLimitInvalid'), 'error');
      return;
    }
    setBusy('discover');
    setMsg('');
    const out = await adminRequest<{ discovered?: number; created?: number }>('/admin/downloads/discover', { method: 'POST', body: { kind, q, limit } });
    setBusy('');
    setMsg(out.ok
      ? tr('msgDiscovered', { n: num(out.data?.discovered ?? 0), created: num(out.data?.created ?? 0) })
      : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  async function attachStream(id: string, streamUrl: string) {
    if (busy) return;
    setBusy(id);
    setMsg('');
    const out = await adminRequest(`/admin/downloads/${id}/attach`, { method: 'POST', body: { streamUrl } });
    setBusy('');
    setMsg(out.ok ? tr('msgStreamAttached') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  async function deleteDownload(task: DownloadRow) {
    if (busy) return;
    if (!(await confirm(tr('confirmDeleteDownload', { title: task.title })))) return;
    setBusy(task.id);
    setMsg('');
    const out = await adminRequest(`/admin/downloads/${task.id}`, { method: 'DELETE' });
    setBusy('');
    setMsg(out.ok ? tr('msgDownloadDeleted') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  async function retryDownload(id: string) {
    if (busy) return;
    setBusy(id);
    setMsg('');
    const out = await adminRequest<{ task?: { attempts?: number } }>(`/admin/downloads/${id}/retry`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('msgRetryRecorded', { n: num(out.data?.task?.attempts ?? 0) }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  async function fulfilDownloads() {
    if (busy) return;
    setBusy('fulfil');
    setMsg('');
    const out = await adminRequest<{ fulfilled?: number }>('/admin/downloads/fulfil', { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('msgFulfilled', { n: num(out.data?.fulfilled ?? 0) }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection
          title={tr('downloadsTitle')}
          actions={writable && (
            <button type="button" style={btnGhost} onClick={() => void fulfilDownloads()} disabled={busy !== ''}>
              {busy === 'fulfil' ? '…' : tr('autoFulfil')}
            </button>
          )}
        >
          <p style={{ ...muted, marginTop: 0 }}>{tr('downloadsDesc')}</p>
          {writable && (
            <div style={{ marginBottom: 20, padding: 12, border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card)' }}>
              <h3 style={{ ...h3, marginTop: 0 }}>{tr('adminDiscoverHeading')}</h3>
              <form onSubmit={searchExternal} className="adm-form-row">
                <input
                  name="extQuery"
                  value={extQuery}
                  onChange={(e) => setExtQuery(e.target.value)}
                  placeholder={tr('adminDiscoverPlaceholder')}
                  aria-label={tr('adminDiscoverPlaceholder')}
                  style={input}
                />
                <button type="submit" style={btn} disabled={extSearching}>
                  {extSearching ? tr('adminDiscoverSearching') : tr('adminDiscoverSearchAction')}
                </button>
              </form>
              <form onSubmit={resolveMediaUrl} className="adm-form-row">
                <input
                  name="mediaUrl"
                  value={mediaUrl}
                  onChange={(e) => setMediaUrl(e.target.value)}
                  placeholder={tr('adminResolvePlaceholder')}
                  aria-label={tr('adminResolvePlaceholder')}
                  style={input}
                  dir="ltr"
                />
                <button type="submit" style={btnGhost} disabled={resolvingUrl || !mediaUrl.trim()}>
                  {resolvingUrl ? tr('adminResolveBusy') : tr('adminResolveAction')}
                </button>
              </form>
              {extItems.length > 0 && (
                <div style={{ display: 'grid', gap: 6, maxHeight: 320, overflowY: 'auto' }}>
                  {extItems.map((item) => (
                    <div
                      key={`${item.source}-${item.id}`}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 10 }}
                    >
                      <div style={{ flex: 1, minWidth: 0, display: 'grid', gap: 2 }}>
                        <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</b>
                        <span style={{ ...muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.artist}{item.album ? ` · ${item.album}` : ''}
                        </span>
                        <span className="adm-mono" dir="ltr" style={{ fontSize: 11, color: 'var(--muted)', textAlign: 'start' }}>
                          {item.source} · {item.bitrate}kbps
                        </span>
                      </div>
                      <button
                        type="button"
                        style={{ ...btn, flex: 'none' }}
                        disabled={busy !== ''}
                        onClick={() => void importExternal(item)}
                      >
                        {busy === `import-${item.id}` ? '…' : tr('adminAddToArchive')}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {writable && (
            <form onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              void discover((fd.get('kind') as 'chart' | 'podcasts') ?? 'chart', String(fd.get('q') ?? ''), Number(fd.get('limit') ?? 20));
            }} className="adm-form-row" style={{ marginBottom: 16 }}>
              <select name="kind" aria-label={tr('discoverAction')} style={{ ...input, flex: '0 1 200px' }} defaultValue="chart">
                <option value="chart">{tr('deezerChart')}</option>
                <option value="podcasts">{tr('itunesPodcasts')}</option>
              </select>
              <input name="q" aria-label={tr('searchTermPlaceholder')} placeholder={tr('searchTermPlaceholder')} style={input} />
              <input name="limit" type="number" aria-label={tr('resultLimit')} defaultValue={20} min={1} max={100} style={{ ...input, flex: '0 1 100px' }} />
              <button type="submit" style={btn} disabled={busy !== ''}>{busy === 'discover' ? '…' : tr('discoverAction')}</button>
            </form>
          )}
          <div style={{ display: 'grid', gap: 8 }}>
            {downloads.map((d) => (
              <div key={d.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px' }}>
                <div style={row}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                      <b>{d.title}</b>
                      <span style={muted}>{d.artist}</span>
                      <span style={{ fontSize: 12, color: d.status === 'DONE' ? 'var(--accent)' : d.status === 'FAILED' ? 'var(--danger-fg)' : 'var(--muted)' }}>
                        {downloadStatusLabel(tr, d.status)}
                      </span>
                      <span className="adm-mono" dir="ltr" style={{ fontSize: 11, color: 'var(--muted)' }}>{d.source}</span>
                    </div>
                    {d.attempts > 0 && (
                      <span style={{ display: 'block', marginTop: 2, fontSize: 12, color: 'var(--muted)' }}>
                        {tr('attemptsLabel', { n: num(d.attempts) })}{d.nextAttemptAt ? tr('nextAttemptLabel', { when: dateTime(d.nextAttemptAt) }) : ''}
                      </span>
                    )}
                    {d.error && <div style={{ color: 'var(--danger-fg)', fontSize: 12, marginTop: 2 }}>{d.error}</div>}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {writable && d.status !== 'DONE' && (
                      <button type="button" style={btnGhost} disabled={busy !== ''} onClick={() => void retryDownload(d.id)}>{tr('retryAction')}</button>
                    )}
                    {writable && <button type="button" style={btnGhost} disabled={busy !== ''} onClick={() => void deleteDownload(d)}>{tr('deleteAction')}</button>}
                  </div>
                </div>
                {writable && d.status !== 'DONE' && (
                  <form onSubmit={(e) => {
                    e.preventDefault();
                    const u = new FormData(e.currentTarget).get('streamUrl') as string;
                    if (u) void attachStream(d.id, u);
                  }} className="adm-form-row" style={{ marginTop: 8, marginBottom: 0 }}>
                    <input name="streamUrl" aria-label={tr('realStreamPlaceholder')} placeholder={tr('realStreamPlaceholder')} dir="ltr" required style={input} />
                    <button type="submit" style={btn} disabled={busy !== ''}>{busy === d.id ? '…' : tr('attachProbe')}</button>
                  </form>
                )}
              </div>
            ))}
            {downloads.length === 0 && <EmptyState title={tr('adminQueueEmpty')} />}
          </div>
        </AdminSection>
      )}
    </AdminGate>
  );
}
