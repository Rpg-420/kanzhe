'use client';

/**
 * /admin/keys — API keys: create (the secret is shown once) and revoke.
 * Reads only `/admin/api-keys`.
 */
import { useEffect, useState } from 'react';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, EmptyState, btn, btnGhost, cellSelect, input, msgStyle, muted, srOnly, table, td, th } from '../admin-ui';
import type { ApiKeyRow } from '../types';

/** Mirrors ADMIN_MODULES in apps/api/src/acl.ts (plus personal scopes). */
const SCOPE_MODULES = [
  'sources', 'tracks', 'ingest', 'downloads', 'users', 'keys', 'webhooks', 'config', 'audit', 'jobs', 'backup', 'analytics', 'moderation',
] as const;
const SCOPE_OPTIONS = [
  ...SCOPE_MODULES.flatMap((m) => [`${m}:read`, `${m}:write`]),
  'personal:read',
  'personal:write',
  '*',
];

export default function KeysPage() {
  const { t: tr, dateTime } = useLocale();
  const { canRead, canWrite, setMsg, busy, setBusy } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'inactive'>('');
  const allowed = canRead('keys');
  const res = useResource<{ keys?: ApiKeyRow[] }>(allowed ? '/admin/api-keys' : null);
  const keys = res.data?.keys ?? [];
  const writable = canWrite('keys');
  const expired = (k: ApiKeyRow) => !!k.expiresAt && Date.parse(k.expiresAt) < Date.now();
  const expiredLabel = tr('keyExpired');
  /** The API answers a new secret exactly once; discard it on Done or timeout. */
  const [newKey, setNewKey] = useState('');
  useEffect(() => {
    if (!newKey) return;
    const timer = window.setTimeout(() => setNewKey(''), 60_000);
    return () => window.clearTimeout(timer);
  }, [newKey]);

  /** A date picker returns a calendar day; the key stays valid until the end of that day in Tehran. */
  function expiresAtFromInput(day: string): string | null | 'invalid' {
    if (!day) return null;
    const parsed = new Date(`${day}T23:59:59+03:30`);
    if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) return 'invalid';
    return parsed.toISOString();
  }

  async function createApiKey(name: string, scopes: string, expiresDay: string) {
    if (busy === 'create') return false;
    setMsg('');
    const expiry = expiresAtFromInput(expiresDay);
    if (expiry === 'invalid') {
      setMsg(tr('adminKeyExpiresInvalid'), 'error');
      return false;
    }
    setBusy('create');
    const out = await adminRequest<{ apiKey?: string }>('/admin/api-keys', {
      method: 'POST',
      body: {
        name,
        scopes: scopes.split(',').map((s) => s.trim()).filter(Boolean),
        ...(expiry ? { expiresAt: expiry } : {}),
      },
    });
    setBusy('');
    if (out.ok) {
      setNewKey(out.data?.apiKey ?? '');
      setMsg(tr('keyCreated'));
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
    if (out.ok) res.retry();
    return out.ok && Boolean(out.data?.apiKey);
  }

  async function copyNewKey() {
    try {
      await navigator.clipboard.writeText(newKey);
      setMsg(tr('adminCopied'), 'ok');
    } catch {
      setMsg(tr('adminCopyFailed'), 'error');
    }
  }

  async function revokeApiKey(key: ApiKeyRow) {
    if (busy) return;
    if (!(await confirm(tr('confirmRevokeKey', { name: key.name })))) return;
    setBusy(key.id);
    setMsg('');
    const out = await adminRequest(`/admin/api-keys/${key.id}`, { method: 'DELETE' });
    setBusy('');
    // This used to report success unconditionally: an admin saw "key revoked"
    // while the key was still live.
    setMsg(out.ok ? tr('msgKeyRevoked') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  const visible = keys.filter((k) => {
    if (statusFilter === '') return true;
    const inactive = Boolean(k.revokedAt) || expired(k);
    return statusFilter === 'inactive' ? inactive : !inactive;
  });

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection title={tr('keysTitle')}>
          <p style={{ ...muted, marginTop: 0 }}>{tr('keysDesc')}</p>
          {newKey && (
            <div role="status" style={{ ...msgStyle, display: 'flex', gap: 10, alignItems: 'center' }}>
              <code style={{ direction: 'ltr', wordBreak: 'break-all', flex: 1 }}>{newKey}</code>
              <button type="button" style={btnGhost} onClick={() => void copyNewKey()}>{tr('secCopy')}</button>
              <button type="button" style={btnGhost} onClick={() => setNewKey('')}>{tr('close')}</button>
            </div>
          )}
          {writable && (
            <form onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const fd = new FormData(form);
              void createApiKey(
                String(fd.get('name') ?? ''),
                String(fd.get('scopes') ?? 'tracks:read'),
                String(fd.get('expiresAt') ?? ''),
              ).then((ok) => { if (ok) form.reset(); });
            }} className="adm-form-row" style={{ marginTop: 10 }}>
              <input name="name" aria-label={tr('keyNamePlaceholder')} placeholder={tr('keyNamePlaceholder')} style={input} required />
              <input name="scopes" list="jm-key-scopes" aria-label={tr('scopesPlaceholder')} placeholder={tr('scopesPlaceholder')} defaultValue="tracks:read" dir="ltr" style={{ ...input, flex: '0 1 220px' }} />
              <input name="expiresAt" type="date" aria-label={tr('adminKeyExpiresLabel')} title={tr('adminKeyExpiresLabel')} style={{ ...input, flex: '0 1 160px' }} />
              <datalist id="jm-key-scopes">
                {SCOPE_OPTIONS.map((scope) => <option key={scope} value={scope} />)}
              </datalist>
              <button style={btn} disabled={busy === 'create'} data-busy={busy === 'create'}>{tr('createKey')}</button>
            </form>
          )}
          <div className="adm-toolbar">
            <select
              name="status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as '' | 'active' | 'inactive')}
              aria-label={tr('colStatus')}
              style={{ ...cellSelect, padding: '8px 10px', maxWidth: 200 }}
            >
              <option value="">{tr('adminReportsFilterAll')}</option>
              <option value="active">{tr('enabled')}</option>
              <option value="inactive">{tr('disabled')}</option>
            </select>
          </div>
          {visible.length === 0 ? (
            <EmptyState title={keys.length === 0 ? tr('adminKeysEmpty') : tr('adminKeysFilteredEmpty')} />
          ) : (
                    <div className="adm-table-wrap">
<table style={table} aria-labelledby="keys-caption">
            <caption id="keys-caption" style={srOnly}>{tr('keysTitle')}</caption>
            <thead><tr>
              <th scope="col" style={th}>{tr('colName')}</th>
              <th scope="col" style={th}>{tr('colPrefix')}</th>
              <th scope="col" style={th}>{tr('adminColScopes')}</th>
              <th scope="col" style={th}>{tr('colLastUsed')}</th>
              <th scope="col" style={th}>{tr('adminColExpires')}</th>
              <th scope="col" style={th}>{tr('adminColCreated')}</th>
              <th scope="col" style={th}>{tr('colStatus')}</th>
              <th scope="col" style={th}><span style={srOnly}>{tr('colActions')}</span></th>
            </tr></thead>
            <tbody>{visible.map((k) => (
              <tr key={k.id}>
                <td style={td}>{k.name}</td>
                <td style={{ ...td, direction: 'ltr' }} dir="ltr"><code>{k.prefix}…</code></td>
                <td style={{ ...td, maxWidth: 220 }}>
                  <span dir="ltr" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{k.scopes.join(', ')}</span>
                </td>
                <td style={td}>{k.lastUsedAt ? dateTime(k.lastUsedAt) : tr('dash')}</td>
                <td style={td}>{k.expiresAt ? dateTime(k.expiresAt) : tr('dash')}</td>
                <td style={td}>{dateTime(k.createdAt)}</td>
                <td style={{ ...td, color: k.revokedAt || expired(k) ? 'var(--danger-fg)' : 'var(--accent)' }}>
                  {k.revokedAt ? tr('revokedState') : expired(k) ? expiredLabel : tr('enabled')}
                </td>
                <td style={td}>{writable && !k.revokedAt && !expired(k) && <button type="button" style={btnGhost} disabled={busy === k.id} onClick={() => void revokeApiKey(k)}>{tr('revokeAction')}</button>}</td>
              </tr>
            ))}</tbody>
          </table>
          </div>
          )}
        </AdminSection>
      )}
    </AdminGate>
  );
}
