'use client';

/**
 * /admin/users/[id] — one account: identity fields, verification flags, role,
 * restrictions (ban/mute), sessions, recovery actions, impersonation and
 * internal notes.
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
import RecordHistory from '../../RecordHistory';
import {
  AdminGate, AdminLoading, AdminSection, Badge, EmptyState, PageHeader, btn, btnGhost, input, muted, srOnly, statCard, statGrid, statValue, table, td, th,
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
  banned: boolean;
  bannedAt: string | null;
  banExpiresAt: string | null;
  banReason: string | null;
  muted: boolean;
  mutedUntil: string | null;
  muteReason: string | null;
  googleLinked: boolean;
  githubLinked: boolean;
  telegramLinked: boolean;
  counts: {
    followers: number; following: number; playlists: number; sessions: number;
    apiKeys: number; telegramLinks: number; comments: number; scrobbles: number;
  };
}

interface SessionRow {
  id: string;
  createdAt: string;
  expiresAt: string;
  userAgent: string | null;
  ip: string | null;
  impersonatedBy: string | null;
  active: boolean;
}

interface AdminNoteRow {
  id: string;
  body: string;
  createdAt: string;
  author: { id: string; displayName: string; email: string };
}

const ROLE_LABEL_KEYS: Record<string, 'adminRoleUser' | 'adminRoleModerator' | 'adminRoleEditor' | 'adminRoleSuperadmin' | 'adminRoleViewer'> = {
  user: 'adminRoleUser',
  moderator: 'adminRoleModerator',
  editor: 'adminRoleEditor',
  superadmin: 'adminRoleSuperadmin',
  viewer: 'adminRoleViewer',
};
const ROLE_OPTIONS = ['user', 'viewer', 'moderator', 'editor', 'superadmin'];
/** Where a pending two-person deletion approval is remembered across reloads. */
const approvalStorageKey = (userId: string) => 'jm_admin_user_approval_' + userId;

