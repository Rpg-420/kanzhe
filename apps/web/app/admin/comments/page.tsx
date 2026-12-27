'use client';

/**
 * /admin/comments - moderation queue for timed track comments.
 *
 * Reads `/admin/comments` with optional `q` (comment text, user name or track)
 * and deletes through DELETE `/admin/comments/:id`. The search runs server-side
 * so paging and the total always describe the same filtered set.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { formatDuration } from '@kanzhe/core';
import { useLocale } from '../../i18n';
import { IconSearch } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { useConfirm } from '../../components/confirm-dialog';
import { AdminGate, AdminLoading, AdminSection, EmptyState, btnGhost, muted, row, srOnly } from '../admin-ui';

interface AdminCommentRow {
  id: string;
  body: string;
  atSeconds: number;
  createdAt: string;
  user: { id: string; displayName: string };
  track: { id: string; title: string; artistName: string };
}

const PAGE_SIZE = 50;

export default function AdminCommentsPage() {
  const { t: tr, num, dateTime, locale } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('moderation');
  const writable = canWrite('moderation');
  const canSeeUsers = canRead('users');
  const [page, setPage] = useState(0);
  const [input, setInput] = useState('');
  const [applied, setApplied] = useState('');

  const queryPart = applied ? `&q=${encodeURIComponent(applied)}` : '';
  const res = useResource<{ comments?: AdminCommentRow[]; total?: number; query?: string }>(
    allowed ? `/admin/comments?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}${queryPart}` : null,
  );
  const comments = res.data?.comments ?? [];
  const total = res.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(Math.max(total, comments.length) / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);

  // Deleting the last rows on a page lowers the page count; pull the offset back
  // so the list never asks for a page that no longer exists.
  useEffect(() => {
    if (res.data !== null && page > pageCount - 1) setPage(pageCount - 1);
  }, [res.data, page, pageCount]);

  function submitSearch(e: React.FormEvent) {
    e.preventDefault();
    setApplied(input.replace(/\s+/g, ' ').trim());
    setPage(0);
  }

  function clearSearch() {
    setInput('');
    setApplied('');
    setPage(0);
  }

  async function deleteComment(id: string) {
    if (busy === id) return;
    if (!(await confirm(tr('confirmDeleteComment')))) return;
    setBusy(id);
    setMsg('');
    const out = await adminRequest(`/admin/comments/${id}`, { method: 'DELETE' });
    setBusy('');
    if (out.ok) {
      setMsg(tr('adminCommentDeleted'));
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection
          title={`${tr('adminNavComments')} (${num(res.data.total ?? comments.length)})`}
          actions={<span style={muted}>{tr('adminShownOfTotal', { shown: num(comments.length), total: num(total || comments.length) })}</span>}
        >
          <form className="adm-toolbar" role="search" onSubmit={submitSearch} style={{ marginBottom: 12 }}>
            <label htmlFor="adm-comment-search" style={srOnly}>{tr('adminCommentsSearchPh')}</label>
            <input
              id="adm-comment-search"
              type="search"
              className="adm-input"
              style={{ flex: '1 1 240px', maxWidth: 520 }}
              placeholder={tr('adminCommentsSearchPh')}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              autoComplete="off"
              maxLength={100}
            />
            <button type="submit" className="adm-btn" data-variant="primary" style={{ minHeight: 44 }}>
              <IconSearch size={15} />
              {tr('adminSearchAction')}
            </button>
            {applied && (
              <button type="button" className="adm-btn" data-variant="ghost" style={{ minHeight: 44 }} onClick={clearSearch}>
                {tr('adminSettingsClear')}
              </button>
            )}
          </form>
          {comments.length === 0 ? (
            <EmptyState title={applied ? tr('adminCommentsNoMatch') : tr('adminNoComments')} />
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
              {comments.map((c) => (
                <li key={c.id} style={row}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, marginBottom: 4 }}>{c.body}</div>
                    <div style={{ ...muted, fontSize: 12 }}>
                      <Link href={canSeeUsers ? `/admin/users/${encodeURIComponent(c.user.id)}` : `/u/${encodeURIComponent(c.user.id)}`} style={{ color: 'var(--accent)' }}>
                        {c.user.displayName}
                      </Link>
                      {' · '}
                      <Link href={`/track/${encodeURIComponent(c.track.id)}`} style={{ color: 'var(--fg)' }}>
                        {c.track.title} · {c.track.artistName}
                      </Link>
                      {' · '}
                      <span dir="ltr">{formatDuration(c.atSeconds, locale)}</span>
                      {' · '}
                      {dateTime(c.createdAt)}
                    </div>
                  </div>
                  {writable && (
                    <button
                      type="button"
                      style={btnGhost}
                      disabled={busy === c.id}
                      onClick={() => void deleteComment(c.id)}
                    >
                      {busy === c.id ? '…' : tr('deleteAction')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {pageCount > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
              <button type="button" style={btnGhost} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
                {tr('previous')}
              </button>
              <span style={muted}>{`${num(currentPage + 1)} / ${num(pageCount)}`}</span>
              <button type="button" style={btnGhost} disabled={currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}>
                {tr('next')}
              </button>
            </div>
          )}
        </AdminSection>
      )}
      {dialog}
    </AdminGate>
  );
}
