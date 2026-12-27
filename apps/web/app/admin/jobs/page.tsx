'use client';

/**
 * /admin/jobs — the scheduler: create, run, enable/disable and delete jobs.
 * Reads only `/admin/jobs`.
 */
import { Fragment, useState } from 'react';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, Badge, EmptyState, btn, btnGhost, h3, input, muted, row, srOnly, table, td, th } from '../admin-ui';
import type { MessageKey } from '@kanzhe/core';
import type { ScheduledJobRow } from '../types';

const JOB_TYPE_KEYS: Record<string, MessageKey> = {
  'source.run': 'jobTypeSource',
  backup: 'jobTypeBackup',
  'playlist.generate': 'jobTypePlaylist',
  'chart.sync': 'jobTypeChartSync',
  'stream.health': 'jobTypeStreamHealth',
  'genre.refresh': 'jobTypeGenreRefresh',
  'artist.refresh': 'jobTypeArtistRefresh',
  'monitor.alert': 'jobTypeMonitorAlert',
  'lyrics.backfill': 'jobTypeLyricsBackfill',
  'storage.sync': 'jobTypeStorageSync',
  'storage.cleanup': 'jobTypeStorageCleanup',
  'bandwidth.flush': 'jobTypeBandwidthFlush',
};

/** Queue counters are API codes like PENDING/sending; translate the ones we know. */
function queueStatusLabel(tr: (key: MessageKey) => string, status: string): string {
  switch (status.toLowerCase()) {
    case 'pending': case 'queued': case 'waiting': return status.toLowerCase() === 'waiting' ? tr('adminQueueStatusWaiting') : status.toLowerCase() === 'queued' ? tr('adminJobStatusQueued') : tr('adminJobStatusPending');
    case 'running': case 'processing': case 'active': return status.toLowerCase() === 'active' ? tr('adminQueueStatusActive') : tr('adminJobStatusRunning');
    case 'completed': case 'succeeded': case 'success': case 'done': return tr('adminJobStatusCompleted');
    case 'failed': case 'error': return tr('adminJobStatusFailed');
    case 'cancelled': case 'canceled': return tr('adminQueueStatusCancelled');
    case 'skipped': return tr('adminQueueStatusSkipped');
    case 'paused': return tr('adminQueueStatusPaused');
    default: return status;
  }
}

interface OperationRow {
  id: string;
  kind: string;
  resourceId: string | null;
  status: string;
  progress: number;
  total: number | null;
  message: string | null;
  result: unknown;
  requestedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

type ChartResult = { source: string; seen: number; saved: number; playlist?: { id: string; title: string; trackCount: number } | null } | { source: string; error: string };

type ChartSource = 'all' | 'deezer' | 'itunes' | 'audius';

function formatResult(result: unknown): string {
  if (result === null || result === undefined) return '';
  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return String(result);
  }
}

