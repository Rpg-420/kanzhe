'use client';

/**
 * /admin/jobs — the scheduler: create, run, enable/disable and delete jobs.
 * Reads only `/admin/jobs`.
 */
import { useState } from 'react';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, Badge, EmptyState, btn, btnGhost, h3, input, muted, row, srOnly, table, td, th } from '../admin-ui';
import type { ScheduledJobRow } from '../types';

const JOB_TYPE_KEYS: Record<string, 'jobTypeSource' | 'jobTypeBackup' | 'jobTypePlaylist'> = {
  'source.run': 'jobTypeSource',
  backup: 'jobTypeBackup',
  'playlist.generate': 'jobTypePlaylist',
};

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
  const allowed = canRead('jobs');
  const res = useResource<{ jobs?: ScheduledJobRow[] }>(allowed ? '/admin/jobs' : null);
  const opsRes = useResource<{ operations?: OperationRow[] }>(allowed ? '/admin/operations' : null);
  const jobs = res.data?.jobs ?? [];
  const operations = opsRes.data?.operations ?? [];
  const writable = canWrite('jobs');
  const canRunCharts = canWrite('tracks');
  const failed = jobs.filter((j) => j.lastStatus === 'FAILED');
  const typeLabel = (j: ScheduledJobRow) => (JOB_TYPE_KEYS[j.type] ? tr(JOB_TYPE_KEYS[j.type]) : j.type);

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
    if (!Number.isFinite(limitNum) || limitNum < 1) {
      setChartError(tr('error'));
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
    return status;
  };
  const opTone = (status: string): 'ok' | 'warn' | 'bad' | undefined => {
    if (status === 'SUCCEEDED') return 'ok';
    if (status === 'RUNNING') return 'warn';
    if (status === 'FAILED') return 'bad';
    return undefined;
  };

  async function createJob(name: string, type: string, key: string, intervalMinutes: number) {
    if (busy === 'create') return;
    setBusy('create');
    const payload = type === 'source.run' ? { key: key.trim(), limit: 15 } : undefined;
    setMsg('');
    const out = await adminRequest('/admin/jobs', { method: 'POST', body: { name, type, payload, intervalMinutes } });
    setBusy('');
    setMsg(out.ok ? tr('msgJobCreated') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) res.retry();
    return out.ok;
  }

  async function runJob(id: string) {
    setBusy(id);
    const out = await adminRequest<{ outcome?: { message?: string } }>(`/admin/jobs/${id}/run`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('msgJobRan', { message: out.data?.outcome?.message ?? '' }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  async function toggleJob(id: string, enabled: boolean) {
    if (busy === id) return;
    setBusy(id);
    setMsg('');
    const out = await adminRequest(`/admin/jobs/${id}/toggle`, { method: 'POST', body: { enabled } });
    setBusy('');
    if (!out.ok) setMsg(out.error ?? tr('error'), 'error');
    res.retry();
  }

  async function deleteJob(job: ScheduledJobRow) {
    if (!window.confirm(tr('confirmDeleteJob', { name: job.name }))) return;
    setBusy(job.id);
    setMsg('');
    const out = await adminRequest(`/admin/jobs/${job.id}`, { method: 'DELETE' });
    setBusy('');
    setMsg(out.ok ? tr('msgJobDeleted') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  return (
    <AdminGate allow={allowed}>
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
              void createJob(String(fd.get('name') ?? ''), String(fd.get('type') ?? 'source.run'), String(fd.get('key') ?? ''), Number(fd.get('interval') ?? 360)).then((ok) => { if (ok) form.reset(); });
            }} className="adm-form-row">
              <input name="name" aria-label={tr('jobNamePlaceholder')} placeholder={tr('jobNamePlaceholder')} style={input} required />
              <select name="type" aria-label={tr('colType')} defaultValue="source.run" style={{ ...input, flex: '0 1 200px' }}>
                <option value="source.run">{tr('jobTypeSource')}</option>
                {/* The API rejects backup jobs from non-superadmins; don't offer what will 403. */}
                {role === 'superadmin' && <option value="backup">{tr('jobTypeBackup')}</option>}
                <option value="playlist.generate">{tr('jobTypePlaylist')}</option>
              </select>
              <input name="key" aria-label={tr('sourceKeyPlaceholder')} placeholder={tr('sourceKeyPlaceholder')} dir="ltr" style={input} />
              <input name="interval" type="number" aria-label={tr('colInterval')} min={5} defaultValue={360} style={{ ...input, flex: '0 1 120px' }} />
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
              <th scope="col" style={th}>{tr('colLastRun')}</th>
              <th scope="col" style={th}>{tr('colStatus')}</th>
              <th scope="col" style={th}></th>
            </tr></thead>
            <tbody>{jobs.map((j) => (
              <tr key={j.id}>
                <td style={td}>{j.name}</td>
                <td style={td}>
                  {typeLabel(j)}
                  {j.payload?.key && <span className="adm-mono" dir="ltr" style={{ marginInlineStart: 6, color: 'var(--muted)' }}>{j.payload.key}</span>}
                </td>
                <td style={td}>{tr('minutesShortAdmin', { n: num(j.intervalMinutes) })}</td>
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
                  {writable && (
                    <>
                      <button style={btnGhost} disabled={busy === j.id} onClick={() => void runJob(j.id)}>{busy === j.id ? '…' : tr('runAction')}</button>{' '}
                      <button style={btnGhost} disabled={busy === j.id} onClick={() => void toggleJob(j.id, !j.enabled)}>{j.enabled ? tr('disableSource') : tr('enableSource')}</button>{' '}
                      <button style={btnGhost} disabled={busy === j.id} onClick={() => void deleteJob(j)}>{tr('deleteAction')}</button>
                    </>
                  )}
                </td>
              </tr>
            ))}</tbody>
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
                          {typeLabel(j)}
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
