'use client';

/**
 * /admin/approvals — the two-person approval queue (config:write).
 * Pagination is server-side: `total` is exact and no 200-row cap is hidden.
 */
import { useEffect, useState } from 'react';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import {
  AdminGate,
  AdminLoading,
  AdminSection,
  EmptyState,
  btn,
  btnGhost,
  muted,
  srOnly,
  table,
  td,
  th,
} from '../admin-ui';

interface ApprovalRow {
  id: string;
  kind: string;
  resourceId: string;
  payload: string;
  requestedBy: string;
  approvedBy: string | null;
  status: string;
  createdAt: string;
  decidedAt?: string | null;
}

interface ApprovalsPayload {
  approvals?: ApprovalRow[];
  status?: string;
  total?: number;
  limit?: number;
  offset?: number;
}

// CONSUMED approvals are historical rows: the gate refuses to replay them.
const FILTERS = ['PENDING', 'APPROVED', 'REJECTED', 'CONSUMED'] as const;
const STATUS_LABEL_KEYS = {
  PENDING: 'adminStatusPending',
  APPROVED: 'adminStatusApproved',
  REJECTED: 'adminStatusRejected',
  CONSUMED: 'adminStatusConsumed',
} as const;
const statusLabel = (tr: ReturnType<typeof useLocale>['t'], s: string) =>
  s in STATUS_LABEL_KEYS ? tr(STATUS_LABEL_KEYS[s as keyof typeof STATUS_LABEL_KEYS]) : s;
const PAGE_SIZE = 25;

function shortId(id: string | null | undefined) {
  if (!id) return '—';
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

export default function ApprovalsPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, setMsg, busy, setBusy } = useAdmin();
  const { confirm, dialog } = useConfirm();
  // The list route only requires config:read (approvals.ts) — gate the page on
  // read and the approve/reject actions on write. Gating the page on write hid
  // the whole queue from read-only editors the nav item had just shown.
  const allowed = canRead('config');
  const writable = canWrite('config');
  const [status, setStatus] = useState<string>('PENDING');
  const [page, setPage] = useState(0);
  const [focusId, setFocusId] = useState('');
  useEffect(() => {
    try {
      const id = new URLSearchParams(window.location.search).get('id')?.trim() ?? '';
      if (id) setFocusId(id);
    } catch { /* ignore malformed URL */ }
  }, []);
  const res = useResource<ApprovalsPayload>(allowed
    ? (focusId
      ? `/admin/approvals?id=${encodeURIComponent(focusId)}`
      : `/admin/approvals?status=${encodeURIComponent(status)}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`)
    : null);
  const approvals = res.data?.approvals ?? [];
  const total = res.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = approvals;
  // Deciding the last pending item lowers the page count; pull back to a real page.
  useEffect(() => {
    if (res.data !== null && !focusId && page > pageCount - 1) setPage(pageCount - 1);
  }, [res.data, focusId, page, pageCount]);
  function clearFocus() {
    setFocusId('');
    try { window.history.replaceState(null, '', window.location.pathname); } catch { /* ignore */ }
  }

  async function decide(id: string, action: 'approve' | 'reject') {
    if (busy) return;
    if (!(await confirm(tr(action === 'approve' ? 'approvalApproveConfirm' : 'approvalRejectConfirm', { id: shortId(id) })))) return;
    setBusy(id);
    setMsg('');
    const out = await adminRequest<{ approval?: ApprovalRow }>(`/admin/approvals/${id}/${action}`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok
      ? tr(action === 'approve' ? 'msgApprovalApproved' : 'msgApprovalRejected', { id: shortId(id) })
      : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      <AdminSection
        title={`${tr('adminNavApprovals')} · ${num(total)}`}
        actions={focusId ? undefined : (
          <select
            name="status"
            className="adm-select"
            aria-label={tr('colStatus')}
            value={status}
            onChange={(e) => { setStatus(e.target.value); setPage(0); }}
          >
            {FILTERS.map((s) => <option key={s} value={s}>{statusLabel(tr, s)}</option>)}
          </select>
        )}
      >
        <p style={{ ...muted, marginTop: 0, lineHeight: 1.7 }}>
          {tr('approvalGuide')}
        </p>
        {focusId && (
          <p style={{ ...muted, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>{tr('adminColApprovalId')}: <code dir="ltr">{focusId}</code></span>
            <button type="button" style={btnGhost} onClick={clearFocus}>{tr('adminApprovalsShowAll')}</button>
          </p>
        )}
        <p style={muted}>{`${tr('colItems')}: ${num(approvals.length)} / ${num(total)}`}</p>
        {res.data !== null && approvals.length === 0 && <EmptyState title={tr('noResults')} />}
        {visible.length > 0 && (
                    <div className="adm-table-wrap">
<table style={table}>
            <caption style={srOnly}>{tr('adminNavApprovals')}</caption>
            <thead>
              <tr>
                <th scope="col" style={th}>{tr('adminColApprovalId')}</th>
                <th scope="col" style={th}>{tr('colType')}</th>
                <th scope="col" style={th}>{tr('colSource')}</th>
                <th scope="col" style={th}>{tr('colMessage')}</th>
                <th scope="col" style={th}>{tr('colActor')}</th>
                <th scope="col" style={th}>{tr('colTime')}</th>
                <th scope="col" style={th}>{tr('colStatus')}</th>
                <th scope="col" style={th}>{tr('colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((a) => (
                <tr key={a.id}>
                  <td style={td}><code dir="ltr">{a.id}</code></td>
                  <td style={td}><span dir="ltr">{a.kind}</span></td>
                  <td style={td}><span dir="ltr">{shortId(a.resourceId)}</span></td>
                  <td style={{ ...td, fontFamily: 'monospace', fontSize: 11, maxWidth: 200, overflowWrap: 'anywhere' }}>
                    <details dir="ltr">
                      <summary>{tr('colMessage')} · {a.payload.length > 90 ? `${a.payload.slice(0, 90)}…` : a.payload}</summary>
                      <pre style={{ whiteSpace: 'pre-wrap', margin: '8px 0', maxWidth: 480 }}>{a.payload}</pre>
                    </details>
                  </td>
                  <td style={td}><span dir="ltr">{shortId(a.requestedBy)}</span></td>
                  <td style={td}>{dateTime(a.createdAt)}</td>
                  <td style={td}>
                    {statusLabel(tr, a.status)}
                    {a.approvedBy && <span dir="ltr" style={{ ...muted, display: 'block' }}>{shortId(a.approvedBy)}</span>}
                  </td>
                  <td style={td}>
                    {a.status === 'PENDING' && writable ? (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" style={btn} disabled={busy === a.id} onClick={() => void decide(a.id, 'approve')}>
                          {tr('approveAction')}
                        </button>
                        <button type="button" style={btnGhost} disabled={busy === a.id} onClick={() => void decide(a.id, 'reject')}>
                          {tr('rejectAction')}
                        </button>
                      </div>
                    ) : <span style={muted}>{tr('dash')}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
        {!focusId && pageCount > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
            <button type="button" style={btnGhost} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{tr('previous')}</button>
            <span style={muted}>{`${num(currentPage + 1)} / ${num(pageCount)}`}</span>
            <button type="button" style={btnGhost} disabled={currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}>{tr('next')}</button>
          </div>
        )}
      </AdminSection>
    </AdminGate>
  );
}
