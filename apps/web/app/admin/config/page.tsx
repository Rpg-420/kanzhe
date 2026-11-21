'use client';

/**
 * /admin/config — runtime feature flags, the media-routing table, and the
 * data-retention windows.
 *
 * Reads `/admin/config` (config:read), the public `/config` for the routing
 * table, and `/admin/retention` for the projected prune plan. Every mutation is
 * gated by config:write on the server; `writable` here only decides what to
 * render.
 */
import { useEffect, useState } from 'react';
import { isBareHostname } from '@jamiomusic/core';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btn, btnGhost, input, muted, row } from '../admin-ui';

interface ConfigPayload {
  mediaRouting?: { hosts?: string[]; mode?: 'proxy' | 'direct' };
}

interface RetentionRow {
  key: 'playEvent' | 'searchQuery';
  model: string;
  dateField: string;
  configKey: string;
  labelFa: string;
  days: number;
  cutoff: string | null;
  projectedDeletes: number;
}

interface RetentionPayload {
  windows?: { playEvent?: number; searchQuery?: number };
  plan?: RetentionRow[];
}

interface ApplyResult {
  dryRun?: boolean;
  applied?: boolean;
  plan?: RetentionRow[];
  deleted?: Record<string, number>;
}

export default function ConfigPage() {
  const { t: tr, num, locale } = useLocale();
  const { canRead, canWrite, setMsg } = useAdmin();
  const allowed = canRead('config');
  const res = useResource<{ flags?: Record<string, boolean> }>(allowed ? '/admin/config' : null);
  const routing = useResource<ConfigPayload>(allowed ? '/config' : null);
  const retention = useResource<RetentionPayload>(allowed ? '/admin/retention' : null);
  const flags = res.data?.flags ?? {};
  const writable = canWrite('config');

  /**
   * The edited list wins over the server copy as soon as the operator touches
   * it; `null` means "untouched, show what was read". Copying the read into
   * state with an effect would clobber a half-made edit on every revalidate.
   */
  const serverHosts = routing.data?.mediaRouting?.hosts ?? [];
  const serverMode = routing.data?.mediaRouting?.mode ?? 'proxy';
  const [edited, setEdited] = useState<string[] | null>(null);
  const [mode, setMode] = useState<'proxy' | 'direct' | null>(null);
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const hosts = edited ?? serverHosts;
  const playbackMode = mode ?? serverMode;

  // Retention editor: raw strings so a half-typed number survives a revalidate.
  const [windowEdits, setWindowEdits] = useState<Record<string, string>>({});
  const [retentionBusy, setRetentionBusy] = useState(false);
  const [retentionFeedback, setRetentionFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const plan = retention.data?.plan ?? [];
  useEffect(() => {
    if (!retention.data) return;
    const next: Record<string, string> = {};
    for (const r of retention.data.plan ?? []) next[r.key] = String(r.days);
    setWindowEdits(next);
  }, [retention.data]);

  async function toggleFlag(key: string, value: boolean) {
    setMsg('');
    const out = await adminRequest(`/admin/config/${key}`, { method: 'POST', body: { value } });
    setMsg(out.ok ? tr('msgFlagUpdated', { key }) : (out.error ?? tr('error')));
    res.retry();
  }

  /** The API's own hostname rule, checked here so the common typo is instant. */
  function addHost(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const value = draft.trim();
    if (!value) return;
    if (!isBareHostname(value)) {
      setFeedback({ tone: 'error', text: tr('routingInvalidHost') });
      return;
    }
    if (hosts.includes(value)) {
      setFeedback({ tone: 'error', text: tr('routingDuplicateHost') });
      return;
    }
    setEdited([...hosts, value]);
    setDirty(true);
    setDraft('');
    setFeedback(null);
  }

  function removeHost(host: string) {
    setEdited(hosts.filter((h) => h !== host));
    setDirty(true);
    setFeedback(null);
  }

  async function saveRouting() {
    // The server refuses duplicates outright; never send one.
    const unique = [...new Set(hosts.map((h) => h.trim().toLowerCase()).filter(Boolean))];
    setSaving(true);
    const out = await adminRequest<ConfigPayload>('/admin/config/media-routing', {
      method: 'PATCH',
      body: { hosts: unique, mode: playbackMode },
    });
    setSaving(false);
    if (!out.ok) {
      // A 400's message is the server's own plain-English reason.
      setFeedback({ tone: 'error', text: out.error ?? tr('error') });
      return;
    }
    setEdited(out.data?.mediaRouting?.hosts ?? unique);
    setMode(out.data?.mediaRouting?.mode ?? playbackMode);
    setDirty(false);
    setFeedback({ tone: 'ok', text: tr('routingSaved') });
  }

  async function saveWindow(key: string) {
    const raw = windowEdits[key] ?? '';
    // `Number('')` is 0 = "keep forever" on the server; never send that by accident.
    if (raw.trim() === '' || !/^\d+$/.test(raw.trim())) {
      setRetentionFeedback({ tone: 'error', text: locale === 'fa' ? 'روزها باید عددی صحیح و صفر یا بیشتر باشد.' : 'Days must be a whole number of zero or more.' });
      return;
    }
    setRetentionBusy(true);
    const out = await adminRequest<RetentionPayload>('/admin/retention/config', {
      method: 'POST',
      body: { key, days: Number(raw) },
    });
    setRetentionBusy(false);
    setRetentionFeedback({
      tone: out.ok ? 'ok' : 'error',
      text: out.ok
        ? tr('msgRetentionSaved', { days: Number(raw) === 0 ? tr('retentionAlways') : tr('retentionDays', { n: num(Number(raw)) }) })
        : (out.error ?? tr('error')),
    });
    retention.retry();
  }

  async function applyRetention(confirm: boolean) {
    if (confirm && !window.confirm(tr('confirmPurgeAudit'))) return;
    setRetentionBusy(true);
    const out = await adminRequest<ApplyResult>('/admin/retention/apply', {
      method: 'POST',
      body: { confirm },
    });
    setRetentionBusy(false);
    if (confirm && out.ok) {
      const deleted = out.data?.deleted ?? {};
      const total = Object.values(deleted).reduce((sum, count) => sum + count, 0);
      setRetentionFeedback({ tone: 'ok', text: tr('msgPurged', { n: num(total) }) });
    } else if (!confirm && out.ok) {
      const total = (out.data?.plan ?? []).reduce((sum, r) => sum + r.projectedDeletes, 0);
      setRetentionFeedback({
        tone: 'ok',
        text: locale === 'fa' ? `پیشنهاد حذف: ${num(total)} ردیف؛ هنوز چیزی حذف نشده است.` : `Deletion plan: ${num(total)} rows; nothing has been deleted yet.`,
      });
    } else {
      setRetentionFeedback({ tone: 'error', text: out.error ?? tr('error') });
    }
    retention.retry();
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection title={tr('flagsTitle')}>
          <div style={row}>
            <span>{tr('registrationFlag', { state: flags.registrationEnabled ? tr('enabled') : tr('disabled') })}</span>
            {writable && (
              <button style={btnGhost} onClick={() => void toggleFlag('registrationEnabled', !flags.registrationEnabled)}>
                {flags.registrationEnabled ? tr('disableSource') : tr('enableSource')}
              </button>
            )}
          </div>
          <div style={row}>
            <span>{tr('releaseRadarFlag', { state: flags.releaseRadarEnabled ? tr('enabled') : tr('disabled') })}</span>
            {writable && (
              <button style={btnGhost} onClick={() => void toggleFlag('releaseRadarEnabled', !flags.releaseRadarEnabled)}>
                {flags.releaseRadarEnabled ? tr('disableSource') : tr('enableSource')}
              </button>
            )}
          </div>
        </AdminSection>
      )}

      <AdminSection title={tr('mediaRoutingTitle')}>
        <p style={{ ...muted, marginTop: 0 }}>{tr('mediaRoutingDesc')}</p>
        <ResourceMessage status={routing.status} error={routing.error} retry={routing.retry} />
        {routing.status === 'loading' && routing.data === null && <p style={muted}>{tr('loading')}</p>}
        {routing.data !== null && (
          <>
            <div style={row}>
              <label htmlFor="jm-routing-mode" style={{ fontSize: 13 }}>{tr('mediaRoutingModeLabel')}</label>
              <select
                id="jm-routing-mode"
                value={playbackMode}
                disabled={!writable}
                onChange={(e) => { setMode(e.target.value === 'direct' ? 'direct' : 'proxy'); setDirty(true); setFeedback(null); }}
                style={input}
              >
                <option value="proxy">{tr('mediaRoutingModeProxy')}</option>
                <option value="direct">{tr('mediaRoutingModeDirect')}</option>
              </select>
            </div>
            <p style={{ ...muted, marginTop: 0 }}>{tr('mediaRoutingModeHint')}</p>
            {hosts.length === 0
              ? <p style={muted}>{tr('mediaRoutingEmpty')}</p>
              : (
                <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
                  {hosts.map((host) => (
                    <li key={host} style={row}>
                      <span dir="ltr" style={{ fontFamily: 'monospace', fontSize: 13 }}>{host}</span>
                      {writable && (
                        <button
                          type="button"
                          style={btnGhost}
                          onClick={() => removeHost(host)}
                          title={tr('removeHostAction')}
                          aria-label={`${tr('removeHostAction')}: ${host}`}
                        >
                          ✕
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}

            {writable && (
              <form onSubmit={addHost} style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <input
                  value={draft}
                  onChange={(e) => { setDraft(e.target.value); setFeedback(null); }}
                  placeholder={tr('addHostPlaceholder')}
                  aria-label={tr('addHostPlaceholder')}
                  dir="ltr"
                  style={{ ...input, flex: 1, minWidth: 220 }}
                />
                <button style={btnGhost}>{tr('addHostAction')}</button>
              </form>
            )}

            {writable && (
              <div style={{ marginTop: 10 }}>
                <button style={btn} disabled={saving || !dirty} onClick={() => void saveRouting()}>
                  {saving ? tr('savingAction') : tr('saveRoutingAction')}
                </button>
              </div>
            )}
            {feedback && (
              <p
                role={feedback.tone === 'error' ? 'alert' : 'status'}
                style={{ ...muted, marginBottom: 0, color: feedback.tone === 'ok' ? 'var(--accent)' : '#e05565' }}
              >
                {feedback.text}
              </p>
            )}
          </>
        )}
      </AdminSection>

      <AdminSection title={tr('retentionLabel')}>
        <p style={{ ...muted, marginTop: 0 }}>
          {locale === 'fa'
            ? 'ردیف‌های قدیمی‌تر از پنجره حذف می‌شوند؛ صفر یعنی نگهداری همیشگی و dry-run چیزی حذف نمی‌کند.'
            : 'Rows older than the window are deleted; zero keeps data forever and dry-run deletes nothing.'}
        </p>
        <ResourceMessage status={retention.status} error={retention.error} retry={retention.retry} />
        {retention.data !== null && plan.length === 0 && <p style={muted}>{tr('noResults')}</p>}
        {plan.map((r) => (
          <div key={r.key} style={{ ...row, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 160 }}>
              <strong style={{ fontSize: 13 }}>{r.key === 'playEvent' ? tr('analyticsPlays') : tr('search')}</strong>
              <span style={{ ...muted, display: 'block', direction: 'ltr' }}>{r.model}.{r.dateField}</span>
              <span style={muted}>{`${tr('colItems')}: ${num(r.projectedDeletes)}`}</span>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <label htmlFor={`jm-retention-${r.key}`} style={{ fontSize: 13, color: 'var(--muted)' }}>{tr('ruleDays')}</label>
              <input
                id={`jm-retention-${r.key}`}
                type="number"
                min={0}
                value={windowEdits[r.key] ?? String(r.days)}
                onChange={(e) => setWindowEdits((prev) => ({ ...prev, [r.key]: e.target.value }))}
                disabled={!writable}
                style={{ ...input, width: 90 }}
              />
              {writable && (
                <button style={btnGhost} disabled={retentionBusy} onClick={() => void saveWindow(r.key)}>
                  {tr('save')}
                </button>
              )}
            </div>
          </div>
        ))}
        {writable && (
          <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            <button style={btnGhost} disabled={retentionBusy} onClick={() => void applyRetention(false)}>
              {`${tr('runAction')} (dry-run)`}
            </button>
            <button style={btn} disabled={retentionBusy} onClick={() => void applyRetention(true)}>
              {tr('deleteAction')}
            </button>
          </div>
        )}
        {retentionFeedback && (
          <p
            role={retentionFeedback.tone === 'error' ? 'alert' : 'status'}
            style={{ ...muted, marginBottom: 0, color: retentionFeedback.tone === 'ok' ? 'var(--accent)' : '#e05565' }}
          >
            {retentionFeedback.text}
          </p>
        )}
      </AdminSection>
    </AdminGate>
  );
}
