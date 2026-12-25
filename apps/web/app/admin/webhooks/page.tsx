'use client';

/**
 * /admin/webhooks — endpoints and their dead-letter queue.
 * Reads only `/admin/webhooks` and `/admin/webhooks/deliveries/dead`.
 */
import { useEffect, useState } from 'react';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, EmptyState, btn, btnGhost, input, msgStyle, muted, srOnly, table, td, th } from '../admin-ui';
import type { DeliveryRow, WebhookRow } from '../types';

export default function WebhooksPage() {
  const { t: tr, num } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const allowed = canRead('webhooks');
  const hooks = useResource<{ webhooks?: WebhookRow[] }>(allowed ? '/admin/webhooks' : null);
  const dead = useResource<{ deliveries?: DeliveryRow[] }>(allowed ? '/admin/webhooks/deliveries/dead?limit=20' : null);
  const webhooks = hooks.data?.webhooks ?? [];
  const deadDeliveries = dead.data?.deliveries ?? [];
  const writable = canWrite('webhooks');

  const [editHookId, setEditHookId] = useState('');
  const [webhookEvents, setWebhookEvents] = useState<Record<string, string>>({});
  const [rotatedSecret, setRotatedSecret] = useState('');
  useEffect(() => {
    if (!rotatedSecret) return;
    const timer = window.setTimeout(() => setRotatedSecret(''), 60_000);
    return () => window.clearTimeout(timer);
  }, [rotatedSecret]);

  function reload() {
    hooks.retry();
    dead.retry();
  }

  async function createWebhook(url: string, secret: string, events: string) {
    setBusy('create');
    setMsg('');
    const out = await adminRequest('/admin/webhooks', {
      method: 'POST',
      body: { url, secret, events: events.split(',').map((s) => s.trim()).filter(Boolean) },
    });
    setBusy('');
    setMsg(out.ok ? tr('msgWebhookCreated') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    reload();
  }

  async function testWebhook(id: string) {
    setBusy(id);
    // A failed delivery is still HTTP 200: { ok: false, status, error }.
    const out = await adminRequest<{ ok?: boolean; status?: number; error?: string }>(`/admin/webhooks/${id}/test`, { method: 'POST' });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'));
    } else if (out.data?.ok === false) {
      setMsg(out.data.error ?? tr('msgWebhookTestFail', { status: out.data.status ?? tr('dash') }));
    } else {
      setMsg(tr('msgWebhookTestOk', { status: out.data?.status ?? tr('dash') }));
    }
    reload();
  }

  async function deleteWebhook(hook: WebhookRow) {
    if (!window.confirm(tr('confirmDeleteWebhook', { url: hook.url }))) return;
    setMsg('');
    const out = await adminRequest(`/admin/webhooks/${hook.id}`, { method: 'DELETE' });
    setMsg(out.ok ? tr('msgWebhookDeleted') : (out.error ?? tr('error')));
    reload();
  }

  /**
   * Rotate the signing secret. Keep the one-time value out of the shared route
   * message, and discard it when the operator is done or after one minute.
   */
  async function rotateWebhookSecret(id: string) {
    if (!window.confirm(tr('confirmRotateSecret'))) return;
    setRotatedSecret('');
    setBusy(id);
    const out = await adminRequest<{ secret?: string }>(`/admin/webhooks/${id}/rotate-secret`, { method: 'POST' });
    setBusy('');
    if (out.ok) {
      setRotatedSecret(out.data?.secret ?? '');
      setMsg('');
    } else {
      setMsg(out.error ?? tr('error'));
    }
    reload();
  }

  async function saveWebhookEvents(id: string, eventsCsv: string) {
    const events = eventsCsv.split(',').map((s) => s.trim()).filter(Boolean);
    setBusy(id);
    const out = await adminRequest(`/admin/webhooks/${id}`, { method: 'PATCH', body: { events } });
    setBusy('');
    setMsg(out.ok ? tr('msgWebhookUpdated') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      // Drop the draft and close the editor — a stale CSV edits the wrong row.
      setWebhookEvents((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setEditHookId('');
    }
    reload();
  }

  async function retryDelivery(id: string) {
    setBusy(id);
    // Same envelope as /test: HTTP 200 can still mean a failed delivery.
    const out = await adminRequest<{ ok?: boolean; status?: number; error?: string }>(`/admin/webhooks/deliveries/${id}/retry`, { method: 'POST' });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'));
    } else if (out.data?.ok === false) {
      setMsg(out.data.error ?? tr('msgRetryAgainFailed', { status: out.data.status ?? tr('dash') }));
    } else {
      setMsg(tr('msgRetryAgainOk', { status: out.data?.status ?? tr('dash') }));
    }
    reload();
  }

  async function retryDueDeliveries() {
    // This can enqueue more than the visible 20-row DLQ sample; make the bulk
    // action explicit and report the server's actual retry count afterwards.
    if (!window.confirm(`${tr('retryAllDue')}: ${num(deadDeliveries.length)}`)) return;
    const out = await adminRequest<{ retried?: number }>('/admin/webhooks/deliveries/retry-due', { method: 'POST' });
    setMsg(out.ok && typeof out.data?.retried === 'number'
      ? tr('msgRetriedDue', { n: num(out.data.retried) })
      : (out.error ?? tr('error')));
    reload();
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={hooks.status} hasData={hooks.data !== null} />
      <ResourceMessage status={hooks.status} error={hooks.error} retry={hooks.retry} />
      <ResourceMessage status={dead.status} error={dead.error} retry={dead.retry} />
      {hooks.data !== null && (
        <AdminSection title={tr('webhooksTitle')}>
          <p style={{ ...muted, marginTop: 0 }}>{tr('webhooksDesc')}</p>
          {rotatedSecret && (
            <div role="status" style={{ ...msgStyle, display: 'flex', gap: 10, alignItems: 'center', marginBottom: 10 }}>
              <span style={{ direction: 'ltr', wordBreak: 'break-all', flex: 1 }}>{tr('webhookSecretRotated', { secret: rotatedSecret })}</span>
              <button type="button" style={btnGhost} onClick={() => setRotatedSecret('')}>{tr('close')}</button>
            </div>
          )}
          {writable && (
            <form onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              void createWebhook(String(fd.get('url') ?? ''), String(fd.get('secret') ?? ''), String(fd.get('events') ?? ''));
            }} className="adm-form-row">
              <input name="url" aria-label={tr('colUrl')} placeholder="https://example.com/hook" dir="ltr" style={input} required />
              <input name="secret" aria-label={tr('secretPlaceholder')} placeholder={tr('secretPlaceholder')} dir="ltr" style={{ ...input, flex: '0 1 180px' }} />
              <input name="events" aria-label={tr('eventsPlaceholder')} placeholder={tr('eventsPlaceholder')} defaultValue="ingest.completed,download.fulfilled" dir="ltr" style={{ ...input, flex: '1 1 260px' }} />
              <button style={btn} disabled={busy === 'create'}>{busy === 'create' ? '…' : tr('add')}</button>
            </form>
          )}
          {webhooks.length === 0 ? <EmptyState title={tr('noResults')} /> : (
                    <div className="adm-table-wrap">
<table style={table} aria-labelledby="webhooks-caption">
            <caption id="webhooks-caption" style={srOnly}>{tr('webhooksTitle')}</caption>
            <thead><tr>
              <th scope="col" style={th}>{tr('colUrl')}</th>
              <th scope="col" style={th}>{tr('colLastStatus')}</th>
              <th scope="col" style={th}></th>
            </tr></thead>
            <tbody>{webhooks.map((w) => (
              <tr key={w.id}>
                <td style={{ ...td, direction: 'ltr' }} dir="ltr"><code>{w.url}</code></td>
                <td style={{ ...td, color: w.lastStatus && w.lastStatus >= 200 && w.lastStatus < 300 ? 'var(--accent)' : 'var(--danger-fg)' }}>
                  {w.lastStatus === null ? tr('notSent') : num(w.lastStatus)}
                </td>
                <td style={td}>
                  {writable && <button style={btnGhost} disabled={busy === w.id} onClick={() => void testWebhook(w.id)}>{busy === w.id ? '…' : tr('testAction')}</button>}{' '}
                  {writable && <button style={btnGhost} disabled={busy === w.id} onClick={() => void rotateWebhookSecret(w.id)}>{tr('rotateSecretAction')}</button>}{' '}
                  {writable && <button style={btnGhost} onClick={() => setEditHookId(w.id)}>{tr('edit')}</button>}{' '}
                  {writable && <button style={btnGhost} onClick={() => void deleteWebhook(w)}>{tr('deleteAction')}</button>}
                  {writable && editHookId === w.id && (() => {
                    const shownEvents = webhookEvents[w.id] ?? w.events.join(',');
                    const changed = shownEvents !== w.events.join(',');
                    return (
                      <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', marginInlineStart: 8 }}>
                        <input
                          value={shownEvents}
                          onChange={(e) => setWebhookEvents({ ...webhookEvents, [w.id]: e.target.value })}
                          placeholder={tr('eventsPlaceholder')}
                          dir="ltr"
                          style={{ ...input, width: 240 }}
                        />
                        <button style={btnGhost} disabled={busy === w.id || !changed} onClick={() => void saveWebhookEvents(w.id, shownEvents)}>
                          {busy === w.id ? '…' : tr('runAction')}
                        </button>
                      </span>
                    );
                  })()}
                </td>
              </tr>
            ))}</tbody>
          </table>
          </div>
          )}

          <div style={{ marginTop: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
              <b>{tr('dlqTitle', { n: num(deadDeliveries.length) })}</b>
              {writable && <button style={btnGhost} disabled={deadDeliveries.length === 0} onClick={() => void retryDueDeliveries()}>{tr('retryAllDue')}</button>}
            </div>
            {deadDeliveries.length === 0 ? <EmptyState title={tr('noDeadDeliveries')} /> : (
                        <div className="adm-table-wrap">
<table style={table} aria-labelledby="dlq-caption">
              <caption id="dlq-caption" style={srOnly}>{tr('dlqTitle', { n: num(deadDeliveries.length) })}</caption>
              <thead><tr>
                <th scope="col" style={th}>{tr('colEvent')}</th>
                <th scope="col" style={th}>{tr('colUrl')}</th>
                <th scope="col" style={th}>{tr('colAttempts')}</th>
                <th scope="col" style={th}>{tr('colError')}</th>
                <th scope="col" style={th}></th>
              </tr></thead>
              <tbody>{deadDeliveries.map((d) => (
                <tr key={d.id}>
                  <td style={{ ...td, direction: 'ltr' }} dir="ltr"><code>{d.event}</code></td>
                  <td style={{ ...td, direction: 'ltr' }} dir="ltr">{d.webhook?.url ?? tr('dash')}</td>
                  <td style={td}>{num(d.attempts)}</td>
                  <td style={td}>{d.error ?? tr('dash')}</td>
                  <td style={td}>{writable && <button style={btnGhost} disabled={busy === d.id} onClick={() => void retryDelivery(d.id)}>{busy === d.id ? '…' : tr('retryAction')}</button>}</td>
                </tr>
              ))}</tbody>
            </table>
            </div>
            )}
          </div>
        </AdminSection>
      )}
    </AdminGate>
  );
}
