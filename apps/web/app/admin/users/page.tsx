'use client';

/**
 * /admin/users — the account list: identity, roles and forced logout.
 * Reads only `/admin/users`.
 *
 * The table is the whole product here, so it is built as one: a search field
 * that filters what is already loaded, an identity cell (initials, name,
 * email), a role control that speaks Persian while the value stays the API's
 * own string, and the one destructive action kept small and last.
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale } from '../../i18n';
import { api } from '../../api';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { useConfirm } from '../../components/confirm-dialog';
import { AdminGate, AdminLoading, AdminSection, btnGhost, cellSelect, input, muted, srOnly, table, td, th } from '../admin-ui';
import type { UserRow } from '../types';

const ROLE_LABEL_KEYS = {
  user: 'adminRoleUser',
  moderator: 'adminRoleModerator',
  editor: 'adminRoleEditor',
  superadmin: 'adminRoleSuperadmin',
} as const;
const roleLabel = (tr: ReturnType<typeof useLocale>['t'], role: string) =>
  role in ROLE_LABEL_KEYS ? tr(ROLE_LABEL_KEYS[role as keyof typeof ROLE_LABEL_KEYS]) : role;

/** Two initials from a display name, for the identity avatar. */
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0] ?? '').join('');

export default function UsersPage() {
  const { t: tr, num } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('users');
  const PAGE = 50;
  const users = useResource<{ users?: UserRow[]; total?: number }>(allowed ? `/admin/users?limit=${PAGE}` : null);
  // Load-more appends pages; the first page still comes from useResource so the
  // status/error states stay identical to the other admin tables.
  const [rows, setRows] = useState<UserRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  const [q, setQ] = useState('');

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

  // Client-side filter over what is loaded; the server has no search here.
  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((u) =>
      u.displayName.toLowerCase().includes(needle)
      || u.email.toLowerCase().includes(needle)
      || (u.username ?? '').toLowerCase().includes(needle)
      || (u.phone ?? '').includes(needle)
      || u.role.toLowerCase().includes(needle)
      || roleLabel(tr, u.role).includes(needle));
  }, [rows, q, tr]);

  const shownLabel = tr('adminShownOfTotal', { shown: num(rows.length), total: num(total ?? rows.length) });
  const moreLabel = tr('loadMore');
  const hasMore = total !== null ? rows.length < total : rows.length >= PAGE;

  async function changeRole(user: UserRow, role: string, select: HTMLSelectElement) {
    if (role === user.role) return;
    // A role change can grant or remove every admin permission in one select.
    if (!(await confirm(tr('adminRoleChangeConfirm', { name: user.displayName, role: roleLabel(tr, role) })))) {
      // Nothing re-renders on cancel, so put the control back where it was.
      select.value = user.role;
      return;
    }
    setBusy(user.id);
    setMsg('');
    const res = await adminRequest<{ user?: { displayName?: string } }>(`/admin/users/${user.id}`, { method: 'PATCH', body: { role } });
    setBusy('');
    setMsg(res.ok
      ? tr('adminRoleUpdated', { name: res.data?.user?.displayName ?? user.displayName, role: roleLabel(tr, role) })
      : (res.error ?? tr('error')));
    users.retry();
  }

  async function forceLogout(user: UserRow) {
    if (!(await confirm(tr('adminForceLogoutConfirm', { name: user.displayName })))) return;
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
        <AdminSection
          title={tr('usersTitle', { n: num(total ?? rows.length) })}
          actions={<span className="adm-hint">{shownLabel}</span>}
        >
          <div className="adm-toolbar">
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={tr('adminUsersSearchPlaceholder')}
              aria-label={tr('adminUsersSearchA11y')}
              style={{ ...input, maxWidth: 320 }}
            />
            {q && (
              <button type="button" className="adm-btn" data-size="sm" data-variant="ghost" onClick={() => setQ('')}>
                {tr('adminClear')}
              </button>
            )}
          </div>
          {moreError && <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 12 }}>{moreError}</p>}
          <div className="adm-table-wrap">
            <table style={table} aria-labelledby="users-caption">
              <caption id="users-caption" style={srOnly}>{tr('usersTitle', { n: num(total ?? rows.length) })}</caption>
              <thead><tr>
                <th scope="col" style={th}>{tr('colName')}</th>
                <th scope="col" style={th}>{tr('colRole')}</th>
                <th scope="col" style={th}>{tr('colFollowers')}</th>
                <th scope="col" style={th}>{tr('colFollowing')}</th>
                {canWrite('users') && <th scope="col" style={th}>{tr('colActions')}</th>}
              </tr></thead>
              <tbody>
                {visible.length === 0 && (
                  <tr><td colSpan={canWrite('users') ? 5 : 4} style={{ ...td, ...muted, textAlign: 'center' }}>
                    {tr('adminUsersNotFound')}
                  </td></tr>
                )}
                {visible.map((u) => (
                  <tr key={u.id}>
                    <td style={td}>
                      <span className="adm-identity">
                        <span className="adm-avatar" aria-hidden="true">{initials(u.displayName)}</span>
                        <span className="adm-identity-text">
                          <span className="adm-identity-name">{u.displayName}</span>
                          <span className="adm-identity-sub" dir="ltr">{u.username ? `@${u.username} · ` : ''}{u.email}</span>
                          {(u.phoneVerified || u.googleLinked || u.totpEnabled) && (
                            <span style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                              {u.phoneVerified && <span className="adm-badge">{tr('adminBadgePhone')}{u.phone ? ` · ${u.phone}` : ''}</span>}
                              {u.googleLinked && <span className="adm-badge">{tr('adminBadgeGoogle')}</span>}
                              {u.totpEnabled && <span className="adm-badge">{tr('adminBadge2FA')}</span>}
                            </span>
                          )}
                        </span>
                      </span>
                    </td>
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
                            <option key={r} value={r}>{roleLabel(tr, r)}</option>
                          ))}
                        </select>
                      ) : (
                        <span className="adm-badge">{roleLabel(tr, u.role)}</span>
                      )}
                    </td>
                    <td style={td} className="adm-num">{num(u.followers)}</td>
                    <td style={td} className="adm-num">{num(u.following)}</td>
                    {canWrite('users') && (
                      <td style={td}>
                        <span className="adm-inline" style={{ gap: 6 }}>
                          <Link
                            href={`/admin/users/${u.id}`}
                            className="adm-btn"
                            data-size="sm"
                            data-variant="ghost"
                            style={{ textDecoration: 'none' }}
                          >{tr('adminUserEdit')}</Link>
                          <button
                            className="adm-btn"
                            data-size="sm"
                            data-variant="danger"
                            disabled={busy === u.id}
                            onClick={() => void forceLogout(u)}
                          >{tr('adminForceLogout')}</button>
                        </span>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hasMore && (
            <div style={{ marginTop: 10 }}>
              <button style={btnGhost} disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? '…' : moreLabel}
              </button>
            </div>
          )}
        </AdminSection>
      )}
      {dialog}
    </AdminGate>
  );
}