export default function JobsPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { role, canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('jobs');
  const res = useResource<{ jobs?: ScheduledJobRow[]; types?: string[] }>(allowed ? '/admin/jobs' : null);
  const opsRes = useResource<{ operations?: OperationRow[] }>(allowed ? '/admin/operations' : null);
  const queueStatsRes = useResource<{
    jobs?: Array<{ status: string; count: number }>;
    downloads?: Array<{ status: string; count: number }>;
    operations?: Array<{ status: string; count: number }>;
  }>(allowed ? '/admin/queue/stats' : null);
  const jobs = res.data?.jobs ?? [];
  const operations = opsRes.data?.operations ?? [];
  const writable = canWrite('jobs');
  const canRunCharts = canWrite('tracks');
  const failed = jobs.filter((j) => j.lastStatus === 'FAILED');
  const jobTypes = (res.data?.types ?? Object.keys(JOB_TYPE_KEYS)).filter((t) => t !== 'backup' || role === 'superadmin');
  const typeLabel = (type: string) => (JOB_TYPE_KEYS[type] ? tr(JOB_TYPE_KEYS[type]!) : type);
  const [newJobType, setNewJobType] = useState('source.run');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{ name: string; interval: string; key: string; limit: string } | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [history, setHistory] = useState<Record<string, OperationRow[]>>({});
  const [historyLoading, setHistoryLoading] = useState('');
  const [historyError, setHistoryError] = useState('');

  const [expandedOp, setExpandedOp] = useState<string | null>(null);
  const [opDetails, setOpDetails] = useState<Record<string, OperationRow>>({});
  const [opLoading, setOpLoading] = useState('');
  const [opError, setOpError] = useState('');

  const [chartSource, setChartSource] = useState<ChartSource>('all');
  const [chartLimit, setChartLimit] = useState('50');
  const [chartBusy, setChartBusy] = useState(false);
  const [chartResults, setChartResults] = useState<ChartResult[] | null>(null);
  const [chartMsg, setChartMsg] = useState('');
  const [chartError, setChartError] = useState('');

  async function toggleOperation(id: string) {
    if (expandedOp === id) {
      setExpandedOp(null);
      return;
    }
    setExpandedOp(id);
    setOpError('');
    if (opDetails[id]) return;
    setOpLoading(id);
    const out = await adminRequest<{ operation?: OperationRow }>(`/admin/operations/${encodeURIComponent(id)}`);
    setOpLoading('');
    if (!out.ok || !out.data?.operation) {
      setOpError(out.error ?? tr('error'));
      return;
    }
    setOpDetails((prev) => ({ ...prev, [id]: out.data!.operation! }));
  }

  async function refreshOperations() {
    opsRes.retry();
    if (expandedOp) {
      setOpDetails((prev) => {
        const next = { ...prev };
        delete next[expandedOp];
        return next;
      });
    }
  }

  async function runCharts() {
    if (chartBusy) return;
    const limitNum = Number(chartLimit);
    if (!Number.isInteger(limitNum) || limitNum < 1 || limitNum > 50) {
      setChartError(tr('adminChartsLimitInvalid'));
      setChartResults(null);
      return;
    }
    setChartBusy(true);
    setChartMsg('');
    setChartError('');
    setChartResults(null);
    const out = await adminRequest<{ ok?: boolean; results?: ChartResult[] }>(
      `/admin/charts/${chartSource}/run?limit=${Math.round(limitNum)}`,
      { method: 'POST' },
    );
    setChartBusy(false);
    if (!out.ok) {
      setChartError(out.error ?? tr('error'));
      return;
    }
    const results = out.data?.results ?? [];
    setChartResults(results);
    if (results.length === 0) setChartError(tr('adminChartsNoResults'));
    const failedSources = results.filter((r): r is { source: string; error: string } => 'error' in r);
    if (failedSources.length > 0) {
      setChartError(tr('adminChartsPartial', { detail: failedSources.map((r) => `${r.source}: ${r.error}`).join(' · ') }));
    } else {
      setChartMsg(tr('adminChartsDone', {
        saved: num(results.reduce((sum, r) => sum + ('saved' in r ? r.saved : 0), 0)),
        seen: num(results.reduce((sum, r) => sum + ('seen' in r ? r.seen : 0), 0)),
        source: chartSource,
      }));
    }
    res.retry();
  }

  const opStatusLabel = (status: string) => {
    if (status === 'RUNNING') return tr('adminOperationRunning');
    if (status === 'SUCCEEDED') return tr('adminOperationSucceeded');
    if (status === 'FAILED') return tr('adminOperationFailed');
    if (status === 'PENDING' || status === 'QUEUED') return tr('adminJobStatusPending');
    return queueStatusLabel(tr, status);
  };
  const opTone = (status: string): 'ok' | 'warn' | 'bad' | undefined => {
    if (status === 'SUCCEEDED') return 'ok';
    if (status === 'RUNNING') return 'warn';
    if (status === 'FAILED') return 'bad';
    return undefined;
  };

  async function createJob(name: string, type: string, key: string, intervalMinutes: number) {
    if (busy === 'create') return false;
    setMsg('');
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 43200) {
      setMsg(tr('adminJobIntervalInvalid'), 'error');
      return false;
    }
    if (type === 'source.run' && !key.trim()) {
      setMsg(tr('adminJobKeyRequired'), 'error');
      return false;
    }
    setBusy('create');
    const payload = type === 'source.run' ? { key: key.trim(), limit: 15 } : undefined;
    const out = await adminRequest('/admin/jobs', { method: 'POST', body: { name, type, payload, intervalMinutes } });
    setBusy('');
    setMsg(out.ok ? tr('msgJobCreated') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) res.retry();
    return out.ok;
  }

  async function runJob(id: string) {
    setBusy(id);
    setMsg('');
    const out = await adminRequest<{ outcome?: { message?: string } }>(`/admin/jobs/${id}/run`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('msgJobRan', { message: out.data?.outcome?.message ?? '' }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
    // A manual run creates an operation and changes the job's lastStatus, so the
    // operations ledger and queue counters must be re-read as well.
    opsRes.retry();
    queueStatsRes.retry();
  }

  async function toggleJob(job: ScheduledJobRow, enabled: boolean) {
    if (busy === job.id) return;
    setBusy(job.id);
    setMsg('');
    const out = await adminRequest(`/admin/jobs/${job.id}/toggle`, { method: 'POST', body: { enabled } });
    setBusy('');
    setMsg(out.ok
      ? tr('msgJobToggled', { name: job.name, state: enabled ? tr('enabled') : tr('disabled') })
      : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  async function deleteJob(job: ScheduledJobRow) {
    if (!(await confirm(tr('confirmDeleteJob', { name: job.name })))) return;
    setBusy(job.id);
    setMsg('');
    const out = await adminRequest(`/admin/jobs/${job.id}`, { method: 'DELETE' });
    setBusy('');
    setMsg(out.ok ? tr('msgJobDeleted') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  function startEdit(job: ScheduledJobRow) {
    setEditingId(job.id);
    setEditDraft({
      name: job.name,
      interval: String(job.intervalMinutes),
      key: job.payload?.key ?? '',
      limit: job.payload?.limit != null ? String(job.payload.limit) : '15',
    });
  }

  function cancelEdit() {
    setEditingId(null);
    setEditDraft(null);
  }

  async function saveEdit(job: ScheduledJobRow) {
    if (!editDraft || busy === job.id) return;
    const name = editDraft.name.trim();
    const intervalMinutes = Number(editDraft.interval);
    if (!name) {
      setMsg(tr('adminJobNameRequired'), 'error');
      return;
    }
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 43200) {
      setMsg(tr('adminJobIntervalInvalid'), 'error');
      return;
    }
    let payload: Record<string, unknown> | undefined;
    if (job.type === 'source.run') {
      const key = editDraft.key.trim();
      if (!key) {
        setMsg(tr('adminJobKeyRequired'), 'error');
        return;
      }
      const rawLimit = editDraft.limit.trim();
      const limit = rawLimit === '' ? undefined : Number(rawLimit);
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
        setMsg(tr('adminJobLimitInvalid'), 'error');
        return;
      }
      payload = { ...(job.payload ?? {}), key, ...(limit !== undefined ? { limit } : {}) };
    }
    setBusy(job.id);
    setMsg('');
    const out = await adminRequest(`/admin/jobs/${job.id}`, {
      method: 'PATCH',
      body: { name, intervalMinutes, ...(payload ? { payload } : {}) },
    });
    setBusy('');
    if (out.ok) {
      setMsg(tr('adminJobUpdated'));
      cancelEdit();
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function toggleHistory(job: ScheduledJobRow) {
    if (historyId === job.id) {
      setHistoryId(null);
      return;
    }
    setHistoryId(job.id);
    setHistoryError('');
    setHistoryLoading(job.id);
    const out = await adminRequest<{ operations?: OperationRow[] }>(
      `/admin/operations?resourceId=${encodeURIComponent(job.id)}`,
    );
    setHistoryLoading('');
    if (!out.ok) {
      setHistoryError(out.error ?? tr('error'));
      return;
    }
    const rows = out.data?.operations ?? [];
    setHistory((prev) => ({ ...prev, [job.id]: rows }));
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection title={tr('jobsTitle', { n: num(jobs.length) })}>
          <p style={{ ...muted, marginTop: 0 }}>{tr('jobsDesc')}</p>
          {writable && (
            <form onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const fd = new FormData(form);
              void createJob(String(fd.get('name') ?? ''), String(fd.get('type') ?? 'source.run'), String(fd.get('key') ?? ''), Number(fd.get('interval') ?? 360)).then((ok) => { if (ok) { form.reset(); setNewJobType('source.run'); } });
            }} className="adm-form-row">
              <input name="name" aria-label={tr('jobNamePlaceholder')} placeholder={tr('jobNamePlaceholder')} style={input} required />
              <select
                name="type"
                aria-label={tr('colType')}
                value={newJobType}
                onChange={(e) => setNewJobType(e.target.value)}
                style={{ ...input, flex: '0 1 200px' }}
              >
                {jobTypes.map((t) => (
                  <option key={t} value={t}>{typeLabel(t)}</option>
                ))}
              </select>
              <input
                name="key"
                aria-label={tr('sourceKeyPlaceholder')}
                placeholder={tr('sourceKeyPlaceholder')}
                dir="ltr"
                style={input}
                required={newJobType === 'source.run'}
                disabled={newJobType !== 'source.run'}
              />
              <input name="interval" type="number" aria-label={tr('colInterval')} min={5} max={43200} step={1} defaultValue={360} required style={{ ...input, flex: '0 1 120px' }} />
              <button style={btn} disabled={busy === 'create'}>{busy === 'create' ? '…' : tr('add')}</button>
            </form>
          )}
                    <div className="adm-table-wrap">
<table style={table} aria-labelledby="jobs-caption">
            <caption id="jobs-caption" style={srOnly}>{tr('jobsTitle', { n: num(jobs.length) })}</caption>
            <thead><tr>
              <th scope="col" style={th}>{tr('colName')}</th>
              <th scope="col" style={th}>{tr('colType')}</th>
              <th scope="col" style={th}>{tr('colInterval')}</th>
              <th scope="col" style={th}>{tr('adminColNextRun')}</th>
              <th scope="col" style={th}>{tr('colLastRun')}</th>
              <th scope="col" style={th}>{tr('colStatus')}</th>
              <th scope="col" style={th}></th>
            </tr></thead>
            <tbody>{jobs.map((j) => {
              const draft = editingId === j.id ? editDraft : null;
              const showHistory = historyId === j.id;
              const jobHistory = history[j.id] ?? [];
              return (
                <Fragment key={j.id}>
                  {draft ? (
                    <tr>
                      <td style={td}>
                        <input
                          aria-label={tr('colName')}
                          value={draft.name}
                          onChange={(e) => setEditDraft({ ...draft, name: e.target.value })}
                          style={input}
                          maxLength={120}
                        />
                      </td>
                      <td style={td}>
                        <div>{typeLabel(j.type)}</div>
                        {j.type === 'source.run' && (
                          <div style={{ display: 'grid', gap: 6, marginTop: 6 }}>
                            <input
                              aria-label={tr('sourceKeyPlaceholder')}
                              placeholder={tr('sourceKeyPlaceholder')}
                              value={draft.key}
                              onChange={(e) => setEditDraft({ ...draft, key: e.target.value })}
                              dir="ltr"
                              style={input}
                            />
                            <input
                              type="number"
                              aria-label={tr('adminJobLimit')}
                              placeholder={tr('adminJobLimit')}
                              min={1}
                              max={100}
                              step={1}
                              value={draft.limit}
                              onChange={(e) => setEditDraft({ ...draft, limit: e.target.value })}
                              dir="ltr"
                              style={input}
                            />
                          </div>
                        )}
                        <div style={{ ...muted, fontSize: 11, marginTop: 4 }}>{tr('adminJobTypeLocked')}</div>
                      </td>
                      <td style={td}>
                        <input
                          type="number"
                          aria-label={tr('colInterval')}
                          min={5}
                          max={43200}
                          step={1}
                          value={draft.interval}
                          onChange={(e) => setEditDraft({ ...draft, interval: e.target.value })}
                          dir="ltr"
                          style={{ ...input, maxWidth: 110 }}
                        />
                      </td>
                      <td style={td}>{j.enabled && j.nextRunAt ? dateTime(j.nextRunAt) : tr('dash')}</td>
                      <td style={td}>{j.lastRunAt ? dateTime(j.lastRunAt) : tr('dash')}</td>
                      <td style={td}>
                        {j.lastStatus ? (
                          <Badge tone={j.lastStatus === 'OK' ? 'ok' : j.lastStatus === 'FAILED' ? 'bad' : undefined}>
                            {j.lastStatus === 'OK' ? tr('adminJobOk') : j.lastStatus === 'FAILED' ? tr('adminJobFailed') : j.lastStatus}
                          </Badge>
                        ) : <span style={muted}>{tr('dash')}</span>}
                      </td>
                      <td style={td}>
                        <button type="button" style={btn} disabled={busy === j.id} onClick={() => void saveEdit(j)}>
                          {busy === j.id ? '…' : tr('adminJobSave')}
                        </button>{' '}
                        <button type="button" style={btnGhost} disabled={busy === j.id} onClick={cancelEdit}>
                          {tr('adminJobCancel')}
                        </button>
                      </td>
                    </tr>
                  ) : (
                    <tr>
                      <td style={td}>{j.name}</td>
                      <td style={td}>
                        {typeLabel(j.type)}
                        {j.payload?.key && <span className="adm-mono" dir="ltr" style={{ marginInlineStart: 6, color: 'var(--muted)' }}>{j.payload.key}</span>}
                      </td>
                      <td style={td}>{tr('minutesShortAdmin', { n: num(j.intervalMinutes) })}</td>
                      <td style={td}>{j.enabled && j.nextRunAt ? dateTime(j.nextRunAt) : tr('dash')}</td>
                      <td style={td}>{j.lastRunAt ? dateTime(j.lastRunAt) : tr('dash')}</td>
                      <td style={td}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          {j.lastStatus ? (
                            <Badge tone={j.lastStatus === 'OK' ? 'ok' : j.lastStatus === 'FAILED' ? 'bad' : undefined}>
                              {j.lastStatus === 'OK' ? tr('adminJobOk') : j.lastStatus === 'FAILED' ? tr('adminJobFailed') : j.lastStatus}
                            </Badge>
                          ) : <span style={muted}>{tr('dash')}</span>}
                          {!j.enabled && <span style={muted}>{tr('disabled')}</span>}
                        </span>
                        {j.lastOperationId && (
                          <div title={`${tr('adminOperationId')}: ${j.lastOperationId}`} className="adm-mono" dir="ltr" style={{ ...muted, fontSize: 11 }}>
                            {j.lastOperationId.slice(0, 8)}
                          </div>
                        )}
                      </td>
                      <td style={td}>
                        <button type="button" style={btnGhost} aria-expanded={showHistory} onClick={() => void toggleHistory(j)}>
                          {showHistory ? tr('adminJobHistoryHide') : tr('adminJobHistory')}
                        </button>{' '}
                        {writable && (
                          <>
                            <button type="button" style={btnGhost} disabled={busy === j.id} onClick={() => startEdit(j)}>{tr('adminJobEdit')}</button>{' '}
                            <button style={btnGhost} disabled={busy === j.id} onClick={() => void runJob(j.id)}>{busy === j.id ? '…' : tr('runAction')}</button>{' '}
                            <button style={btnGhost} disabled={busy === j.id} onClick={() => void toggleJob(j, !j.enabled)}>{j.enabled ? tr('disableSource') : tr('enableSource')}</button>{' '}
                            <button style={btnGhost} disabled={busy === j.id} onClick={() => void deleteJob(j)}>{tr('deleteAction')}</button>
                          </>
                        )}
                      </td>
                    </tr>
                  )}
                  {showHistory && (
                    <tr>
                      <td colSpan={7} style={{ ...td, background: 'color-mix(in srgb, var(--fg) 3%, transparent)' }}>
                        {historyLoading === j.id ? (
                          <span style={muted}>{tr('adminJobHistoryLoading')}</span>
                        ) : historyError ? (
                          <div role="alert" style={{ display: 'grid', gap: 6 }}>
                            <span style={{ color: 'var(--danger-fg)', fontSize: 12.5 }}>{historyError}</span>
                            <button type="button" style={btnGhost} onClick={() => void toggleHistory(j)}>{tr('retryAction')}</button>
                          </div>
                        ) : jobHistory.length === 0 ? (
                          <span style={muted}>{tr('adminJobHistoryEmpty')}</span>
                        ) : (
                          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
                            {jobHistory.map((op) => (
                              <li key={op.id} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 12.5 }}>
                                <Badge tone={opTone(op.status)}>{opStatusLabel(op.status)}</Badge>
                                <span style={muted}>{dateTime(op.createdAt)}</span>
                                {op.message && <span style={{ color: 'var(--fg)' }}>{op.message}</span>}
                                <span className="adm-mono" dir="ltr" style={{ ...muted, fontSize: 11 }}>{op.id.slice(0, 8)}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}</tbody>
          </table>
          </div>
          {jobs.length === 0 && <EmptyState title={tr('noJobs')} />}
          {failed.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <h3 style={h3}>{tr('adminAttentionJobs', { n: num(failed.length) })}</h3>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
                {failed.map((j) => (
                  <li key={j.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 10 }}>
                    <div style={row}>
                      <div>
                        <b>{j.name}</b>{' '}
                        <span style={muted}>
                          {typeLabel(j.type)}
                          {j.payload?.key && <span className="adm-mono" dir="ltr" style={{ marginInlineStart: 4 }}>{j.payload.key}</span>}
                        </span>
                        <div style={{ color: 'var(--danger-fg)', fontSize: 12, marginTop: 4 }}>{j.lastMessage}</div>
                      </div>
                      {writable && (
                        <button style={btnGhost} disabled={busy === j.id} onClick={() => void runJob(j.id)}>{busy === j.id ? '…' : tr('runAction')}</button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </AdminSection>
      )}
      {allowed && (
        <>
          <AdminLoading status={opsRes.status} hasData={opsRes.data !== null} />
          <ResourceMessage status={opsRes.status} error={opsRes.error} retry={opsRes.retry} />
          {opsRes.data !== null && (
            <AdminSection
              title={tr('adminOperationsTitle', { n: num(operations.length) })}
              actions={(
                <button type="button" style={btnGhost} onClick={() => void refreshOperations()}>
                  {tr('adminRefresh')}
                </button>
              )}
            >
              <p style={{ ...muted, marginTop: 0 }}>{tr('adminOperationsDesc')}</p>
              {opError && <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 12 }}>{opError}</p>}
              {operations.length === 0 ? <EmptyState title={tr('adminOperationsEmpty')} /> : (
                <ul className="adm-rank-list">
                  {operations.map((op) => {
                    const isOpen = expandedOp === op.id;
                    const detail = opDetails[op.id];
                    const progressLabel = op.total
                      ? `${num(op.progress)} / ${num(op.total)}`
                      : num(op.progress);
                    return (
                      <li key={op.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 10, display: 'grid', gap: 6 }}>
                        <div style={row}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                              <span className="adm-mono" dir="ltr" style={{ color: 'var(--fg)', fontWeight: 600 }}>{op.kind}</span>
                              <Badge tone={opTone(op.status)}>{opStatusLabel(op.status)}</Badge>
                              {op.resourceId && (
                                <span className="adm-mono" dir="ltr" style={{ ...muted, fontSize: 11 }}>{op.resourceId}</span>
                              )}
                            </div>
                            <div style={muted}>
                              {dateTime(op.createdAt)} · {tr('adminOperationProgress')}: {progressLabel}
                              {op.message ? ` · ${op.message}` : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            style={btnGhost}
                            aria-expanded={isOpen}
                            onClick={() => void toggleOperation(op.id)}
                          >
                            {isOpen ? tr('adminOperationHide') : tr('adminOperationDetails')}
                          </button>
                        </div>
                        {isOpen && (
                          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8, display: 'grid', gap: 6 }}>
                            {opLoading === op.id && <span style={muted}>{tr('adminOperationLoading')}</span>}
                            {detail && (
                              <>
                                <div style={muted}>
                                  {tr('adminOperationKind')}: <span className="adm-mono" dir="ltr">{detail.kind}</span>
                                  {' · '}
                                  {tr('adminOperationStatus')}: {opStatusLabel(detail.status)}
                                  {' · '}
                                  {tr('adminOperationRequestedBy')}: <span className="adm-mono" dir="ltr">{detail.requestedBy ?? tr('dash')}</span>
                                </div>
                                {detail.resourceId && (
                                  <div style={muted}>
                                    {tr('adminOperationResource')}: <span className="adm-mono" dir="ltr">{detail.resourceId}</span>
                                  </div>
                                )}
                                {detail.message && (
                                  <div style={muted}>{tr('adminOperationMessage')}: {detail.message}</div>
                                )}
                                {detail.result !== null && detail.result !== undefined && (
                                  <div style={{ display: 'grid', gap: 4 }}>
                                    <span style={muted}>{tr('adminOperationResult')}</span>
                                    <pre className="adm-mono" dir="ltr" style={resultPre}>{formatResult(detail.result)}</pre>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </AdminSection>
          )}
          {allowed && (
            <AdminSection
              title={tr('adminQueueStatsTitle')}
              actions={(
                <button type="button" style={btnGhost} onClick={() => queueStatsRes.retry()}>
                  {tr('adminRefresh')}
                </button>
              )}
            >
              <AdminLoading status={queueStatsRes.status} hasData={queueStatsRes.data !== null} />
              <ResourceMessage status={queueStatsRes.status} error={queueStatsRes.error} retry={queueStatsRes.retry} />
              {queueStatsRes.data && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                  {([
                    ['jobs', tr('adminQueueJobs')],
                    ['downloads', tr('adminQueueDownloads')],
                    ['operations', tr('adminQueueOperations')],
                  ] as const).map(([key, label]) => {
                    const rows = queueStatsRes.data?.[key] ?? [];
                    return (
                      <div key={key} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px' }}>
                        <div style={{ fontWeight: 700, marginBottom: 6 }}>{label}</div>
                        {rows.length === 0 ? (
                          <span style={muted}>{tr('analyticsNoData')}</span>
                        ) : (
                          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4 }}>
                            {rows.map((row) => (
                              <li key={row.status} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                                <span style={{ color: 'var(--muted)' }}>{queueStatusLabel(tr, row.status)}</span>
                                <b>{num(row.count)}</b>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </AdminSection>
          )}
          {canRunCharts && (
            <AdminSection title={tr('adminChartsTitle')}>
              <p style={{ ...muted, marginTop: 0 }}>{tr('adminChartsDesc')}</p>
              <div className="adm-form-row">
                <label htmlFor="chart-source" style={{ ...muted, alignSelf: 'center' }}>{tr('adminChartsSource')}</label>
                <select
                  id="chart-source"
                  value={chartSource}
                  onChange={(e) => setChartSource(e.target.value as ChartSource)}
                  style={{ ...input, flex: '0 1 180px' }}
                >
                  <option value="all">{tr('adminChartsAll')}</option>
                  <option value="deezer">Deezer</option>
                  <option value="itunes">iTunes</option>
                  <option value="audius">Audius</option>
                </select>
                <label htmlFor="chart-limit" style={{ ...muted, alignSelf: 'center' }}>{tr('adminChartsLimit')}</label>
                <input
                  id="chart-limit"
                  type="number"
                  min={1}
                  max={50}
                  step={1}
                  value={chartLimit}
                  onChange={(e) => setChartLimit(e.target.value)}
                  dir="ltr"
                  style={{ ...input, flex: '0 1 110px' }}
                />
                <button type="button" style={btn} disabled={chartBusy} onClick={() => void runCharts()}>
                  {chartBusy ? tr('adminChartsRunning') : tr('adminChartsRun')}
                </button>
              </div>
              {chartMsg && <p role="status" style={{ color: 'var(--accent-text)', fontSize: 13, marginBottom: 8 }}>{chartMsg}</p>}
              {chartError && <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 13, marginBottom: 8 }}>{chartError}</p>}
              {chartResults && chartResults.length > 0 && (
                <ul className="adm-rank-list">
                  {chartResults.map((r) => (
                    <li key={r.source} className="adm-rank-row">
                      <span className="adm-mono" dir="ltr" style={{ color: 'var(--fg)', flex: 'none' }}>{r.source}</span>
                      <span className="adm-rank-main">
                        <span className="adm-rank-sub" style={{ whiteSpace: 'normal' }}>
                          {'error' in r
                            ? tr('adminChartsPartial', { detail: r.error })
                            : tr('adminChartsDone', { saved: num(r.saved), seen: num(r.seen), source: r.source })
                              + (r.playlist ? ` · ${r.playlist.title} (${num(r.playlist.trackCount)})` : '')}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </AdminSection>
          )}
        </>
      )}
    </AdminGate>
  );
}

const resultPre: React.CSSProperties = {
  margin: 0,
  padding: 10,
  borderRadius: 8,
  border: '1px solid var(--border)',
  background: 'var(--bg)',
  fontSize: 11.5,
  maxHeight: 240,
  overflow: 'auto',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
};
