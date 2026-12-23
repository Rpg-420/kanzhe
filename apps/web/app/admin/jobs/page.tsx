'use client';

/**
 * /admin/jobs — the scheduler: create, run, enable/disable and delete jobs.
 * Reads only `/admin/jobs`.
 */
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btn, btnGhost, h3, input, muted, row, srOnly, table, td, th } from '../admin-ui';
import type { ScheduledJobRow } from '../types';

export default function JobsPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { role, canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const allowed = canRead('jobs');
  const res = useResource<{ jobs?: ScheduledJobRow[] }>(allowed ? '/admin/jobs' : null);
  const jobs = res.data?.jobs ?? [];
  const writable = canWrite('jobs');
  const failed = jobs.filter((j) => j.lastStatus === 'FAILED');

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
            }} style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
              <input name="name" aria-label={tr('jobNamePlaceholder')} placeholder={tr('jobNamePlaceholder')} style={input} required />
              <select name="type" aria-label={tr('colType')} defaultValue="source.run" style={{ ...input, maxWidth: 220 }}>
                <option value="source.run">{tr('jobTypeSource')}</option>
                {/* The API rejects backup jobs from non-superadmins; don't offer what will 403. */}
                {role === 'superadmin' && <option value="backup">{tr('jobTypeBackup')}</option>}
                <option value="playlist.generate">{tr('jobTypePlaylist')}</option>
              </select>
              <input name="key" aria-label={tr('sourceKeyPlaceholder')} placeholder={tr('sourceKeyPlaceholder')} dir="ltr" style={input} />
              <input name="interval" type="number" aria-label={tr('colInterval')} min={5} defaultValue={360} style={{ ...input, maxWidth: 150 }} />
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
                <td style={{ ...td, direction: 'ltr' }}>{j.type}{j.payload?.key ? ` (${j.payload.key})` : ''}</td>
                <td style={td}>{tr('minutesShortAdmin', { n: num(j.intervalMinutes) })}</td>
                <td style={td}>{j.lastRunAt ? dateTime(j.lastRunAt) : tr('dash')}</td>
                <td style={{ ...td, color: j.lastStatus === 'OK' ? 'var(--accent)' : j.lastStatus === 'FAILED' ? 'var(--danger-fg)' : 'var(--muted)' }}>
                  {j.enabled ? '' : `${tr('disabled')} — `}{j.lastStatus ?? tr('dash')}
                  {j.lastOperationId && (
                    <div title={`operation ${j.lastOperationId}`} style={{ ...muted, fontSize: 11, direction: 'ltr' }}>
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
          {jobs.length === 0 && <span style={{ color: 'var(--muted)' }}>{tr('noJobs')}</span>}
          {failed.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <h3 style={h3}>{tr('adminAttentionJobs', { n: num(failed.length) })}</h3>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
                {failed.map((j) => (
                  <li key={j.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 10 }}>
                    <div style={row}>
                      <div>
                        <b>{j.name}</b>{' '}
                        <span style={muted}>{j.type}{j.payload?.key ? ` (${j.payload.key})` : ''}</span>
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
    </AdminGate>
  );
}
