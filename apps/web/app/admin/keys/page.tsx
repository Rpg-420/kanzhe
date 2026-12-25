'use client';

/**
 * /admin/keys — API keys: create (the secret is shown once) and revoke.
 * Reads only `/admin/api-keys`.
 */
import { useEffect, useState } from 'react';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, EmptyState, btn, btnGhost, input, msgStyle, muted, srOnly, table, td, th } from '../admin-ui';
import type { ApiKeyRow } from '../types';

export default function KeysPage() {
  const { t: tr, dateTime } = useLocale();
  const { canRead, canWrite, setMsg, busy, setBusy } = useAdmin();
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

  async function createApiKey(name: string, scopes: string) {
    if (busy === 'create') return;
    setBusy('create');
    setMsg('');
    const out = await adminRequest<{ apiKey?: string }>('/admin/api-keys', {
      method: 'POST',
      body: { name, scopes: scopes.split(',').map((s) => s.trim()).filter(Boolean) },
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

  async function revokeApiKey(key: ApiKeyRow) {
    if (!window.confirm(tr('confirmRevokeKey', { name: key.name }))) return;
    setBusy(key.id);
    setMsg('');
    const out = await adminRequest(`/admin/api-keys/${key.id}`, { method: 'DELETE' });
    setBusy('');
    // This used to report success unconditionally: an admin saw "key revoked"
    // while the key was still live.
    setMsg(out.ok ? tr('msgKeyRevoked') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection title={tr('keysTitle')}>
          <p style={{ ...muted, marginTop: 0 }}>{tr('keysDesc')}</p>
          {newKey && (
            <div role="status" style={{ ...msgStyle, display: 'flex', gap: 10, alignItems: 'center' }}>
              <code style={{ direction: 'ltr', wordBreak: 'break-all', flex: 1 }}>{newKey}</code>
              <button type="button" style={btnGhost} onClick={() => setNewKey('')}>{tr('close')}</button>
            </div>
          )}
          {writable && (
            <form onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const fd = new FormData(form);
              void createApiKey(String(fd.get('name') ?? ''), String(fd.get('scopes') ?? 'tracks:read'))
                .then((ok) => { if (ok) form.reset(); });
            }} className="adm-form-row" style={{ marginTop: 10 }}>
              <input name="name" aria-label={tr('keyNamePlaceholder')} placeholder={tr('keyNamePlaceholder')} style={input} required />
              <input name="scopes" list="jm-key-scopes" aria-label={tr('scopesPlaceholder')} placeholder={tr('scopesPlaceholder')} defaultValue="tracks:read" dir="ltr" style={{ ...input, flex: '0 1 200px' }} />
              <datalist id="jm-key-scopes">
                <option value="tracks:read" />
                <option value="tracks:write" />
                <option value="personal:read" />
                <option value="personal:write" />
                <option value="keys:read" />
                <option value="webhooks:read" />
              </datalist>
              <button style={btn} disabled={busy === 'create'} data-busy={busy === 'create'}>{tr('createKey')}</button>
            </form>
          )}
          {keys.length === 0 ? <EmptyState title={tr('noResults')} /> : (
                    <div className="adm-table-wrap">
<table style={table} aria-labelledby="keys-caption">
            <caption id="keys-caption" style={srOnly}>{tr('keysTitle')}</caption>
            <thead><tr>
              <th scope="col" style={th}>{tr('colName')}</th>
              <th scope="col" style={th}>{tr('colPrefix')}</th>
              <th scope="col" style={th}>{tr('colLastUsed')}</th>
              <th scope="col" style={th}>{tr('colStatus')}</th>
              <th scope="col" style={th}></th>
            </tr></thead>
            <tbody>{keys.map((k) => (
              <tr key={k.id}>
                <td style={td}>{k.name}</td>
                <td style={{ ...td, direction: 'ltr' }} dir="ltr"><code>{k.prefix}…</code></td>
                <td style={td}>{k.lastUsedAt ? dateTime(k.lastUsedAt) : tr('dash')}</td>
                <td style={{ ...td, color: k.revokedAt || expired(k) ? 'var(--danger-fg)' : 'var(--accent)' }}>
                  {k.revokedAt ? tr('revokedState') : expired(k) ? expiredLabel : tr('enabled')}
                </td>
                <td style={td}>{writable && !k.revokedAt && !expired(k) && <button style={btnGhost} disabled={busy === k.id} onClick={() => void revokeApiKey(k)}>{tr('revokeAction')}</button>}</td>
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
