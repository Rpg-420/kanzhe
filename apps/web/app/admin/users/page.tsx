'use client';

/**
 * /admin/users — the account list: identity, roles, restrictions, sessions.
 * Reads only `/admin/users` (search and filters run server-side, so an account
 * past the first page is still findable).
 */
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useLocale } from '../../i18n';
import { api } from '../../api';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminDownload, adminRequest } from '../admin-fetch';
import { useConfirm } from '../../components/confirm-dialog';
import { AdminGate, AdminLoading, AdminSection, Badge, btnGhost, cellSelect, input, muted, srOnly, table, td, th } from '../admin-ui';
import type { UserRow } from '../types';

const ROLE_LABEL_KEYS: Record<string, 'adminRoleUser' | 'adminRoleModerator' | 'adminRoleEditor' | 'adminRoleSuperadmin' | 'adminRoleViewer'> = {
  user: 'adminRoleUser',
  moderator: 'adminRoleModerator',
  editor: 'adminRoleEditor',
  superadmin: 'adminRoleSuperadmin',
  viewer: 'adminRoleViewer',
};
const ROLE_OPTIONS = ['user', 'viewer', 'moderator', 'editor', 'superadmin'];
const roleLabel = (tr: ReturnType<typeof useLocale>['t'], role: string) =>
  role in ROLE_LABEL_KEYS ? tr(ROLE_LABEL_KEYS[role]) : role;

/** Two initials from a display name, for the identity avatar. */
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0] ?? '').join('');

