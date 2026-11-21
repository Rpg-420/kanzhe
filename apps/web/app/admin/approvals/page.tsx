'use client';

/**
 * /admin/approvals — the two-person approval queue (config:write).
 * The API returns a bounded list without a total, so pagination is deliberately
 * client-side over that list; the count below never claims to be a server total.
 */
import { useState } from 'react';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import {
  AdminGate,
  AdminLoading,
  AdminSection,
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
}

const FILTERS = ['PENDING', 'APPROVED', 'REJECTED'] as const;
const PAGE_SIZE = 25;
const SERVER_CAP = 200;

function shortId(id: string | null | undefined) {
  if (!id) return '—';
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

export default function ApprovalsPage() {
  const { t: tr, num, dateTime, locale } = useLocale();
  const { canRead, canWrite, setMsg, busy, setBusy } = useAdmin();
  const allowed = canRead('config');
  const writable = canWrite('config');
  const [status, setStatus] = useState<string>('PENDING');
  const [page, setPage] = useState(0);
  const res = useResource<ApprovalsPayload>(allowed ? `/admin/approvals?status=${encodeURIComponent(status)}` : null);
  const approvals = res.data?.approvals ?? [];
  const pageCount = Math.max(1, Math.ceil(approvals.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = approvals.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  async function decide(id: string, action: 'approve' | 'reject') {
    setBusy(id);
    setMsg('');
    const out = await adminRequest<{ approval?: ApprovalRow }>(`/admin/approvals/${id}/${action}`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok
      ? tr('msgFormOk', { label: `${action}:${shortId(id)}` })
      : (out.error ?? tr('error')));
    res.retry();
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      <AdminSection
        title={tr('adminNavApprovals')}
        actions={(
          <select
            aria-label={tr('colStatus')}
            value={status}
            onChange={(e) => { setStatus(e.target.value); setPage(0); }}
            style={{ ...muted, padding: '4px 8px' }}
          >
            {FILTERS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        )}
      >
        <p style={{ ...muted, marginTop: 0 }}>
          {locale === 'fa'
            ? 'عملیات حساس فقط پس از تأیید مدیر دوم اجرا می‌شود. شناسهٔ approvalId را نگه دارید: بعد از APPROVED باید همان عملیات را با همان شناسه دوباره ارسال کنید؛ تأیید به‌تنهایی عملیات را اجرا نمی‌کند.'
            : 'Sensitive operations run only after a second admin approves them. Keep the approvalId: once it is APPROVED, resubmit the original operation with that exact id; approval alone does not execute it.'}
        </p>
        <p style={muted}>{`${tr('colItems')}: ${num(approvals.length)} · ${tr('resultLimit')}: ${num(SERVER_CAP)}`}</p>
        {res.data !== null && approvals.length === 0 && <p style={muted}>{tr('noResults')}</p>}
        {visible.length > 0 && (
          <table style={table}>
            <caption style={srOnly}>{tr('adminNavApprovals')}</caption>
            <thead>
              <tr>
                <th scope="col" style={th}>approvalId</th>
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
                  <td style={{ ...td, direction: 'ltr' }}><code>{a.id}</code></td>
                  <td style={{ ...td, direction: 'ltr' }}>{a.kind}</td>
                  <td style={{ ...td, direction: 'ltr' }}>{shortId(a.resourceId)}</td>
                  <td style={{ ...td, direction: 'ltr', fontFamily: 'monospace', fontSize: 11, maxWidth: 200, overflowWrap: 'anywhere' }}>
                    {a.payload.length > 90 ? `${a.payload.slice(0, 90)}…` : a.payload}
                  </td>
                  <td style={{ ...td, direction: 'ltr' }}>{shortId(a.requestedBy)}</td>
                  <td style={td}>{dateTime(a.createdAt)}</td>
                  <td style={td}>
                    {a.status}
                    {a.approvedBy && <span style={{ ...muted, display: 'block', direction: 'ltr' }}>{shortId(a.approvedBy)}</span>}
                  </td>
                  <td style={td}>
                    {a.status === 'PENDING' && writable ? (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" style={btn} disabled={busy === a.id} onClick={() => void decide(a.id, 'approve')}>
                          {locale === 'fa' ? 'تأیید' : 'Approve'}
                        </button>
                        <button type="button" style={btnGhost} disabled={busy === a.id} onClick={() => void decide(a.id, 'reject')}>
                          {locale === 'fa' ? 'رد' : 'Reject'}
                        </button>
                      </div>
                    ) : <span style={muted}>{tr('dash')}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {pageCount > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
            <button style={btnGhost} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{tr('previous')}</button>
            <span style={muted}>{`${num(currentPage + 1)} / ${num(pageCount)}`}</span>
            <button style={btnGhost} disabled={currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}>{tr('next')}</button>
          </div>
        )}
      </AdminSection>
    </AdminGate>
  );
}
