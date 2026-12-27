'use client';

/**
 * /admin/audit — the audit ledger plus the retention policy that trims it.
 * Reads only `/admin/audit` and `/admin/audit/retention`.
 */
import { useEffect, useState } from 'react';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminDownload, adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, EmptyState, btnGhost, input, muted, srOnly, table, td, th } from '../admin-ui';
import type { AuditRow } from '../types';

export default function AuditPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('audit');
  const PAGE = 50;
  const AUDIT_EXPORT_LIMIT = 1000;
  const [action, setAction] = useState('');
  const [actorInput, setActorInput] = useState('');
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const [applied, setApplied] = useState({ actor: '', from: '', to: '' });
  const hasFilters = Boolean(action || actorInput || fromInput || toInput || applied.actor || applied.from || applied.to);
  const [retentionBusy, setRetentionBusy] = useState('');

  function auditQuery(limit: number, offset?: number): string {
    const params = new URLSearchParams({ limit: String(limit) });
    if (offset !== undefined) params.set('offset', String(offset));
    if (action) params.set('action', action);
    const actor = applied.actor.trim();
    if (actor) params.set('actor', actor);
    if (applied.from) params.set('from', applied.from);
    if (applied.to) params.set('to', applied.to);
    return params.toString();
  }

  const auditPath = `/admin/audit?${auditQuery(PAGE)}`;
  const audit = useResource<{ entries?: AuditRow[]; total?: number; redacted?: boolean }>(allowed ? auditPath : null);
  const actionsRes = useResource<{ actions?: Array<{ action: string; count: number }> }>(allowed ? '/admin/audit/actions' : null);
  const retention = useResource<{ days?: number }>(allowed ? '/admin/audit/retention' : null);
  const actionOptions = actionsRes.data?.actions ?? [];
  const [entries, setEntries] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  const [exhausted, setExhausted] = useState(false);
  const [auditDays, setAuditDays] = useState<number | null>(0);

  useEffect(() => {
    if (!audit.data) return;
    setEntries(audit.data.entries ?? []);
    setTotal(typeof audit.data.total === 'number' ? audit.data.total : null);
    setMoreError('');
    setExhausted(false);
  }, [audit.data]);

  async function loadMore() {
    setLoadingMore(true);
    setMoreError('');
    const res = await adminRequest<{ entries?: AuditRow[]; total?: number }>(`/admin/audit?${auditQuery(PAGE, entries.length)}`);
    setLoadingMore(false);
    if (!res.ok || !res.data) {
      setMoreError(res.error ?? tr('error'));
      return;
    }
    const incoming = res.data.entries ?? [];
    const seen = new Set(entries.map((entry) => entry.id));
    const additions = incoming.filter((entry) => !seen.has(entry.id));
    if (incoming.length < PAGE || additions.length === 0) setExhausted(true);
    if (additions.length) setEntries((prev) => [...prev, ...additions]);
    if (typeof res.data.total === 'number') setTotal(res.data.total);
  }

  // Without a server total there is no honest "more" signal; old servers stay
  // capped instead of re-appending page 1 forever.
  const shownLabel = `${tr('colItems')}: ${num(entries.length)}${total !== null ? ` / ${num(total)}` : ''}`;
  const hasMore = !exhausted && total !== null && entries.length < total;

  // The saved policy is the server's; the input only holds the edit in progress.
  useEffect(() => {
    if (retention.data) setAuditDays(retention.data.days ?? 0);
  }, [retention.data]);

  function reload() {
    audit.retry();
    retention.retry();
  }

  function applyFilters() {
    setApplied({ actor: actorInput.trim(), from: fromInput, to: toInput });
  }

  function clearFilters() {
    setAction('');
    setActorInput('');
    setFromInput('');
    setToInput('');
    setApplied({ actor: '', from: '', to: '' });
  }

  async function exportAudit() {
    const ok = await adminDownload(`/admin/audit/export?${auditQuery(AUDIT_EXPORT_LIMIT)}`, `kanzhe-audit-${new Date().toISOString().slice(0, 10)}.csv`);
    if (!ok) setMsg(tr('msgExportFailed'), 'error');
  }

  async function saveRetention() {
    // `Number('')` is 0, and the server reads 0 as "keep forever" — clearing the
    // field silently switched the audit purge policy off. A blank/invalid entry
    // is now a no-op with a message instead of a destructive default.
    // Zero is the server's explicit keep-forever policy; blanks are invalid.
    if (retentionBusy) return;
    if (auditDays === null || !Number.isInteger(auditDays) || auditDays < 0) {
      setMsg(tr('retentionWholeDaysZero'), 'error');
      return;
    }
    setRetentionBusy('save');
    setMsg('');
    const out = await adminRequest<{ days?: number }>('/admin/audit/retention', { method: 'POST', body: { days: auditDays } });
    setRetentionBusy('');
    setMsg(out.ok
      ? tr('msgRetentionSaved', {
        days: out.data?.days ? tr('retentionDays', { n: num(out.data.days) }) : tr('retentionAlways'),
      })
      : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    reload();
  }

  async function purgeAuditNow() {
    if (retentionBusy) return;
    const storedDays = retention.data?.days ?? 0;
    if (!(await confirm(tr(storedDays > 0 ? 'confirmPurgeAudit' : 'confirmPurgeAuditDisabled')))) return;
    setRetentionBusy('purge');
    setMsg('');
    const out = await adminRequest<{ purged?: number; days?: number }>('/admin/audit/purge', { method: 'POST' });
    setRetentionBusy('');
    setMsg(out.ok
      ? ((out.data?.days ?? 0) > 0
        ? tr('msgPurged', { n: num(out.data?.purged ?? 0) })
        : tr('auditPurgeKeptAll'))
      : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    reload();
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={audit.status} hasData={audit.data !== null} />
      <ResourceMessage status={audit.status} error={audit.error} retry={audit.retry} />
      <ResourceMessage status={retention.status} error={retention.error} retry={retention.retry} />
      {audit.data !== null && (
        <AdminSection
          title={tr('auditTitle', { n: num(total ?? entries.length) })}
          actions={(
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span style={muted}>{`${tr('resultLimit')}: ${num(AUDIT_EXPORT_LIMIT)}`}</span>
              <button style={btnGhost} onClick={() => void exportAudit()}>{tr('exportCsv')}</button>
            </span>
          )}
        >
          <p style={{ ...muted, marginTop: 0 }}>{tr('auditDesc')}</p>
          {audit.data.redacted && (
            <p role="status" style={{ margin: '0 0 10px', fontSize: 12.5, color: 'var(--warning)' }}>
              {tr('auditRedactedNotice')}
            </p>
          )}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
            <label htmlFor="audit-action-filter" style={{ fontSize: 13, color: 'var(--muted)' }}>{tr('auditFilterAction')}</label>
            <select
              id="audit-action-filter"
              name="action"
              value={action}
              onChange={(e) => setAction(e.target.value)}
              style={{ ...input, width: 'auto', minWidth: 200, maxWidth: '100%' }}
            >
              <option value="">{tr('auditAllActions')}</option>
              {actionOptions.map((a) => (
                <option key={a.action} value={a.action}>
                  {`${a.action} (${num(a.count)})`}
                </option>
              ))}
            </select>
            <label htmlFor="audit-actor-filter" style={{ fontSize: 13, color: 'var(--muted)' }}>{tr('auditFilterActor')}</label>
            <input
              id="audit-actor-filter"
              name="actor"
              type="text"
              dir="ltr"
              value={actorInput}
              onChange={(e) => setActorInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') applyFilters(); }}
              placeholder={tr('auditActorPlaceholder')}
              style={{ ...input, width: 'auto', minWidth: 180, maxWidth: '100%' }}
            />
            <label htmlFor="audit-from-filter" style={{ fontSize: 13, color: 'var(--muted)' }}>{tr('auditFilterFrom')}</label>
            <input
              id="audit-from-filter"
              name="from"
              type="date"
              dir="ltr"
              value={fromInput}
              onChange={(e) => setFromInput(e.target.value)}
              style={{ ...input, width: 'auto' }}
            />
            <label htmlFor="audit-to-filter" style={{ fontSize: 13, color: 'var(--muted)' }}>{tr('auditFilterTo')}</label>
            <input
              id="audit-to-filter"
              name="to"
              type="date"
              dir="ltr"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
              style={{ ...input, width: 'auto' }}
            />
            <button type="button" style={btnGhost} onClick={applyFilters}>{tr('auditApplyFilters')}</button>
            {hasFilters && (
              <button type="button" style={btnGhost} onClick={clearFilters}>{tr('auditClearFilters')}</button>
            )}
          </div>
          <p style={{ ...muted, marginTop: 0 }}>{shownLabel}</p>
          {moreError && <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 12 }}>{moreError}</p>}
          {entries.length === 0 ? <EmptyState title={tr('noAudit')} /> : (
                    <div className="adm-table-wrap">
<table style={table} aria-labelledby="audit-caption">
            <caption id="audit-caption" style={srOnly}>{tr('auditTitle', { n: num(total ?? entries.length) })}</caption>
            <thead><tr>
              <th scope="col" style={th}>{tr('colTime')}</th>
              <th scope="col" style={th}>{tr('colActor')}</th>
              <th scope="col" style={th}>{tr('colAction')}</th>
              <th scope="col" style={th}>{tr('colTarget')}</th>
              <th scope="col" style={th}>{tr('auditDetails')}</th>
            </tr></thead>
            <tbody>{entries.map((a) => {
              const payload = { before: a.before, after: a.after, meta: a.meta };
              const hasPayload = a.before !== undefined && a.before !== null
                || a.after !== undefined && a.after !== null
                || a.meta !== undefined && a.meta !== null;
              return (
                <tr key={a.id}>
                  <td style={td}>{dateTime(a.createdAt)}</td>
                  <td style={td}><span dir="ltr">{a.actorEmail ?? tr('dash')}</span></td>
                  <td style={td}><span dir="ltr">{a.action}</span></td>
                  <td style={td}><span dir="ltr">{a.targetType ? `${a.targetType}:${(a.targetId ?? '').slice(0, 8)}` : tr('dash')}</span></td>
                  <td style={{ ...td, maxWidth: 320 }}>
                    {hasPayload ? (
                      <details>
                        <summary style={{ cursor: 'pointer', color: 'var(--accent)' }}>{tr('auditDetails')}</summary>
                        <pre className="adm-mono" dir="ltr" style={{ margin: '6px 0 0', fontSize: 11, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                          {JSON.stringify(payload, null, 2)}
                        </pre>
                      </details>
                    ) : <span style={muted}>{tr('dash')}</span>}
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
          </div>
          )}
          {hasMore && (
            <div style={{ marginTop: 10 }}>
              <button type="button" style={btnGhost} disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? '…' : tr('next')}
              </button>
            </div>
          )}
          {canWrite('audit') && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
              <label htmlFor="audit-retention" style={{ fontSize: 13, color: 'var(--muted)' }}>{tr('retentionLabel')}</label>
              <input
                id="audit-retention"
                name="retentionDays"
                type="number"
                min={0}
                value={auditDays ?? ''}
                onChange={(e) => setAuditDays(e.target.value === '' ? null : Number(e.target.value))}
                style={{ ...input, width: 90 }}
              />
              <button type="button" style={btnGhost} disabled={retentionBusy !== ''} onClick={() => void saveRetention()}>
                {retentionBusy === 'save' ? '…' : tr('save')}
              </button>
              <button type="button" style={btnGhost} disabled={retentionBusy !== ''} onClick={() => void purgeAuditNow()}>
                {retentionBusy === 'purge' ? '…' : tr('purgeOld')}
              </button>
            </div>
          )}
        </AdminSection>
      )}
    </AdminGate>
  );
}