export default function UserDetailPage() {
  const { t: tr, num, date, dateTime } = useLocale();
  const params = useParams<{ id: string }>();
  const id = params?.id ?? '';
  const router = useRouter();
  const { canRead, canWrite, busy, setBusy, setMsg, role: actorRole } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('users');
  const writable = canWrite('users');
  const res = useResource<{ user: UserDetail }>(allowed && id ? `/admin/users/${id}` : null);
  const sessionsRes = useResource<{ sessions?: SessionRow[] }>(allowed && id ? `/admin/users/${id}/sessions` : null);
  const notesRes = useResource<{ notes?: AdminNoteRow[] }>(allowed && id ? `/admin/users/${id}/notes` : null);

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
  const [banDays, setBanDays] = useState('');
  const [banReason, setBanReason] = useState('');
  const [muteHours, setMuteHours] = useState('24');
  const [muteReason, setMuteReason] = useState('');
  const [resetCode, setResetCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [impersonation, setImpersonation] = useState<{ token: string; expiresAt: string } | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const user = res.data?.user ?? null;

  // A 202 approval id used to live only in memory, so a reload lost the one
  // handle that could execute the deletion. Remember it per account.
  useEffect(() => {
    if (!id) return;
    try {
      const saved = localStorage.getItem(approvalStorageKey(id));
      if (saved) setApprovalId(saved);
    } catch {
      // Storage blocked: the id still appears in this tab's state.
    }
  }, [id]);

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

  const roleLabel = (r: string) => (r in ROLE_LABEL_KEYS ? tr(ROLE_LABEL_KEYS[r]) : r);

  function rememberApproval(next: string) {
    setApprovalId(next);
    try {
      if (next) localStorage.setItem(approvalStorageKey(id), next);
      else localStorage.removeItem(approvalStorageKey(id));
    } catch {
      // Storage blocked: state still holds the id for this tab.
    }
  }

  async function copyText(value: string) {
    try {
      await navigator.clipboard?.writeText(value);
      setMsg(tr('adminCopied'), 'ok');
    } catch {
      setMsg(tr('error'), 'error');
    }
  }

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
    // Let the server's normalized values (trimmed username, etc.) hydrate afresh.
    setFormInit(false);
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
    sessionsRes.retry();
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
    // 202 is ok too: check the approval flow before treating it as deleted.
    if (out.status === 202 || out.data?.requiresApproval) {
      // Two-person approval is on: show the approval id the server minted.
      const proposed = out.data?.approvalId ?? approval ?? '';
      rememberApproval(proposed);
      setMsg(tr('adminUserApprovalSent', { id: proposed }), 'ok');
      return;
    }
    if (out.ok) {
      rememberApproval('');
      setMsg(tr('adminUserDeleted', { name: user.displayName }), 'ok');
      router.push('/admin/users');
      return;
    }
    setMsg(out.error ?? tr('error'), 'error');
  }

  async function banUser() {
    if (!user) return;
    if (!(await confirm(tr('adminUserBanConfirm', { name: user.displayName })))) return;
    setBusy('ban');
    setMsg('');
    const out = await adminRequest<{ banExpiresAt?: string | null }>(`/admin/users/${id}/ban`, {
      method: 'POST',
      body: { days: banDays.trim() ? Number(banDays) : undefined, reason: banReason },
    });
    setBusy('');
    setMsg(out.ok ? tr('adminUserBanDone', { name: user.displayName }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) { setBanDays(''); setBanReason(''); res.retry(); sessionsRes.retry(); }
  }

  async function unbanUser() {
    if (!user) return;
    setBusy('unban');
    setMsg('');
    const out = await adminRequest(`/admin/users/${id}/unban`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('adminUserUnbanDone', { name: user.displayName }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) res.retry();
  }

  async function muteUser() {
    if (!user) return;
    const hours = Number(muteHours || 24);
    if (!(await confirm(tr('adminUserMuteConfirm', { name: user.displayName, hours: num(hours) })))) return;
    setBusy('mute');
    setMsg('');
    const out = await adminRequest<{ mutedUntil?: string }>(`/admin/users/${id}/mute`, {
      method: 'POST',
      body: { hours, reason: muteReason },
    });
    setBusy('');
    setMsg(
      out.ok
        ? tr('adminUserMuteDone', { name: user.displayName, until: dateTime(out.data?.mutedUntil ?? '') })
        : (out.error ?? tr('error')),
      out.ok ? 'ok' : 'error',
    );
    if (out.ok) { setMuteReason(''); res.retry(); }
  }

  async function unmuteUser() {
    if (!user) return;
    setBusy('unmute');
    setMsg('');
    const out = await adminRequest(`/admin/users/${id}/unmute`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('adminUserUnmuteDone', { name: user.displayName }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) res.retry();
  }

  async function revokeSession(session: SessionRow) {
    if (!(await confirm(tr('adminUserSessionRevokeConfirm')))) return;
    setBusy(`session:${session.id}`);
    setMsg('');
    const out = await adminRequest(`/admin/users/${id}/sessions/${session.id}`, { method: 'DELETE' });
    setBusy('');
    setMsg(out.ok ? tr('adminUserSessionRevoked') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    sessionsRes.retry();
    res.retry();
  }

  async function resetPassword() {
    if (!user) return;
    if (!(await confirm(tr('adminUserResetPasswordConfirm', { name: user.displayName })))) return;
    setBusy('reset-password');
    setMsg('');
    const out = await adminRequest<{ code?: string; expiresAt?: string }>(`/admin/users/${id}/reset-password`, { method: 'POST' });
    setBusy('');
    if (out.ok && out.data?.code && out.data.expiresAt) {
      setResetCode({ code: out.data.code, expiresAt: out.data.expiresAt });
      setMsg(tr('adminUserResetPasswordDone', { until: dateTime(out.data.expiresAt) }), 'ok');
      sessionsRes.retry();
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function reset2FA() {
    if (!user) return;
    if (!(await confirm(tr('adminUserReset2FAConfirm', { name: user.displayName })))) return;
    setBusy('reset-2fa');
    setMsg('');
    const out = await adminRequest(`/admin/users/${id}/reset-2fa`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('adminUserReset2FADone', { name: user.displayName }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) res.retry();
  }

  async function impersonate() {
    if (!user) return;
    if (!(await confirm(tr('adminUserImpersonateConfirm', { name: user.displayName })))) return;
    setBusy('impersonate');
    setMsg('');
    const out = await adminRequest<{ token?: string; expiresAt?: string }>(`/admin/users/${id}/impersonate`, { method: 'POST' });
    setBusy('');
    if (out.ok && out.data?.token && out.data.expiresAt) {
      setImpersonation({ token: out.data.token, expiresAt: out.data.expiresAt });
      setMsg(tr('adminUserImpersonateDone'), 'ok');
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function addNote() {
    if (!noteDraft.trim()) return;
    setBusy('note-add');
    setMsg('');
    const out = await adminRequest(`/admin/users/${id}/notes`, { method: 'POST', body: { body: noteDraft } });
    setBusy('');
    if (out.ok) { setNoteDraft(''); setMsg(tr('adminUserNoteAdded'), 'ok'); notesRes.retry(); }
    else setMsg(out.error ?? tr('error'), 'error');
  }

  async function deleteNote(note: AdminNoteRow) {
    if (!(await confirm(tr('adminUserNoteDeleteConfirm')))) return;
    setBusy(`note:${note.id}`);
    setMsg('');
    const out = await adminRequest(`/admin/users/${id}/notes/${note.id}`, { method: 'DELETE' });
    setBusy('');
    setMsg(out.ok ? tr('adminUserNoteDeleted') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) notesRes.retry();
  }

  const counts = user?.counts;
  const sessions = sessionsRes.data?.sessions ?? [];
  const notes = notesRes.data?.notes ?? [];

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
            <div className="adm-alert" data-tone="warn" style={{ marginBottom: 10 }}>
              <span>{tr('adminUserApprovalPendingHint')}</span>{' '}
              <Link href={`/admin/approvals?id=${encodeURIComponent(approvalId)}`} style={{ color: 'var(--accent)' }}>
                {tr('adminApprovalOpen')}
              </Link>
            </div>
          )}

          <AdminSection title={tr('adminUserProfileSection')}>
            <form
              onSubmit={(e) => { e.preventDefault(); void save(); }}
              style={{ display: 'grid', gap: 12 }}
            >
              <div className="adm-form-row">
                <label className="adm-field">
                  <span style={muted}>{tr('adminUserDisplayName')}</span>
                  <input name="displayName" autoComplete="off" style={input} value={displayName} onChange={(e) => setDisplayName(e.target.value)} disabled={!writable} maxLength={80} required />
                </label>
                <label className="adm-field">
                  <span style={muted}>{tr('adminUserUsername')}</span>
                  <input name="username" autoComplete="off" style={input} dir="ltr" value={username} onChange={(e) => setUsername(e.target.value)} disabled={!writable} placeholder={tr('adminUserUsernamePh')} />
                </label>
              </div>
              <div className="adm-form-row">
                <label className="adm-field">
                  <span style={muted}>{tr('adminUserEmail')}</span>
                  <input name="email" autoComplete="off" style={input} type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} disabled={!writable} required />
                </label>
                <label className="adm-field">
                  <span style={muted}>{tr('adminUserPhone')}</span>
                  <input name="phone" autoComplete="off" style={input} type="tel" dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={!writable} placeholder="09xxxxxxxxx" />
                </label>
              </div>
              <p style={{ ...muted, margin: 0 }}>{tr('adminUserPhoneHint')}</p>
              <div className="adm-inline" style={{ gap: 16 }}>
                <label className="adm-inline" style={{ gap: 6, cursor: writable ? 'pointer' : 'default' }}>
                  <input type="checkbox" name="emailVerified" checked={emailVerified} onChange={(e) => setEmailVerified(e.target.checked)} disabled={!writable} />
                  <span style={{ fontSize: 13 }}>{tr('adminUserEmailVerified')}</span>
                </label>
                <label className="adm-inline" style={{ gap: 6, cursor: writable ? 'pointer' : 'default' }}>
                  <input type="checkbox" name="phoneVerified" checked={phoneVerified} onChange={(e) => setPhoneVerified(e.target.checked)} disabled={!writable || !phone.trim()} />
                  <span style={{ fontSize: 13 }}>{tr('adminUserPhoneVerified')}</span>
                </label>
                <label className="adm-inline" style={{ gap: 6, cursor: writable ? 'pointer' : 'default' }}>
                  <input type="checkbox" name="showActivity" checked={showActivity} onChange={(e) => setShowActivity(e.target.checked)} disabled={!writable} />
                  <span style={{ fontSize: 13 }}>{tr('adminUserShowActivity')}</span>
                </label>
              </div>
              <div className="adm-form-row">
                <label className="adm-field">
                  <span style={muted}>{tr('adminUserRole')}</span>
                  <select name="role" style={input} value={role} onChange={(e) => setRole(e.target.value)} disabled={!writable}>
                    {ROLE_OPTIONS.map((r) => (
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
                      {tr('adminUserApprovalExecute')}
                    </button>
                  )}
                </div>
              )}
            </form>
          </AdminSection>

          <AdminSection title={tr('adminUserStatusTitle')}>
            <div className="adm-inline" style={{ gap: 6, marginBottom: 10 }}>
              {user.banned ? (
                <Badge tone="bad">
                  {user.banExpiresAt ? tr('adminUserBannedUntil', { until: dateTime(user.banExpiresAt) }) : tr('adminUserBannedForever')}
                </Badge>
              ) : <Badge tone="ok">{tr('adminUserActive')}</Badge>}
              {user.banReason && <span style={{ ...muted }}>{tr('adminUserBanReason')}: {user.banReason}</span>}
              {user.muted && (
                <>
                  <Badge tone="warn">{tr('adminUserMutedUntil', { until: dateTime(user.mutedUntil ?? '') })}</Badge>
                  {user.muteReason && <span style={{ ...muted }}>{tr('adminUserMuteReason')}: {user.muteReason}</span>}
                </>
              )}
            </div>
            {writable && (
              <div style={{ display: 'grid', gap: 12 }}>
                <div className="adm-form-row">
                  <label className="adm-field">
                    <span style={muted}>{tr('adminUserBanDays')}</span>
                    <input name="banDays" style={input} inputMode="numeric" dir="ltr" value={banDays} onChange={(e) => setBanDays(e.target.value.replace(/\D/g, ''))} disabled={busy === 'ban'} />
                  </label>
                  <label className="adm-field">
                    <span style={muted}>{tr('adminUserBanReason')}</span>
                    <input name="banReason" style={input} value={banReason} onChange={(e) => setBanReason(e.target.value)} maxLength={500} />
                  </label>
                </div>
                <div className="adm-inline">
                  {user.banned ? (
                    <button type="button" className="adm-btn" data-size="sm" onClick={() => void unbanUser()} disabled={busy === 'unban'}>
                      {tr('adminUserUnban')}
                    </button>
                  ) : (
                    <button type="button" className="adm-btn" data-size="sm" data-variant="danger" onClick={() => void banUser()} disabled={busy === 'ban'}>
                      {tr('adminUserBan')}
                    </button>
                  )}
                </div>
                <div className="adm-form-row">
                  <label className="adm-field">
                    <span style={muted}>{tr('adminUserMuteHours')}</span>
                    <input name="muteHours" style={input} inputMode="numeric" dir="ltr" value={muteHours} onChange={(e) => setMuteHours(e.target.value.replace(/\D/g, ''))} disabled={busy === 'mute'} />
                  </label>
                  <label className="adm-field">
                    <span style={muted}>{tr('adminUserMuteReason')}</span>
                    <input name="muteReason" style={input} value={muteReason} onChange={(e) => setMuteReason(e.target.value)} maxLength={500} />
                  </label>
                </div>
                <div className="adm-inline">
                  {user.muted ? (
                    <button type="button" className="adm-btn" data-size="sm" onClick={() => void unmuteUser()} disabled={busy === 'unmute'}>
                      {tr('adminUserUnmute')}
                    </button>
                  ) : (
                    <button type="button" className="adm-btn" data-size="sm" onClick={() => void muteUser()} disabled={busy === 'mute'}>
                      {tr('adminUserMute')}
                    </button>
                  )}
                </div>
              </div>
            )}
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
              {tr('adminUserCreatedAt')}: <span>{date(user.createdAt)}</span>
            </p>
          </AdminSection>

          <AdminSection title={tr('adminUserSessionsTitle')}>
            {sessionsRes.status !== 'ok' && (
              <ResourceMessage status={sessionsRes.status} error={sessionsRes.error} retry={sessionsRes.retry} />
            )}
            {sessionsRes.status === 'ok' && sessions.length === 0 && (
              <EmptyState title={tr('adminUserSessionsEmpty')} />
            )}
            {sessions.length > 0 && (
              <div className="adm-table-wrap">
                <table style={table}>
                  <caption style={srOnly}>{tr('adminUserSessionsTitle')}</caption>
                  <thead><tr>
                    <th scope="col" style={th}>{tr('adminUserSessionDevice')}</th>
                    <th scope="col" style={th}>{tr('adminUserSessionIp')}</th>
                    <th scope="col" style={th}>{tr('adminUserSessionCreated')}</th>
                    <th scope="col" style={th}>{tr('adminUserSessionExpires')}</th>
                    {writable && <th scope="col" style={th}>{tr('colActions')}</th>}
                  </tr></thead>
                  <tbody>
                    {sessions.map((s) => (
                      <tr key={s.id}>
                        <td style={{ ...td, maxWidth: 280 }}>
                          <span dir="ltr" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }} title={s.userAgent ?? undefined}>
                            {s.userAgent ?? '—'}
                          </span>
                          {s.impersonatedBy && <Badge tone="warn">{tr('adminUserSessionImpersonated')}</Badge>}
                          {!s.active && <Badge>{tr('adminUserSessionInactive')}</Badge>}
                        </td>
                        <td style={td} dir="ltr">{s.ip ?? '—'}</td>
                        <td style={td}>{dateTime(s.createdAt)}</td>
                        <td style={td}>{dateTime(s.expiresAt)}</td>
                        {writable && (
                          <td style={td}>
                            <button
                              type="button"
                              className="adm-btn"
                              data-size="sm"
                              data-variant="danger"
                              onClick={() => void revokeSession(s)}
                              disabled={busy === `session:${s.id}`}
                            >{tr('adminUserSessionRevoke')}</button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </AdminSection>

          <AdminSection title={tr('adminUserQuickActionsTitle')}>
            {writable && (
              <>
                <div className="adm-inline" style={{ marginBottom: 12 }}>
                  <button type="button" className="adm-btn" data-variant="ghost" data-size="sm" onClick={() => void forceLogout()} disabled={busy === 'logout'}>
                    {tr('adminForceLogout')}
                  </button>
                  <button type="button" className="adm-btn" data-variant="ghost" data-size="sm" onClick={() => void resetPassword()} disabled={busy === 'reset-password'}>
                    {tr('adminUserResetPassword')}
                  </button>
                  <button type="button" className="adm-btn" data-variant="ghost" data-size="sm" onClick={() => void reset2FA()} disabled={busy === 'reset-2fa'}>
                    {tr('adminUserReset2FA')}
                  </button>
                  {actorRole === 'superadmin' && (
                    <button type="button" className="adm-btn" data-variant="ghost" data-size="sm" onClick={() => void impersonate()} disabled={busy === 'impersonate'}>
                      {tr('adminUserImpersonate')}
                    </button>
                  )}
                  <button type="button" className="adm-btn" data-variant="danger" data-size="sm" onClick={() => void removeUser()} disabled={busy === 'delete'}>
                    {tr('adminUserDelete')}
                  </button>
                </div>
                {actorRole === 'superadmin' && <p style={{ ...muted, marginTop: 0 }}>{tr('adminUserImpersonateNote')}</p>}
                {resetCode && (
                  <div style={{ ...statCard, marginBottom: 10 }}>
                    <div style={muted}>{tr('adminUserResetPasswordCodeLabel')}</div>
                    <div className="adm-inline" style={{ marginTop: 6 }}>
                      <code dir="ltr" style={{ fontSize: 18, fontWeight: 700 }}>{resetCode.code}</code>
                      <button type="button" className="adm-btn" data-size="sm" data-variant="ghost" onClick={() => void copyText(resetCode.code)}>
                        {tr('adminUserImpersonateCopy')}
                      </button>
                      <span style={muted}>{dateTime(resetCode.expiresAt)}</span>
                    </div>
                  </div>
                )}
                {impersonation && (
                  <div style={{ ...statCard, marginBottom: 10 }}>
                    <div style={muted}>{tr('adminUserImpersonateToken')}</div>
                    <div className="adm-inline" style={{ marginTop: 6 }}>
                      <code dir="ltr" style={{ fontSize: 12, wordBreak: 'break-all' }}>{impersonation.token}</code>
                      <button type="button" className="adm-btn" data-size="sm" data-variant="ghost" onClick={() => void copyText(impersonation.token)}>
                        {tr('adminUserImpersonateCopy')}
                      </button>
                      <span style={muted}>{dateTime(impersonation.expiresAt)}</span>
                    </div>
                  </div>
                )}
                {busy === 'delete' && <p style={{ ...muted, marginTop: 8 }}>{tr('loading')}</p>}
              </>
            )}
          </AdminSection>

          {canRead('audit') && (
            <AdminSection title={tr('adminUserHistoryTitle')}>
              <RecordHistory targetType="user" targetId={id} />
            </AdminSection>
          )}

          <AdminSection title={tr('adminUserNotesTitle')}>
            {notesRes.status !== 'ok' && (
              <ResourceMessage status={notesRes.status} error={notesRes.error} retry={notesRes.retry} />
            )}
            {notesRes.status === 'ok' && notes.length === 0 && (
              <EmptyState title={tr('adminUserNotesEmpty')} />
            )}
            {notes.length > 0 && (
              <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 12px', display: 'grid', gap: 8 }}>
                {notes.map((n) => (
                  <li key={n.id} style={{ ...statCard, display: 'grid', gap: 4 }}>
                    <span style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{n.body}</span>
                    <span style={{ ...muted, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                      <span>{n.author.displayName}</span>
                      <span>{dateTime(n.createdAt)}</span>
                      {writable && (
                        <button type="button" className="adm-btn" data-size="sm" data-variant="ghost" onClick={() => void deleteNote(n)} disabled={busy === `note:${n.id}`}>
                          {tr('adminUserNoteDelete')}
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {writable && (
              <div style={{ display: 'grid', gap: 8 }}>
                <textarea
                  name="noteBody"
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder={tr('adminUserNotePlaceholder')}
                  aria-label={tr('adminUserNotePlaceholder')}
                  maxLength={2000}
                  rows={3}
                  style={{ ...input, resize: 'vertical' }}
                />
                <button
                  type="button"
                  style={{ ...btn, justifySelf: 'start' }}
                  onClick={() => void addNote()}
                  disabled={busy === 'note-add' || !noteDraft.trim()}
                >{tr('adminUserNoteAdd')}</button>
              </div>
            )}
          </AdminSection>
        </>
      )}
      {dialog}
    </AdminGate>
  );
}