'use client';

/**
 * /admin/webhooks — endpoints, their delivery history and the dead-letter queue.
 * Reads `/admin/webhooks`, `/admin/webhooks/deliveries/dead` and (for the row
 * whose history is open) `/admin/webhooks/:id/deliveries`.
 */
import { useEffect, useState } from 'react';
import type { MessageKey } from '@kanzhe/core';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, EmptyState, btn, btnGhost, input, msgStyle, muted, srOnly, table, td, th } from '../admin-ui';
import type { DeliveryRow, WebhookRow } from '../types';

export default function WebhooksPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('webhooks');
  const hooks = useResource<{ webhooks?: WebhookRow[]; events?: string[]; failedDeliveries?: number }>(allowed ? '/admin/webhooks' : null);
  const dead = useResource<{ deliveries?: DeliveryRow[] }>(allowed ? '/admin/webhooks/deliveries/dead?limit=20' : null);
  const webhooks = hooks.data?.webhooks ?? [];
  const knownEvents = hooks.data?.events ?? [];
  const deadDeliveries = dead.data?.deliveries ?? [];
  // The list is a 20-row sample; the API's count is the real DLQ size.
  const deadTotal = hooks.data?.failedDeliveries ?? deadDeliveries.length;
  const writable = canWrite('webhooks');

  const [editHookId, setEditHookId] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editEvents, setEditEvents] = useState<string[]>([]);
  const [editSecret, setEditSecret] = useState('');
  const [newEvents, setNewEvents] = useState<string[]>(['ingest.completed', 'download.fulfilled']);
  const [createKey, setCreateKey] = useState(0);
  const [historyHook, setHistoryHook] = useState<WebhookRow | null>(null);
  const history = useResource<{ deliveries?: DeliveryRow[]; maxAttempts?: number }>(
    allowed && historyHook ? `/admin/webhooks/${historyHook.id}/deliveries?limit=50` : null,
  );
  const [rotatedSecret, setRotatedSecret] = useState('');
  useEffect(() => {
    if (!rotatedSecret) return;
    const timer = window.setTimeout(() => setRotatedSecret(''), 60_000);
    return () => window.clearTimeout(timer);
  }, [rotatedSecret]);

  function reload() {
    hooks.retry();
    dead.retry();
    if (historyHook) history.retry();
  }

  function openEditor(hook: WebhookRow) {
    setEditHookId(hook.id);
    setEditUrl(hook.url);
    setEditEvents(hook.events);
    setEditSecret('');
  }

  function closeEditor() {
    setEditHookId('');
    setEditSecret('');
  }

  async function createWebhook(url: string, secret: string, events: string[]) {
    setBusy('create');
    setMsg('');
    const out = await adminRequest('/admin/webhooks', {
      method: 'POST',
      body: { url, secret, events },
    });
    setBusy('');
    setMsg(out.ok ? tr('msgWebhookCreated') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      // Clear the uncontrolled form so a double click cannot create the same
      // hook twice.
      setNewEvents(['ingest.completed', 'download.fulfilled']);
      setCreateKey((k) => k + 1);
    }
    reload();
  }

  async function testWebhook(id: string) {
    setBusy(id);
    // A failed delivery is still HTTP 200: { ok: false, status, error }.
    const out = await adminRequest<{ ok?: boolean; status?: number; error?: string }>(`/admin/webhooks/${id}/test`, { method: 'POST' });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'), 'error');
    } else if (out.data?.ok === false) {
      setMsg(out.data.error ?? tr('msgWebhookTestFail', { status: out.data.status ?? tr('dash') }), 'error');
    } else {
      setMsg(tr('msgWebhookTestOk', { status: out.data?.status ?? tr('dash') }), 'ok');
    }
    reload();
  }

  async function deleteWebhook(hook: WebhookRow) {
    if (!(await confirm(tr('confirmDeleteWebhook', { url: hook.url })))) return;
    setMsg('');
    const out = await adminRequest(`/admin/webhooks/${hook.id}`, { method: 'DELETE' });
    setMsg(out.ok ? tr('msgWebhookDeleted') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      if (editHookId === hook.id) closeEditor();
      if (historyHook?.id === hook.id) setHistoryHook(null);
    }
    reload();
  }

  /**
   * Rotate the signing secret. Keep the one-time value out of the shared route
   * message, and discard it when the operator is done or after one minute.
   */
  async function rotateWebhookSecret(id: string) {
    if (!(await confirm(tr('confirmRotateSecret')))) return;
    setRotatedSecret('');
    setBusy(id);
    const out = await adminRequest<{ secret?: string }>(`/admin/webhooks/${id}/rotate-secret`, { method: 'POST' });
    setBusy('');
    if (out.ok) {
      setRotatedSecret(out.data?.secret ?? '');
      setMsg('');
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
    reload();
  }

  async function saveWebhook(id: string) {
    const events = editEvents;
    const body: { url?: string; events: string[]; secret?: string } = { url: editUrl.trim(), events };
    if (editSecret.trim()) body.secret = editSecret.trim();
    setBusy(id);
    const out = await adminRequest(`/admin/webhooks/${id}`, { method: 'PATCH', body });
    setBusy('');
    setMsg(out.ok ? tr('msgWebhookUpdated') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      // Drop the draft and close the editor — a stale CSV edits the wrong row.
      closeEditor();
    }
    reload();
  }

  async function retryDelivery(id: string) {
    setBusy(id);
    // Same envelope as /test: HTTP 200 can still mean a failed delivery.
    const out = await adminRequest<{ ok?: boolean; status?: number; error?: string }>(`/admin/webhooks/deliveries/${id}/retry`, { method: 'POST' });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'), 'error');
    } else if (out.data?.ok === false) {
      setMsg(out.data.error ?? tr('msgRetryAgainFailed', { status: out.data.status ?? tr('dash') }), 'error');
    } else {
      setMsg(tr('msgRetryAgainOk', { status: out.data?.status ?? tr('dash') }), 'ok');
    }
    reload();
  }

  async function retryDueDeliveries() {
    // This re-arms the whole dead-letter queue (not just the visible sample)
    // and retries one round; make that explicit and report the real count.
    if (!(await confirm(`${tr('retryAllDue')}: ${num(deadTotal)}`))) return;
    setBusy('retry-dead');
    const out = await adminRequest<{ retried?: number }>('/admin/webhooks/deliveries/retry-dead', { method: 'POST' });
    setBusy('');
    setMsg(
      out.ok && typeof out.data?.retried === 'number'
        ? tr('msgRetriedDue', { n: num(out.data.retried) })
        : (out.error ?? tr('error')),
      out.ok ? 'ok' : 'error',
    );
    reload();
  }

  const historyDeliveries = history.data?.deliveries ?? [];

  return (
    <AdminGate allow={allowed}>
      {dialog}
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
            <form key={createKey} onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              void createWebhook(String(fd.get('url') ?? ''), String(fd.get('secret') ?? ''), newEvents);
            }} className="adm-form-row" style={{ alignItems: 'flex-start' }}>
              <input name="url" aria-label={tr('colUrl')} placeholder="https://example.com/hook" dir="ltr" style={input} required />
              <input name="secret" type="password" autoComplete="new-password" aria-label={tr('secretPlaceholder')} placeholder={tr('secretPlaceholder')} dir="ltr" style={{ ...input, flex: '0 1 180px' }} />
              <button style={btn} disabled={busy === 'create' || newEvents.length === 0}>{busy === 'create' ? '…' : tr('add')}</button>
              <div style={{ flexBasis: '100%' }}>
                <EventChoices events={knownEvents} selected={newEvents} onChange={setNewEvents} tr={tr} idPrefix="new-" />
              </div>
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
                <tbody>
                  {webhooks.map((w) => (
                    <WebhookRowItem
                      key={w.id}
                      w={w}
                      tr={tr}
                      num={num}
                      writable={writable}
                      busy={busy}
                      editing={editHookId === w.id}
                      editUrl={editUrl}
                      editEvents={editEvents}
                      knownEvents={knownEvents}
                      editSecret={editSecret}
                      onEditUrl={setEditUrl}
                      onEditEvents={setEditEvents}
                      onEditSecret={setEditSecret}
                      onOpenEditor={() => openEditor(w)}
                      onCloseEditor={closeEditor}
                      onSave={() => void saveWebhook(w.id)}
                      onTest={() => void testWebhook(w.id)}
                      onRotate={() => void rotateWebhookSecret(w.id)}
                      onDelete={() => void deleteWebhook(w)}
                      onHistory={() => setHistoryHook(w)}
                      historyOpen={historyHook?.id === w.id}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {historyHook && (
            <div style={{ marginTop: 16 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
                <b>{tr('webhookHistoryTitle', { url: historyHook.url })}</b>
                <button type="button" style={btnGhost} onClick={() => setHistoryHook(null)}>{tr('close')}</button>
              </div>
              <AdminLoading status={history.status} hasData={history.data !== null} />
              <ResourceMessage status={history.status} error={history.error} retry={history.retry} />
              {history.data !== null && (
                historyDeliveries.length === 0 ? <EmptyState title={tr('webhookHistoryEmpty')} /> : (
                  <div className="adm-table-wrap">
                    <table style={table} aria-labelledby="wh-history-caption">
                      <caption id="wh-history-caption" style={srOnly}>{tr('webhookHistoryTitle', { url: historyHook.url })}</caption>
                      <thead><tr>
                        <th scope="col" style={th}>{tr('colEvent')}</th>
                        <th scope="col" style={th}>{tr('colStatus')}</th>
                        <th scope="col" style={th}>{tr('colResponse')}</th>
                        <th scope="col" style={th}>{tr('colAttempts')}</th>
                        <th scope="col" style={th}>{tr('colError')}</th>
                        <th scope="col" style={th}>{tr('colTime')}</th>
                      </tr></thead>
                      <tbody>
                        {historyDeliveries.map((d) => (
                          <tr key={d.id}>
                            <td style={{ ...td, direction: 'ltr' }} dir="ltr"><code>{d.event}</code></td>
                            <td style={td}>{deliveryStatusLabel(tr, d.status)}</td>
                            <td style={td}>{d.responseStatus === null ? tr('dash') : num(d.responseStatus)}</td>
                            <td style={td}>{num(d.attempts)}</td>
                            <td style={td}>{d.error ?? tr('dash')}</td>
                            <td style={{ ...td, whiteSpace: 'nowrap' }}>{dateTime(d.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}
            </div>
          )}

          <div style={{ marginTop: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
              <b>{tr('dlqTitle', { n: num(deadTotal) })}</b>
              {writable && <button style={btnGhost} disabled={deadTotal === 0 || busy === 'retry-dead'} onClick={() => void retryDueDeliveries()}>{tr('retryAllDue')}</button>}
            </div>
            {deadDeliveries.length === 0 ? <EmptyState title={tr('noDeadDeliveries')} /> : (
              <div className="adm-table-wrap">
                <table style={table} aria-labelledby="dlq-caption">
                  <caption id="dlq-caption" style={srOnly}>{tr('dlqTitle', { n: num(deadTotal) })}</caption>
                  <thead><tr>
                    <th scope="col" style={th}>{tr('colEvent')}</th>
                    <th scope="col" style={th}>{tr('colUrl')}</th>
                    <th scope="col" style={th}>{tr('colAttempts')}</th>
                    <th scope="col" style={th}>{tr('colTime')}</th>
                    <th scope="col" style={th}>{tr('colError')}</th>
                    <th scope="col" style={th}></th>
                  </tr></thead>
                  <tbody>{deadDeliveries.map((d) => (
                    <tr key={d.id}>
                      <td style={{ ...td, direction: 'ltr' }} dir="ltr"><code>{d.event}</code></td>
                      <td style={{ ...td, direction: 'ltr' }} dir="ltr">{d.webhook?.url ?? tr('dash')}</td>
                      <td style={td}>{num(d.attempts)}</td>
                      <td style={{ ...td, whiteSpace: 'nowrap' }}>{dateTime(d.createdAt)}</td>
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

/** PENDING/SUCCESS/FAILED are API codes; never render them raw on a Persian screen. */
function deliveryStatusLabel(tr: (key: MessageKey) => string, status: string): string {
  if (status === 'SUCCESS') return tr('webhookStatusSuccess');
  if (status === 'FAILED') return tr('webhookStatusFailed');
  if (status === 'PENDING') return tr('webhookStatusPending');
  return status;
}

/** One checkbox per event the API knows; unknown CSV values cannot be typed in. */
function EventChoices({ events, selected, onChange, tr, idPrefix }: {
  events: string[];
  selected: string[];
  onChange: (next: string[]) => void;
  tr: (key: MessageKey) => string;
  idPrefix: string;
}) {
  const options = Array.from(new Set([...events, ...selected]));
  return (
    <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexWrap: 'wrap', gap: '0 14px', alignItems: 'center' }}>
      <legend style={{ ...muted, fontSize: 12, padding: 0, marginBottom: 2 }}>{tr('webhookEventsLegend')}</legend>
      {options.map((ev) => (
        <label key={ev} className="adm-inline" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer', minHeight: 44 }}>
          <input
            type="checkbox"
            name={idPrefix + ev}
            checked={selected.includes(ev)}
            onChange={(e) => onChange(e.target.checked ? [...selected, ev] : selected.filter((x) => x !== ev))}
          />
          <code dir="ltr">{ev}</code>
        </label>
      ))}
    </fieldset>
  );
}

interface WebhookRowItemProps {
  w: WebhookRow;
  tr: (key: MessageKey, params?: Record<string, string | number>) => string;
  num: (value: number) => string;
  writable: boolean;
  busy: string;
  editing: boolean;
  editUrl: string;
  editEvents: string[];
  knownEvents: string[];
  editSecret: string;
  historyOpen: boolean;
  onEditUrl: (value: string) => void;
  onEditEvents: (value: string[]) => void;
  onEditSecret: (value: string) => void;
  onOpenEditor: () => void;
  onCloseEditor: () => void;
  onSave: () => void;
  onTest: () => void;
  onRotate: () => void;
  onDelete: () => void;
  onHistory: () => void;
}

function WebhookRowItem({
  w, tr, num, writable, busy, editing, editUrl, editEvents, knownEvents, editSecret, historyOpen,
  onEditUrl, onEditEvents, onEditSecret, onOpenEditor, onCloseEditor, onSave, onTest, onRotate, onDelete, onHistory,
}: WebhookRowItemProps) {
  const lastOk = w.lastStatus !== null && w.lastStatus >= 200 && w.lastStatus < 300;
  const disabled = busy === w.id;
  return (
    <>
      <tr>
        <td style={{ ...td, direction: 'ltr' }} dir="ltr">
          <code>{w.url}</code>
          <div style={{ ...muted, direction: 'ltr', fontSize: 11.5, marginTop: 2 }} dir="ltr">{w.events.join(', ')}</div>
        </td>
        <td style={{ ...td, color: w.lastStatus === null ? 'var(--muted)' : lastOk ? 'var(--accent)' : 'var(--danger-fg)' }}>
          {w.lastStatus === null ? tr('notSent') : num(w.lastStatus)}
        </td>
        <td style={{ ...td, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button type="button" style={btnGhost} onClick={onHistory} aria-expanded={historyOpen}>
            {tr('webhookHistoryAction')}
          </button>
          {writable && <button type="button" style={btnGhost} disabled={disabled} onClick={onTest}>{disabled ? '…' : tr('testAction')}</button>}
          {writable && <button type="button" style={btnGhost} disabled={disabled} onClick={onRotate}>{tr('rotateSecretAction')}</button>}
          {writable && <button type="button" style={btnGhost} onClick={editing ? onCloseEditor : onOpenEditor}>{editing ? tr('close') : tr('edit')}</button>}
          {writable && <button type="button" style={btnGhost} onClick={onDelete}>{tr('deleteAction')}</button>}
        </td>
      </tr>
      {editing && writable && (
        <tr>
          <td colSpan={3} style={td}>
            <p style={{ ...muted, marginTop: 0, marginBottom: 8 }}>{tr('webhookEditHint')}</p>
            <div className="adm-form-row">
              <input
                value={editUrl}
                onChange={(e) => onEditUrl(e.target.value)}
                aria-label={tr('colUrl')}
                placeholder="https://example.com/hook"
                dir="ltr"
                style={input}
              />
              <input
                name="editSecret"
                type="password"
                value={editSecret}
                onChange={(e) => onEditSecret(e.target.value)}
                aria-label={tr('webhookSecretNew')}
                placeholder={tr('webhookSecretNew')}
                dir="ltr"
                autoComplete="new-password"
                style={{ ...input, flex: '0 1 200px' }}
              />
              <button type="button" style={btn} disabled={disabled || editEvents.length === 0} onClick={onSave}>
                {disabled ? '…' : tr('save')}
              </button>
            </div>
            <EventChoices events={knownEvents} selected={editEvents} onChange={onEditEvents} tr={tr} idPrefix="edit-" />
          </td>
        </tr>
      )}
    </>
  );
}
