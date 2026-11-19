'use client';

/**
 * /admin/users — the account table: roles and forced logout.
 * Reads only `/admin/users`.
 */
import { useEffect, useState } from 'react';
import { useLocale } from '../../i18n';
import { api } from '../../api';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btnGhost, cellSelect, muted, srOnly, table, td, th } from '../admin-ui';
import type { UserRow } from '../types';

export default function UsersPage() {
  const { t: tr, num, locale } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const allowed = canRead('users');
  const PAGE = 50;
  const users = useResource<{ users?: UserRow[]; total?: number }>(allowed ? `/admin/users?limit=${PAGE}` : null);
  // Load-more appends pages; the first page still comes from useResource so the
  // status/error states stay identical to the other admin tables.
  const [rows, setRows] = useState<UserRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');

  useEffect(() => {
    if (!users.data) return;
    setRows(users.data.users ?? []);
    setTotal(typeof users.data.total === 'number' ? users.data.total : null);
    setMoreError('');
  }, [users.data]);

  async function loadMore() {
    setLoadingMore(true);
    setMoreError('');
    const res = await api.get<{ users?: UserRow[]; total?: number }>(`/admin/users?limit=${PAGE}&offset=${rows.length}`);
    setLoadingMore(false);
    if (!res.ok || !res.data) {
      setMoreError(res.error ?? tr('error'));
      return;
    }
    setRows((prev) => [...prev, ...(res.data?.users ?? [])]);
    if (typeof res.data.total === 'number') setTotal(res.data.total);
  }

  const shownLabel = locale === 'fa'
    ? `نمایش ${num(rows.length)} از ${num(total ?? rows.length)}`
    : `Showing ${num(rows.length)} of ${num(total ?? rows.length)}`;
  const moreLabel = locale === 'fa' ? 'بارگذاری بیشتر' : 'Load more';
  const hasMore = total !== null ? rows.length < total : rows.length >= PAGE;

  async function changeRole(user: UserRow, role: string, select: HTMLSelectElement) {
    if (role === user.role) return;
    // A role change can grant or remove every admin permission in one select.
    if (!window.confirm(tr('adminRoleChangeConfirm', { name: user.displayName, role }))) {
      // Nothing re-renders on cancel, so put the control back where it was.
      select.value = user.role;
      return;
    }
    setBusy(user.id);
    setMsg('');
    const res = await adminRequest<{ user?: { displayName?: string } }>(`/admin/users/${user.id}`, { method: 'PATCH', body: { role } });
    setBusy('');
    setMsg(res.ok
      ? tr('adminRoleUpdated', { name: res.data?.user?.displayName ?? user.displayName, role })
      : (res.error ?? tr('error')));
    users.retry();
  }

  async function forceLogout(user: UserRow) {
    if (!window.confirm(tr('adminForceLogoutConfirm', { name: user.displayName }))) return;
    setBusy(user.id);
    setMsg('');
    const res = await adminRequest<{ revoked?: number }>(`/admin/users/${user.id}/force-logout`, { method: 'POST' });
    setBusy('');
    setMsg(res.ok
      ? tr('adminSessionsRevoked', { n: num(res.data?.revoked ?? 0), name: user.displayName })
      : (res.error ?? tr('error')));
    users.retry();
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={users.status} hasData={users.data !== null} />
      <ResourceMessage status={users.status} error={users.error} retry={users.retry} />
      {users.data !== null && (
        <AdminSection title={tr('usersTitle', { n: num(total ?? rows.length) })}>
          <p style={{ ...muted, marginTop: -6 }}>{shownLabel}</p>
          {moreError && <p role="alert" style={{ color: '#e05565', fontSize: 12 }}>{moreError}</p>}
          <table style={table} aria-labelledby="users-caption">
            <caption id="users-caption" style={srOnly}>{tr('usersTitle', { n: num(total ?? rows.length) })}</caption>
            <thead><tr>
              <th scope="col" style={th}>{tr('colName')}</th>
              <th scope="col" style={th}>{tr('colEmail')}</th>
              <th scope="col" style={th}>{tr('colRole')}</th>
              <th scope="col" style={th}>{tr('colFollowers')}</th>
              <th scope="col" style={th}>{tr('colFollowing')}</th>
              {canWrite('users') && <th scope="col" style={th}>{tr('colActions')}</th>}
            </tr></thead>
            <tbody>{rows.map((u) => (
              <tr key={u.id}>
                <td style={td}>{u.displayName}</td>
                <td style={{ ...td, direction: 'ltr' }}>{u.email}</td>
                <td style={td}>
                  {canWrite('users') ? (
                    <select
                      value={u.role}
                      onChange={(e) => void changeRole(u, e.target.value, e.currentTarget)}
                      aria-label={`${tr('adminUserRoleAction')}: ${u.displayName}`}
                      disabled={busy === u.id}
                      style={cellSelect}
                    >
                      {['user', 'moderator', 'editor', 'superadmin'].map((r) => (
                        <option key={r} value={r}>{r}</option>
                      ))}
                    </select>
                  ) : <span style={{ direction: 'ltr' }}>{u.role}</span>}
                </td>
                <td style={td}>{num(u.followers)}</td>
                <td style={td}>{num(u.following)}</td>
                {canWrite('users') && (
                  <td style={td}>
                    <button
                      style={btnGhost}
                      disabled={busy === u.id}
                      onClick={() => void forceLogout(u)}
                    >{tr('adminForceLogout')}</button>
                  </td>
                )}
              </tr>
            ))}</tbody>
          </table>
          {hasMore && (
            <div style={{ marginTop: 10 }}>
              <button style={btnGhost} disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? '…' : moreLabel}
              </button>
            </div>
          )}
        </AdminSection>
      )}
    </AdminGate>
  );
}
