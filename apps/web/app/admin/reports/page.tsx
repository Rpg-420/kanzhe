'use client';

/**
 * /admin/reports — the moderation queue fed by `POST /api/v1/reports`.
 * Reads `/admin/reports`, writes PATCH `/admin/reports/:id`.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, Badge, EmptyState, btn, btnGhost, cellSelect, input, muted } from '../admin-ui';

interface ReportRow {
  id: string;
  targetType: 'track' | 'comment' | 'playlist' | 'user';
  targetId: string;
  targetLabel: string;
  reason: 'spam' | 'abuse' | 'copyright' | 'other';
  details: string | null;
  status: 'OPEN' | 'RESOLVED' | 'DISMISSED';
  resolutionNote: string | null;
  resolvedAt: string | null;
  createdAt: string;
  reporter: { id: string; displayName: string; email: string };
  resolvedBy: { id: string; displayName: string } | null;
}

const TYPE_KEYS = {
  track: 'adminReportsTypeTrack',
  comment: 'adminReportsTypeComment',
  playlist: 'adminReportsTypePlaylist',
  user: 'adminReportsTypeUser',
} as const;

const REASON_KEYS = {
  spam: 'adminReportsReasonSpam',
  abuse: 'adminReportsReasonAbuse',
  copyright: 'adminReportsReasonCopyright',
  other: 'adminReportsReasonOther',
} as const;

const STATUS_KEYS = {
  OPEN: 'adminReportsStatusOpen',
  RESOLVED: 'adminReportsStatusResolved',
  DISMISSED: 'adminReportsStatusDismissed',
} as const;

const STATUS_TONE: Record<ReportRow['status'], 'warn' | 'ok' | undefined> = {
  OPEN: 'warn',
  RESOLVED: 'ok',
  DISMISSED: undefined,
};

export default function ReportsPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, setMsg } = useAdmin();
  const allowed = canRead('moderation');
  const canSeeUsers = canRead('users');
  const writable = canWrite('moderation');
  const PAGE = 50;
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(0);
  const res = useResource<{ reports?: ReportRow[]; total?: number; openCount?: number }>(
    allowed ? `/admin/reports?limit=${PAGE}&offset=${page * PAGE}${status ? `&status=${status}` : ''}` : null,
  );
  const reports = res.data?.reports ?? [];
  const total = res.data?.total ?? reports.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE));
  const openCount = res.data?.openCount ?? 0;
  const [noteFor, setNoteFor] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');

  // Resolving the last item on a page (or filtering) can shrink the result set
  // under the current offset, which used to strand the operator on a blank page.
  useEffect(() => {
    if (res.data !== null && page > totalPages - 1) setPage(totalPages - 1);
  }, [res.data, page, totalPages]);

  const targetHref = (r: ReportRow): string | null => {
    if (r.targetType === 'track') return `/track/${encodeURIComponent(r.targetId)}`;
    if (r.targetType === 'playlist') return `/playlist/${encodeURIComponent(r.targetId)}`;
    if (r.targetType === 'user' && canSeeUsers) return `/admin/users/${encodeURIComponent(r.targetId)}`;
    return null;
  };

  async function setReportStatus(report: ReportRow, next: ReportRow['status']) {
    if (busy) return;
    setBusy(report.id);
    setMsg('');
    const out = await adminRequest(`/admin/reports/${report.id}`, {
      method: 'PATCH',
      body: { status: next, note: noteFor[report.id] ?? '' },
    });
    setBusy('');
    setMsg(out.ok ? tr('adminReportsUpdated') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      setNoteFor((prev) => ({ ...prev, [report.id]: '' }));
      res.retry();
    }
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection
          title={tr('adminReportsTitle', { n: num(total) })}
          actions={<Badge tone={openCount > 0 ? 'warn' : 'ok'}>{tr('adminReportsOpenCount', { n: num(openCount) })}</Badge>}
        >
          <div className="adm-toolbar">
            <select
              name="status"
              value={status}
              onChange={(e) => { setStatus(e.target.value); setPage(0); }}
              aria-label={tr('adminReportsStatus')}
              style={{ ...cellSelect, padding: '8px 10px' }}
            >
              <option value="">{tr('adminReportsFilterAll')}</option>
              <option value="OPEN">{tr('adminReportsFilterOpen')}</option>
              <option value="RESOLVED">{tr('adminReportsFilterResolved')}</option>
              <option value="DISMISSED">{tr('adminReportsFilterDismissed')}</option>
            </select>
          </div>
          {reports.length === 0 ? (
            <EmptyState title={tr('adminReportsEmpty')} />
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
              {reports.map((r) => (
                <li
                  key={r.id}
                  style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 14px', display: 'grid', gap: 6 }}
                >
                  <div className="adm-inline" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <Badge tone={STATUS_TONE[r.status]}>{tr(STATUS_KEYS[r.status])}</Badge>
                    <Badge>{tr(TYPE_KEYS[r.targetType])}</Badge>
                    <Badge tone="warn">{tr(REASON_KEYS[r.reason])}</Badge>
                    <span style={{ ...muted }}>{dateTime(r.createdAt)}</span>
                  </div>
                  <div className="adm-inline" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13.5 }}>{r.targetLabel}</strong>
                    {targetHref(r) && (
                      <Link href={targetHref(r)!} style={{ fontSize: 12, color: 'var(--accent)' }}>
                        {tr('adminViewTarget')}
                      </Link>
                    )}
                  </div>
                  {r.details && <span style={{ fontSize: 12.5, whiteSpace: 'pre-wrap' }}>{r.details}</span>}
                  <span style={muted}>
                    {tr('adminReportsReporter')}:{' '}
                    {canSeeUsers ? (
                      <Link href={`/admin/users/${encodeURIComponent(r.reporter.id)}`} style={{ color: 'var(--accent)' }}>
                        {r.reporter.displayName}
                      </Link>
                    ) : r.reporter.displayName}{' '}
                    <span dir="ltr">({r.reporter.email})</span>
                  </span>
                  {r.resolutionNote && (
                    <span style={muted}>
                      {tr('adminReportsNote')}: {r.resolutionNote}
                      {r.resolvedBy ? ` (${r.resolvedBy.displayName})` : ''}
                    </span>
                  )}
                  {writable && r.status === 'OPEN' && (
                    <div style={{ display: 'grid', gap: 8, marginTop: 4 }}>
                      <input
                        name={`note-${r.id}`}
                        value={noteFor[r.id] ?? ''}
                        onChange={(e) => setNoteFor((prev) => ({ ...prev, [r.id]: e.target.value }))}
                        placeholder={tr('adminReportsNotePh')}
                        aria-label={tr('adminReportsNote')}
                        maxLength={500}
                        style={input}
                      />
                      <div className="adm-inline" style={{ gap: 6 }}>
                        <button type="button" style={btn} disabled={busy === r.id} onClick={() => void setReportStatus(r, 'RESOLVED')}>
                          {tr('adminReportsResolve')}
                        </button>
                        <button type="button" style={btnGhost} disabled={busy === r.id} onClick={() => void setReportStatus(r, 'DISMISSED')}>
                          {tr('adminReportsDismiss')}
                        </button>
                      </div>
                    </div>
                  )}
                  {writable && r.status !== 'OPEN' && (
                    <div>
                      <button type="button" style={btnGhost} disabled={busy === r.id} onClick={() => void setReportStatus(r, 'OPEN')}>
                        {tr('adminReportsReopen')}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {total > PAGE && (
            <div className="adm-toolbar" style={{ marginTop: 12, marginBottom: 0, justifyContent: 'space-between' }}>
              <button type="button" style={btnGhost} disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                {tr('adminPrevPage')}
              </button>
              <span style={muted}>{tr('adminPageOf', { page: num(page + 1), total: num(totalPages) })}</span>
              <button type="button" style={btnGhost} disabled={page + 1 >= totalPages} onClick={() => setPage((p) => p + 1)}>
                {tr('adminNextPage')}
              </button>
            </div>
          )}
        </AdminSection>
      )}
    </AdminGate>
  );
}