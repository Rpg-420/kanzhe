'use client';

/**
 * /admin/access — who can do what.
 *
 * One read from `/admin/access`: the role × module matrix every admin can see,
 * plus the admin roster (2FA, live sessions, last activity, 30-day actions)
 * when the caller may read the user table. Role changes reuse the user-edit
 * endpoint, so they keep the same step-up challenge and confirmation.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { useConfirm } from '../../components/confirm-dialog';
import { AdminLoading, AdminSection, Badge, cellSelect, muted, srOnly, statCard, statGrid, statValue, table, td, th } from '../admin-ui';

type Actions = Array<'read' | 'write'>;

interface AdminRow {
  id: string;
  email: string;
  displayName: string;
  username: string | null;
  role: string;
  totpEnabled: boolean;
  createdAt: string;
  sessions: number;
  lastActivityAt: string | null;
  actions30d: number;
}

interface AccessData {
  role: string;
  modules: string[];
  sensitiveModules: string[];
  matrix: Record<string, Record<string, Actions>>;
  mine: Record<string, Actions>;
  canManage: boolean;
  admins?: AdminRow[];
}

const MATRIX_ROLES = ['superadmin', 'editor', 'moderator', 'viewer'];
const ROLE_OPTIONS = ['user', 'viewer', 'moderator', 'editor', 'superadmin'];
const ROLE_LABEL_KEYS: Record<string, 'adminRoleUser' | 'adminRoleModerator' | 'adminRoleEditor' | 'adminRoleSuperadmin' | 'adminRoleViewer'> = {
  user: 'adminRoleUser',
  moderator: 'adminRoleModerator',
  editor: 'adminRoleEditor',
  superadmin: 'adminRoleSuperadmin',
  viewer: 'adminRoleViewer',
};
const MODULE_LABEL_KEYS: Record<string, 'adminModuleSources' | 'adminModuleTracks' | 'adminModuleIngest' | 'adminModuleDownloads' | 'adminModuleUsers' | 'adminModuleKeys' | 'adminModuleWebhooks' | 'adminModuleConfig' | 'adminModuleAudit' | 'adminModuleJobs' | 'adminModuleBackup' | 'adminModuleAnalytics' | 'adminModuleModeration'> = {
  sources: 'adminModuleSources',
  tracks: 'adminModuleTracks',
  ingest: 'adminModuleIngest',
  downloads: 'adminModuleDownloads',
  users: 'adminModuleUsers',
  keys: 'adminModuleKeys',
  webhooks: 'adminModuleWebhooks',
  config: 'adminModuleConfig',
  audit: 'adminModuleAudit',
  jobs: 'adminModuleJobs',
  backup: 'adminModuleBackup',
  analytics: 'adminModuleAnalytics',
  moderation: 'adminModuleModeration',
};

const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0] ?? '').join('');

export default function AccessPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canWrite } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const access = useResource<AccessData>('/admin/access');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);

  const data = access.data;
  const roleLabel = (role: string) => (role in ROLE_LABEL_KEYS ? tr(ROLE_LABEL_KEYS[role]) : role);
  const moduleLabel = (m: string) => (m in MODULE_LABEL_KEYS ? tr(MODULE_LABEL_KEYS[m]) : m);

  async function changeRole(row: AdminRow, role: string, select: HTMLSelectElement) {
    if (role === row.role) return;
    if (!(await confirm(tr('adminRoleChangeConfirm', { name: row.displayName, role: roleLabel(role) })))) {
      select.value = row.role;
      return;
    }
    setBusy(row.id);
    setMsg(null);
    const res = await adminRequest<{ user?: { displayName?: string } }>(`/admin/users/${row.id}`, { method: 'PATCH', body: { role } });
    setBusy('');
    setMsg({
      text: res.ok
        ? tr('adminRoleUpdated', { name: res.data?.user?.displayName ?? row.displayName, role: roleLabel(role) })
        : (res.error ?? tr('error')),
      tone: res.ok ? 'ok' : 'error',
    });
    access.retry();
  }

  const admins = data?.admins ?? [];
  const twoFaCount = admins.filter((a) => a.totpEnabled).length;
  const liveSessions = admins.reduce((sum, a) => sum + a.sessions, 0);

  return (
    <>
      <AdminLoading status={access.status} hasData={data !== null} />
      <ResourceMessage status={access.status} error={access.error} retry={access.retry} />
      {data && (
        <>
          {data.admins && (
            <div style={statGrid}>
              <div style={statCard}>
                <div style={{ ...muted, fontWeight: 600 }}>{tr('adminAccessAdminsStat')}</div>
                <div style={statValue}>{num(admins.length)}</div>
              </div>
              <div style={statCard}>
                <div style={{ ...muted, fontWeight: 600 }}>{tr('adminAccessTwoFaStat')}</div>
                <div style={statValue}>{num(twoFaCount)}</div>
              </div>
              <div style={statCard}>
                <div style={{ ...muted, fontWeight: 600 }}>{tr('adminAccessSessionsStat')}</div>
                <div style={statValue}>{num(liveSessions)}</div>
              </div>
              <div style={statCard}>
                <div style={{ ...muted, fontWeight: 600 }}>{tr('adminAccessModulesStat')}</div>
                <div style={statValue}>{num(data.modules.length)}</div>
              </div>
            </div>
          )}

          {msg && (
            <div
              role={msg.tone === 'error' ? 'alert' : 'status'}
              style={{
                marginTop: 16,
                padding: '10px 14px',
                borderRadius: 12,
                border: `1px solid ${msg.tone === 'error' ? 'var(--danger)' : 'var(--border)'}`,
                color: msg.tone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)',
                background: msg.tone === 'error' ? 'color-mix(in srgb, var(--danger) 10%, transparent)' : 'var(--accent-soft)',
                fontWeight: 600,
              }}
            >{msg.text}</div>
          )}

          <div style={{ marginTop: 16 }}>
            <AdminSection
              title={tr('adminAccessMatrixTitle')}
              actions={<span className="adm-hint">{tr('adminAccessMatrixHint')}</span>}
            >
              <div className="adm-table-wrap">
                <table style={table} aria-labelledby="access-matrix-caption">
                  <caption id="access-matrix-caption" style={srOnly}>{tr('adminAccessMatrixTitle')}</caption>
                  <thead>
                    <tr>
                      <th scope="col" style={th}>{tr('adminAccessModuleCol')}</th>
                      {MATRIX_ROLES.map((role) => (
                        <th key={role} scope="col" style={{ ...th, textAlign: 'center' }}>{roleLabel(role)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.modules.map((m) => (
                      <tr key={m}>
                        <td style={td}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                            {moduleLabel(m)}
                            {data.sensitiveModules.includes(m) && <Badge tone="warn">{tr('adminAccessSensitive')}</Badge>}
                          </span>
                        </td>
                        {MATRIX_ROLES.map((role) => {
                          const actions = data.matrix[role]?.[m] ?? [];
                          const hasWrite = actions.includes('write');
                          const hasRead = actions.includes('read');
                          return (
                            <td key={role} style={{ ...td, textAlign: 'center' }}>
                              {hasWrite
                                ? <Badge tone="ok">{tr('adminAccessWrite')}</Badge>
                                : hasRead
                                  ? <Badge>{tr('adminAccessRead')}</Badge>
                                  : <span style={muted}>{tr('adminAccessNone')}</span>}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p style={{ ...muted, marginTop: 12, marginBottom: 0 }}>
                {tr('adminAccessSensitiveHint')} · {tr('adminAccessMine', { role: roleLabel(data.role) })}
              </p>
            </AdminSection>
          </div>

          {data.admins ? (
            <AdminSection
              title={tr('adminAccessAdminsTitle', { n: num(admins.length) })}
              actions={<span className="adm-hint">{tr('adminAccessAdminsHint')}</span>}
            >
              <div className="adm-table-wrap">
                <table style={table} aria-labelledby="access-admins-caption">
                  <caption id="access-admins-caption" style={srOnly}>{tr('adminAccessAdminsTitle', { n: num(admins.length) })}</caption>
                  <thead>
                    <tr>
                      <th scope="col" style={th}>{tr('colName')}</th>
                      <th scope="col" style={th}>{tr('colRole')}</th>
                      <th scope="col" style={th}>{tr('adminAccessTwoFaCol')}</th>
                      <th scope="col" style={th}>{tr('adminAccessLastActivityCol')}</th>
                      <th scope="col" style={th}>{tr('adminAccessActionsCol')}</th>
                      <th scope="col" style={th}>{tr('adminAccessSessionsCol')}</th>
                      <th scope="col" style={th}>{tr('colActions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {admins.length === 0 && (
                      <tr><td colSpan={7} style={{ ...td, ...muted, textAlign: 'center' }}>{tr('adminAccessNoAdmins')}</td></tr>
                    )}
                    {admins.map((a) => (
                      <tr key={a.id}>
                        <td style={td}>
                          <span className="adm-identity">
                            <span className="adm-avatar" aria-hidden="true">{initials(a.displayName)}</span>
                            <span className="adm-identity-text">
                              <span className="adm-identity-name">{a.displayName}</span>
                              <span className="adm-identity-sub" dir="ltr">{a.username ? `@${a.username} · ` : ''}{a.email}</span>
                            </span>
                          </span>
                        </td>
                        <td style={td}>
                          {data.canManage && canWrite('users') ? (
                            <select
                              name={`accessRole-${a.id}`}
                              value={a.role}
                              onChange={(e) => void changeRole(a, e.target.value, e.currentTarget)}
                              aria-label={`${tr('adminUserRoleAction')}: ${a.displayName}`}
                              disabled={busy === a.id}
                              style={{ ...cellSelect, minHeight: 44 }}
                            >
                              {ROLE_OPTIONS.map((r) => (
                                <option key={r} value={r}>{roleLabel(r)}</option>
                              ))}
                            </select>
                          ) : (
                            <span className="adm-badge">{roleLabel(a.role)}</span>
                          )}
                        </td>
                        <td style={td}>
                          {a.totpEnabled
                            ? <Badge tone="ok">{tr('adminAccessTwoFaOn')}</Badge>
                            : <Badge tone="warn">{tr('adminAccessTwoFaOff')}</Badge>}
                        </td>
                        <td style={td}>{a.lastActivityAt ? dateTime(a.lastActivityAt) : <span style={muted}>{tr('adminAccessNever')}</span>}</td>
                        <td style={td} className="adm-num">{num(a.actions30d)}</td>
                        <td style={td} className="adm-num">{num(a.sessions)}</td>
                        <td style={td}>
                          <Link
                            href={`/admin/users/${a.id}`}
                            className="adm-btn"
                            data-size="sm"
                            data-variant="ghost"
                            style={{ textDecoration: 'none' }}
                          >{tr('adminUserEdit')}</Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </AdminSection>
          ) : (
            <AdminSection title={tr('adminAccessAdminsTitle', { n: num(0) })}>
              <p style={{ ...muted, margin: 0 }}>{tr('adminAccessNoPermission')}</p>
            </AdminSection>
          )}
        </>
      )}
      {dialog}
    </>
  );
}
