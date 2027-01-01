'use client';

/**
 * Settings sections for maintenance mode and the config cache purge. Split out
 * so the main settings screen stays readable; both endpoints are config-gated
 * (`config:read` / `config:write`) like everything else on /admin/settings.
 */
import { useEffect, useRef, useState } from 'react';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminSection, Badge, btn, btnGhost, input, muted } from '../admin-ui';

interface MaintenancePayload {
  state: {
    active: boolean;
    mode: 'readonly' | 'full';
    until: string | null;
    message: string;
  };
  config: {
    mode: 'off' | 'readonly' | 'full';
    from: string | null;
    until: string | null;
    message: string;
  };
}

/** ISO timestamp → the `YYYY-MM-DDTHH:mm` value a datetime-local input wants. */
function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const box: React.CSSProperties = {
  ...input,
  border: '1px solid color-mix(in srgb, var(--fg) 22%, transparent)',
  background: 'color-mix(in srgb, var(--fg) 6%, transparent)',
  borderRadius: 10,
  padding: '9px 11px',
};

export function MaintenanceCacheSections() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, setMsg } = useAdmin();
  const allowed = canRead('config');
  const writable = canWrite('config');
  const res = useResource<MaintenancePayload>(allowed ? '/admin/maintenance' : null);
  const [mode, setMode] = useState<'off' | 'readonly' | 'full'>('off');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  // Hydrate from the server while the form is clean, so a reload (or another
  // admin's save) is reflected instead of freezing the first payload.
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (!res.data?.config || dirtyRef.current) return;
    const c = res.data.config;
    setMode(c.mode);
    setFrom(toLocalInput(c.from));
    setUntil(toLocalInput(c.until));
    setMessage(c.message);
  }, [res.data]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    // Never post defaults over a window that has not loaded yet.
    if (!writable || busy || !res.data?.config) return;
    if (mode !== 'off' && !until) {
      setMsg(tr('adminMaintenanceUntilRequired'), 'error');
      return;
    }
    setBusy('maintenance');
    setMsg('');
    const out = await adminRequest<MaintenancePayload>('/admin/maintenance', {
      method: 'POST',
      body: {
        mode,
        from: from ? new Date(from).toISOString() : '',
        until: until ? new Date(until).toISOString() : '',
        message,
      },
    });
    setBusy('');
    setMsg(out.ok ? tr('adminMaintenanceSaved') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      dirtyRef.current = false;
      res.retry();
    }
  }

  async function purgeCache() {
    if (!writable || busy) return;
    setBusy('cache');
    setMsg('');
    const out = await adminRequest<{ cleared?: number }>('/admin/cache/purge', { method: 'POST' });
    setBusy('');
    setMsg(
      out.ok ? tr('adminCachePurged', { n: num(out.data?.cleared ?? 0) }) : (out.error ?? tr('error')),
      out.ok ? 'ok' : 'error',
    );
  }

  const state = res.data?.state;

  return (
    <>
      <AdminSection title={tr('adminMaintenanceTitle')}>
        <p style={{ ...muted, marginTop: 0 }}>{tr('adminMaintenanceHint')}</p>
        <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
        {state && (
          <div className="adm-inline" style={{ gap: 8, marginBottom: 12 }}>
            {state.active ? (
              <Badge tone="bad">{tr('adminMaintenanceActive')}</Badge>
            ) : (
              <Badge tone="ok">{tr('adminMaintenanceInactive')}</Badge>
            )}
            {state.active && state.until && <span style={muted}>{tr('adminMaintenanceUntil')}: {dateTime(state.until)}</span>}
            {state.active && (
              <Badge tone={state.mode === 'full' ? 'bad' : 'warn'}>
                {state.mode === 'full' ? tr('adminMaintenanceFull') : tr('adminMaintenanceReadonly')}
              </Badge>
            )}
          </div>
        )}
        {state?.active && state.message && (
          <p style={{ ...muted, marginTop: -4 }}>{tr('adminMaintenanceMessage')}: {state.message}</p>
        )}
        <form onSubmit={(e) => void save(e)} onChange={() => { dirtyRef.current = true; }} style={{ display: 'grid', gap: 12 }}>
          <div className="adm-form-row">
            <label className="adm-field">
              <span style={muted}>{tr('adminMaintenanceMode')}</span>
              <select name="maintenanceMode" style={box} value={mode} onChange={(e) => setMode(e.target.value as 'off' | 'readonly' | 'full')} disabled={!writable}>
                <option value="off">{tr('adminMaintenanceOff')}</option>
                <option value="readonly">{tr('adminMaintenanceReadonly')}</option>
                <option value="full">{tr('adminMaintenanceFull')}</option>
              </select>
            </label>
            <label className="adm-field">
              <span style={muted}>{tr('adminMaintenanceUntil')}</span>
              <input name="maintenanceUntil" type="datetime-local" style={box} dir="ltr" value={until} onChange={(e) => setUntil(e.target.value)} disabled={!writable || mode === 'off'} />
            </label>
          </div>
          <div className="adm-form-row">
            <label className="adm-field">
              <span style={muted}>{tr('adminMaintenanceFrom')}</span>
              <input name="maintenanceFrom" type="datetime-local" style={box} dir="ltr" value={from} onChange={(e) => setFrom(e.target.value)} disabled={!writable || mode === 'off'} />
            </label>
            <label className="adm-field">
              <span style={muted}>{tr('adminMaintenanceMessage')}</span>
              <input name="maintenanceMessage" style={box} value={message} onChange={(e) => setMessage(e.target.value)} placeholder={tr('adminMaintenanceMessagePh')} maxLength={500} disabled={!writable} />
            </label>
          </div>
          {writable && (
            <div>
              <button type="submit" style={btn} disabled={busy === 'maintenance' || !res.data?.config}>
                {tr('adminMaintenanceSave')}
              </button>
            </div>
          )}
        </form>
      </AdminSection>

      <AdminSection title={tr('adminCacheTitle')}>
        <p style={{ ...muted, marginTop: 0 }}>{tr('adminCacheHint')}</p>
        {writable && (
          <button type="button" style={btnGhost} onClick={() => void purgeCache()} disabled={busy === 'cache'}>
            {tr('adminCachePurge')}
          </button>
        )}
      </AdminSection>
    </>
  );
}