'use client';

/**
 * /admin/approvals — the two-person approval queue (config:write).
 *
 * Reads only `/admin/approvals?status=…`. Approve/reject post to the matching
 * action route; the server applies the same two-person rule, so a requester can
 * see their own request here but never decide it.
 */
import { useState } from 'react';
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
  row,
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

const STATUS_FA: Record<string, string> = {
  PENDING: 'در انتظار',
  APPROVED: 'تأیید شده',
  REJECTED: 'رد شده',
};

function shortId(id: string | null | undefined) {
  if (!id) return '—';
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

export default function ApprovalsPage() {
  const { canRead, canWrite, setMsg, busy, setBusy } = useAdmin();
  const allowed = canRead('config');
  const writable = canWrite('config');
  const [status, setStatus] = useState<string>('PENDING');
  const res = useResource<ApprovalsPayload>(allowed ? `/admin/approvals?status=${encodeURIComponent(status)}` : null);
  const approvals = res.data?.approvals ?? [];

  async function decide(id: string, action: 'approve' | 'reject') {
    setBusy(id);
    setMsg('');
    const out = await adminRequest<{ approval?: ApprovalRow }>(`/admin/approvals/${id}/${action}`, { method: 'POST' });
    setBusy('');
    setMsg(
      out.ok
        ? (action === 'approve' ? 'درخواست تأیید شد.' : 'درخواست رد شد.')
        : (out.error ?? 'خطا در ثبت تصمیم.'),
    );
    res.retry();
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      <AdminSection
        title="تأییدهای دو نفره"
        actions={
          <select
            aria-label="وضعیت"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            style={{ ...muted, padding: '4px 8px' }}
          >
            {FILTERS.map((s) => <option key={s} value={s}>{STATUS_FA[s] ?? s}</option>)}
          </select>
        }
      >
        <p style={{ ...muted, marginTop: 0 }}>
          عملیات حساس تنها پس از تأیید یک مدیر دوم اجرا می‌شوند؛ درخواست توسط همان فردِ درخواست‌دهنده قابل بررسی نیست.
        </p>
        {res.data !== null && approvals.length === 0 && (
          <p style={muted}>درخواستی با این وضعیت وجود ندارد.</p>
        )}
        {approvals.length > 0 && (
          <table style={table}>
            <thead>
              <tr>
                <th scope="col" style={th}>نوع</th>
                <th scope="col" style={th}>منبع</th>
                <th scope="col" style={th}>داده</th>
                <th scope="col" style={th}>درخواستدهنده</th>
                <th scope="col" style={th}>زمان</th>
                <th scope="col" style={th}>تصمیم</th>
                <th scope="col" style={th}>عملیات</th>
              </tr>
            </thead>
            <tbody>
              {approvals.map((a) => (
                <tr key={a.id}>
                  <td style={{ ...td, direction: 'ltr' }}>{a.kind}</td>
                  <td style={{ ...td, direction: 'ltr' }}>{shortId(a.resourceId)}</td>
                  <td style={{ ...td, direction: 'ltr', fontFamily: 'monospace', fontSize: 11, maxWidth: 200, overflowWrap: 'anywhere' }}>
                    {a.payload.length > 90 ? `${a.payload.slice(0, 90)}…` : a.payload}
                  </td>
                  <td style={{ ...td, direction: 'ltr' }}>{shortId(a.requestedBy)}</td>
                  <td style={td}>{new Date(a.createdAt).toLocaleString('fa-IR')}</td>
                  <td style={td}>
                    {STATUS_FA[a.status] ?? a.status}
                    {a.approvedBy && <span style={{ ...muted, display: 'block', direction: 'ltr' }}>{shortId(a.approvedBy)}</span>}
                  </td>
                  <td style={td}>
                    {a.status === 'PENDING' && writable ? (
                      <div style={{ ...row, justifyContent: 'flex-start', gap: 6 }}>
                        <button
                          type="button"
                          style={btn}
                          disabled={busy === a.id}
                          onClick={() => void decide(a.id, 'approve')}
                        >
                          تأیید
                        </button>
                        <button
                          type="button"
                          style={btnGhost}
                          disabled={busy === a.id}
                          onClick={() => void decide(a.id, 'reject')}
                        >
                          رد
                        </button>
                      </div>
                    ) : (
                      <span style={muted}>—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </AdminSection>
    </AdminGate>
  );
}