export default function UsersPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('users');
  const PAGE = 50;
  const [q, setQ] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [rows, setRows] = useState<UserRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');

  // Typing does not fire a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setAppliedQ(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);

  const queryString = (() => {
    const p = new URLSearchParams();
    p.set('limit', String(PAGE));
    if (appliedQ) p.set('q', appliedQ);
    if (roleFilter) p.set('role', roleFilter);
    if (statusFilter) p.set('status', statusFilter);
    return p.toString();
  })();
  const users = useResource<{ users?: UserRow[]; total?: number }>(allowed ? `/admin/users?${queryString}` : null);
  // A "load more" response that arrives after the filters changed belongs to
  // the old list and must not be appended to the new one.
  const queryRef = useRef(queryString);
  queryRef.current = queryString;

  useEffect(() => {
    if (!users.data) return;
    setRows(users.data.users ?? []);
    setTotal(typeof users.data.total === 'number' ? users.data.total : null);
    setMoreError('');
  }, [users.data]);

  function exportCsv() {
    const p = new URLSearchParams();
    if (appliedQ) p.set('q', appliedQ);
    if (roleFilter) p.set('role', roleFilter);
    if (statusFilter) p.set('status', statusFilter);
    const qs = p.toString();
    void adminDownload(`/admin/users/export${qs ? '?' + qs : ''}`, `kanzhe-users-${new Date().toISOString().slice(0, 10)}.csv`)
      .then((ok) => { if (!ok) setMsg(tr('msgExportFailed'), 'error'); });
  }

  async function loadMore() {
    setLoadingMore(true);
    setMoreError('');
    const requested = queryString;
    const res = await api.get<{ users?: UserRow[]; total?: number }>(`/admin/users?${requested}&offset=${rows.length}`);
    setLoadingMore(false);
    if (queryRef.current !== requested) return;
    if (!res.ok || !res.data) {
      setMoreError(res.error ?? tr('error'));
      return;
    }
    setRows((prev) => [...prev, ...(res.data?.users ?? [])]);
    if (typeof res.data.total === 'number') setTotal(res.data.total);
  }

  const hasFilter = Boolean(appliedQ || roleFilter || statusFilter);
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
      : (res.error ?? tr('error')), res.ok ? 'ok' : 'error');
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
      : (res.error ?? tr('error')), res.ok ? 'ok' : 'error');
    users.retry();
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={users.status} hasData={users.data !== null} />
      <ResourceMessage status={users.status} error={users.error} retry={users.retry} />
      {users.data !== null && (
        <AdminSection
          title={tr('usersTitle', { n: num(total ?? rows.length) })}
          actions={(
            <span style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="adm-hint">{shownLabel}</span>
              <button type="button" style={btnGhost} onClick={exportCsv}>{tr('exportCsv')}</button>
            </span>
          )}
        >
          <div className="adm-toolbar">
            <input
              type="search"
              name="userSearch"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={tr('adminUsersSearchPlaceholder')}
              aria-label={tr('adminUsersSearchA11y')}
              style={{ ...input, maxWidth: 320 }}
            />
            <select
              name="roleFilter"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              aria-label={tr('adminUsersFilterRole')}
              style={{ ...cellSelect, padding: '8px 10px' }}
            >
              <option value="">{tr('adminUsersRoleAll')}</option>
              {ROLE_OPTIONS.map((r) => (
                <option key={r} value={r}>{roleLabel(tr, r)}</option>
              ))}
            </select>
            <select
              name="statusFilter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label={tr('adminUsersFilterStatus')}
              style={{ ...cellSelect, padding: '8px 10px' }}
            >
              <option value="">{tr('adminUsersStatusAll')}</option>
              <option value="banned">{tr('adminUsersStatusBanned')}</option>
              <option value="muted">{tr('adminUsersStatusMuted')}</option>
            </select>
            {hasFilter && (
              <button
                type="button"
                className="adm-btn"
                data-size="sm"
                data-variant="ghost"
                onClick={() => { setQ(''); setAppliedQ(''); setRoleFilter(''); setStatusFilter(''); }}
              >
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
                <th scope="col" style={th}>{tr('adminUsersFilterStatus')}</th>
                <th scope="col" style={th}>{tr('colFollowers')}</th>
                <th scope="col" style={th}>{tr('colFollowing')}</th>
                <th scope="col" style={th}>{tr('colActions')}</th>
              </tr></thead>
              <tbody>
                {rows.length === 0 && (
                  <tr><td colSpan={6} style={{ ...td, ...muted, textAlign: 'center' }}>
                    {tr('adminUsersNotFound')}
                  </td></tr>
                )}
                {rows.map((u) => (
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
                          name="rowRole"
                          value={u.role}
                          onChange={(e) => void changeRole(u, e.target.value, e.currentTarget)}
                          aria-label={`${tr('adminUserRoleAction')}: ${u.displayName}`}
                          disabled={busy === u.id}
                          style={cellSelect}
                        >
                          {ROLE_OPTIONS.map((r) => (
                            <option key={r} value={r}>{roleLabel(tr, r)}</option>
                          ))}
                        </select>
                      ) : (
                        <span className="adm-badge">{roleLabel(tr, u.role)}</span>
                      )}
                    </td>
                    <td style={td}>
                      <span style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {u.banned && (
                          <Badge tone="bad" title={u.banReason ?? undefined}>
                            {u.banExpiresAt ? tr('adminUserBannedUntil', { until: dateTime(u.banExpiresAt) }) : tr('adminUserBannedForever')}
                          </Badge>
                        )}
                        {u.muted && (
                          <Badge tone="warn">
                            {tr('adminUserMutedUntil', { until: dateTime(u.mutedUntil ?? '') })}
                          </Badge>
                        )}
                        {!u.banned && !u.muted && <span style={muted}>—</span>}
                      </span>
                    </td>
                    <td style={td} className="adm-num">{num(u.followers)}</td>
                    <td style={td} className="adm-num">{num(u.following)}</td>
                    <td style={td}>
                      <span className="adm-inline" style={{ gap: 6 }}>
                        <Link
                          href={`/admin/users/${u.id}`}
                          className="adm-btn"
                          data-size="sm"
                          data-variant="ghost"
                          style={{ textDecoration: 'none' }}
                        >{tr('adminUserEdit')}</Link>
                        {canWrite('users') && (
                          <button
                            className="adm-btn"
                            data-size="sm"
                            data-variant="danger"
                            disabled={busy === u.id}
                            onClick={() => void forceLogout(u)}
                          >{tr('adminForceLogout')}</button>
                        )}
                      </span>
                    </td>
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
