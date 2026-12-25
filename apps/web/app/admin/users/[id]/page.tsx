'use client';

/**
 * /admin/users/[id] — one account: identity fields, verification flags, role,
 * account counts and the two destructive actions (force logout, delete).
 *
 * Reads `/admin/users/:id`; writes PATCH `/admin/users/:id` (identity + role),
 * POST `/admin/users/:id/force-logout` and DELETE `/admin/users/:id` (gated by
 * the two-person approval when the server has the flag on).
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useLocale } from '../../../i18n';
import { useResource } from '../../../use-resource';
import { ResourceMessage } from '../../../resource-state';
import { useAdmin } from '../../admin-context';
import { adminRequest } from '../../admin-fetch';
import { useConfirm } from '../../../components/confirm-dialog';
import {
  AdminGate, AdminLoading, AdminSection, PageHeader, btn, btnGhost, input, muted, statCard, statGrid, statValue,
} from '../../admin-ui';

interface UserDetail {
  id: string;
  email: string;
  displayName: string;
  username: string | null;
  phone: string | null;
  phoneVerified: boolean;
  emailVerified: boolean;
  role: string;
  showActivity: boolean;
  totpEnabled: boolean;
  createdAt: string;
  googleLinked: boolean;
  githubLinked: boolean;
  telegramLinked: boolean;
  counts: {
    followers: number; following: number; playlists: number; sessions: number;
    apiKeys: number; telegramLinks: number; comments: number; scrobbles: number;
  };
}

const ROLE_LABEL_KEYS = {
  user: 'adminRoleUser',
  moderator: 'adminRoleModerator',
  editor: 'adminRoleEditor',
  superadmin: 'adminRoleSuperadmin',
} as const;

export default function UserDetailPage() {
  const { t: tr, num } = useLocale();
  const params = useParams<{ id: string }>();
  const id = params?.id ?? '';
  const router = useRouter();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('users');
  const writable = canWrite('users');
  const res = useResource<{ user: UserDetail }>(allowed && id ? `/admin/users/${id}` : null);

  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [emailVerified, setEmailVerified] = useState(false);
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [role, setRole] = useState('user');
  const [formInit, setFormInit] = useState(false);
  const [approvalId, setApprovalId] = useState('');

  const user = res.data?.user ?? null;

  useEffect(() => {
    if (!user || formInit) return;
    setDisplayName(user.displayName);
    setUsername(user.username ?? '');
    setEmail(user.email);
    setPhone(user.phone ?? '');
    setEmailVerified(user.emailVerified);
    setPhoneVerified(user.phoneVerified);
    setShowActivity(user.showActivity);
    setRole(user.role);
    setFormInit(true);
  }, [user, formInit]);

  const roleLabel = (r: string) =>
    r in ROLE_LABEL_KEYS ? tr(ROLE_LABEL_KEYS[r as keyof typeof ROLE_LABEL_KEYS]) : r;

  async function save() {
    if (!user || busy) return;
    if (role !== user.role) {
      if (!(await confirm(tr('adminRoleChangeConfirm', { name: user.displayName, role: roleLabel(role) })))) return;
    }
    setBusy('save');
    setMsg('');
    const body: Record<string, unknown> = {
      displayName,
      username: username.trim() ? username.trim() : null,
      email,
      phone: phone.trim() ? phone.trim() : null,
      emailVerified,
      phoneVerified,
      showActivity,
    };
    if (role !== user.role) body.role = role;
    const out = await adminRequest<{ user?: unknown; revokedKeys?: number }>(`/admin/users/${id}`, { method: 'PATCH', body });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'), 'error');
      return;
    }
    setMsg(tr('adminUserSaved'), 'ok');
    res.retry();
  }

  async function forceLogout() {
    if (!user) return;
    if (!(await confirm(tr('adminForceLogoutConfirm', { name: user.displayName })))) return;
    setBusy('logout');
    setMsg('');
    const out = await adminRequest<{ revoked?: number }>(`/admin/users/${id}/force-logout`, { method: 'POST' });
    setBusy('');
    setMsg(
      out.ok
        ? tr('adminSessionsRevoked', { n: num(out.data?.revoked ?? 0), name: user.displayName })
        : (out.error ?? tr('error')),
      out.ok ? 'ok' : 'error',
    );
    res.retry();
  }

  async function removeUser(approval?: string) {
    if (!user) return;
    if (!approval && !(await confirm(tr('adminUserDeleteConfirm', { name: user.displayName, email: user.email })))) return;
    setBusy('delete');
    setMsg('');
    const out = await adminRequest<{ ok?: boolean; requiresApproval?: boolean; approvalId?: string }>(
      `/admin/users/${id}`,
      { method: 'DELETE', body: approval ? { approvalId: approval } : {} },
    );
    setBusy('');
    if (out.ok) {
      setMsg(tr('adminUserDeleted', { name: user.displayName }), 'ok');
      router.push('/admin/users');
      return;
    }
    if (out.status === 202) {
      // Two-person approval is on: show the approval id the server minted.
      const outData = out.data as { approvalId?: string } | null;
      const proposed = outData?.approvalId ?? '';
      setApprovalId(proposed);
      setMsg(tr('adminUserApprovalSent', { id: proposed }), 'ok');
      return;
    }
    setMsg(out.error ?? tr('error'), 'error');
  }

  const counts = user?.counts;

  return (
    <AdminGate allow={allowed}>
      <PageHeader
        title={user ? `${tr('adminUserEditTitle')}: ${user.displayName}` : tr('adminUserEditTitle')}
        description={user ? user.email : undefined}
        actions={
          <Link href="/admin/users" className="adm-btn" data-size="sm" data-variant="ghost" style={{ textDecoration: 'none' }}>
            {tr('adminUserBack')}
          </Link>
        }
      />
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {!user && res.status === 'error' && <p style={muted}>{tr('adminUserNotFound')}</p>}
      {user && (
        <>
          {user && busy === '' && approvalId && (
            <p style={{ ...muted, marginBottom: 10 }}>
              <Link href={`/admin/approvals?id=${encodeURIComponent(approvalId)}`} style={{ color: 'var(--accent)' }}>
                {tr('adminApprovalOpen')}
              </Link>
            </p>
          )}
          <AdminSection title={tr('adminUserProfileSection')}>
            <form
              onSubmit={(e) => { e.preventDefault(); void save(); }}
              style={{ display: 'grid', gap: 12 }}
            >
              <div className="adm-form-row">
                <label className="adm-field">
                  <span style={muted}>{tr('adminUserDisplayName')}</span>
                  <input style={input} value={displayName} onChange={(e) => setDisplayName(e.target.value)} disabled={!writable} maxLength={80} required />
                </label>
                <label className="adm-field">
                  <span style={muted}>{tr('adminUserUsername')}</span>
                  <input style={input} dir="ltr" value={username} onChange={(e) => setUsername(e.target.value)} disabled={!writable} placeholder="username" />
                </label>
              </div>
              <div className="adm-form-row">
                <label className="adm-field">
                  <span style={muted}>{tr('adminUserEmail')}</span>
                  <input style={input} type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} disabled={!writable} required />
                </label>
                <label className="adm-field">
                  <span style={muted}>{tr('adminUserPhone')}</span>
                  <input style={input} type="tel" dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={!writable} placeholder="09xxxxxxxxx" />
                </label>
              </div>
              <p style={{ ...muted, margin: 0 }}>{tr('adminUserPhoneHint')}</p>
              <div className="adm-inline" style={{ gap: 16 }}>
                <label className="adm-inline" style={{ gap: 6, cursor: writable ? 'pointer' : 'default' }}>
                  <input type="checkbox" checked={emailVerified} onChange={(e) => setEmailVerified(e.target.checked)} disabled={!writable} />
                  <span style={{ fontSize: 13 }}>{tr('adminUserEmailVerified')}</span>
                </label>
                <label className="adm-inline" style={{ gap: 6, cursor: writable ? 'pointer' : 'default' }}>
                  <input type="checkbox" checked={phoneVerified} onChange={(e) => setPhoneVerified(e.target.checked)} disabled={!writable || !phone.trim()} />
                  <span style={{ fontSize: 13 }}>{tr('adminUserPhoneVerified')}</span>
                </label>
                <label className="adm-inline" style={{ gap: 6, cursor: writable ? 'pointer' : 'default' }}>
                  <input type="checkbox" checked={showActivity} onChange={(e) => setShowActivity(e.target.checked)} disabled={!writable} />
                  <span style={{ fontSize: 13 }}>{tr('adminUserShowActivity')}</span>
                </label>
              </div>
              <div className="adm-form-row">
                <label className="adm-field">
                  <span style={muted}>{tr('adminUserRole')}</span>
                  <select style={input} value={role} onChange={(e) => setRole(e.target.value)} disabled={!writable}>
                    {['user', 'moderator', 'editor', 'superadmin'].map((r) => (
                      <option key={r} value={r}>{roleLabel(r)}</option>
                    ))}
                  </select>
                </label>
              </div>
              {writable && (
                <div className="adm-inline">
                  <button type="submit" style={btn} disabled={busy === 'save'}>
                    {tr('adminUserSave')}
                  </button>
                  {approvalId && (
                    <button type="button" style={btnGhost} onClick={() => void removeUser(approvalId)} disabled={busy === 'delete'}>
                      {tr('adminUserDelete')}
                    </button>
                  )}
                </div>
              )}
            </form>
          </AdminSection>

          <AdminSection title={tr('adminUserStats')}>
            <div style={statGrid}>
              <div style={statCard}><div style={muted}>{tr('colFollowers')}</div><div style={statValue}>{num(counts?.followers ?? 0)}</div></div>
              <div style={statCard}><div style={muted}>{tr('colFollowing')}</div><div style={statValue}>{num(counts?.following ?? 0)}</div></div>
              <div style={statCard}><div style={muted}>{tr('adminUserPlaylists')}</div><div style={statValue}>{num(counts?.playlists ?? 0)}</div></div>
              <div style={statCard}><div style={muted}>{tr('adminUserSessions')}</div><div style={statValue}>{num(counts?.sessions ?? 0)}</div></div>
              <div style={statCard}><div style={muted}>{tr('adminUserApiKeys')}</div><div style={statValue}>{num(counts?.apiKeys ?? 0)}</div></div>
              <div style={statCard}><div style={muted}>{tr('adminUserTelegramLinks')}</div><div style={statValue}>{num(counts?.telegramLinks ?? 0)}</div></div>
              <div style={statCard}><div style={muted}>{tr('adminUserComments')}</div><div style={statValue}>{num(counts?.comments ?? 0)}</div></div>
              <div style={statCard}><div style={muted}>{tr('adminUserScrobbles')}</div><div style={statValue}>{num(counts?.scrobbles ?? 0)}</div></div>
            </div>
            <p style={{ ...muted, marginTop: 12 }}>
              {tr('adminUserCreatedAt')}: <span dir="ltr">{new Date(user.createdAt).toLocaleDateString('fa-IR')}</span>
            </p>
          </AdminSection>

          {writable && (
            <AdminSection title={tr('colActions')}>
              <div className="adm-inline">
                <button type="button" className="adm-btn" data-variant="ghost" data-size="sm" onClick={() => void forceLogout()} disabled={busy === 'logout'}>
                  {tr('adminForceLogout')}
                </button>
                <button type="button" className="adm-btn" data-variant="danger" data-size="sm" onClick={() => void removeUser()} disabled={busy === 'delete'}>
                  {tr('adminUserDelete')}
                </button>
              </div>
              {busy === 'delete' && <p style={{ ...muted, marginTop: 8 }}>{tr('loading')}</p>}
            </AdminSection>
          )}
        </>
      )}
      {dialog}
    </AdminGate>
  );
}
