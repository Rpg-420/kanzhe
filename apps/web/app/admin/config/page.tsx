'use client';

/**
 * /admin/config — runtime feature flags, plus the media-routing table.
 *
 * Two reads, two cards: the flags come from `/admin/config` (config:read), the
 * routing list from the public `/config` — the same payload the player reads,
 * so the editor can never show a different table from the one playback honours.
 */
import { useState } from 'react';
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

export default function ConfigPage() {
  const { t: tr } = useLocale();
  const { canRead, canWrite, setMsg } = useAdmin();
  const allowed = canRead('config');
  const res = useResource<{ flags?: Record<string, boolean> }>(allowed ? '/admin/config' : null);
  const routing = useResource<ConfigPayload>(allowed ? '/config' : null);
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

            <form onSubmit={addHost} style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <input
                value={draft}
                onChange={(e) => { setDraft(e.target.value); setFeedback(null); }}
                placeholder={tr('addHostPlaceholder')}
                aria-label={tr('addHostPlaceholder')}
                dir="ltr"
                disabled={!writable}
                style={{ ...input, flex: 1, minWidth: 220 }}
              />
              <button style={btnGhost} disabled={!writable}>{tr('addHostAction')}</button>
            </form>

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
    </AdminGate>
  );
}
