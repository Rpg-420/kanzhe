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
import { useEffect, useRef, useState } from 'react';
import { isBareHostname } from '@kanzhe/core';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { IconClose } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btn, btnGhost, input, muted, row } from '../admin-ui';

interface ConfigPayload {
  mediaRouting?: { hosts?: string[]; mode?: 'proxy' | 'direct' };
  announcement?: { text: string; level: 'info' | 'warning' } | null;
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

/** Every declared boolean flag in `CONFIG_DEFAULTS` gets a toggle here. */
const FLAG_ROWS = [
  { key: 'registrationEnabled', labelKey: 'registrationFlag' },
  { key: 'releaseRadarEnabled', labelKey: 'releaseRadarFlag' },
  { key: 'require2FAForAdmin', labelKey: 'flag2FAForAdmin' },
  { key: 'monthlyRecapEnabled', labelKey: 'flagMonthlyRecap' },
  { key: 'requireApprovalForDestructive', labelKey: 'flagApprovalDestructive' },
  { key: 'guestOfflineAllowed', labelKey: 'flagGuestOffline' },
] as const;

const stacked: React.CSSProperties = { display: 'grid', gap: 5 };
const belowLabel: React.CSSProperties = {
  fontSize: 12.5,
  fontWeight: 700,
  color: 'color-mix(in srgb, var(--fg) 82%, transparent)',
};

export default function ConfigPage() {
  const { t: tr, num } = useLocale();
  const { canRead, canWrite, setMsg, busy, setBusy } = useAdmin();
  const { confirm: askConfirm, dialog } = useConfirm();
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
  // Only keys the operator is mid-typing are protected from a revalidate; the
  // rest follow the server so a background refresh never freezes stale windows.
  const retentionDirtyRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!retention.data) return;
    setWindowEdits((prev) => {
      const next: Record<string, string> = {};
      for (const r of retention.data?.plan ?? []) next[r.key] = String(r.days);
      for (const key of retentionDirtyRef.current) {
        if (prev[key] !== undefined) next[key] = prev[key];
      }
      return next;
    });
  }, [retention.data]);

  // Global announcement banner editor
  const serverAnn = routing.data?.announcement ?? null;
  const [annText, setAnnText] = useState<string | null>(null);
  const [annLevel, setAnnLevel] = useState<'info' | 'warning' | null>(null);
  const [annSaving, setAnnSaving] = useState(false);

  // OAuth & Telegram Login Settings
  const authSettingsRes = useResource<{
    googleClientId?: string;
    googleClientSecretSet?: boolean;
    googleRedirectUri?: string;
    telegramBotUsername?: string;
    telegramBotTokenSet?: boolean;
    githubClientId?: string;
    githubClientSecretSet?: boolean;
  }>(allowed ? '/admin/auth-settings' : null);
  const [googleClientId, setGoogleClientId] = useState<string | null>(null);
  const [googleClientSecret, setGoogleClientSecret] = useState('');
  const [googleRedirectUri, setGoogleRedirectUri] = useState<string | null>(null);
  const [telegramBotUsername, setTelegramBotUsername] = useState<string | null>(null);
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [githubClientId, setGithubClientId] = useState<string | null>(null);
  const [githubClientSecret, setGithubClientSecret] = useState('');
  const [authSaving, setAuthSaving] = useState(false);
  const [authFeedback, setAuthFeedback] = useState('');
  const [authFeedbackTone, setAuthFeedbackTone] = useState<'ok' | 'error'>('ok');

  // Mail (SMTP) — server: /api/v1/admin/config/mail
  const mailRes = useResource<{
    mail?: { host: string; port: number; user: string; from: string; secure: boolean; hasPassword: boolean; configured: boolean };
  }>(allowed ? '/admin/config/mail' : null);
  const [mailHost, setMailHost] = useState<string | null>(null);
  const [mailPort, setMailPort] = useState<string | null>(null);
  const [mailUser, setMailUser] = useState<string | null>(null);
  const [mailPass, setMailPass] = useState('');
  const [mailFrom, setMailFrom] = useState<string | null>(null);
  const [mailSecure, setMailSecure] = useState<boolean | null>(null);
  const [mailTestTo, setMailTestTo] = useState('');
  const [mailSaving, setMailSaving] = useState(false);
  const [mailFeedback, setMailFeedback] = useState('');
  const [mailFeedbackTone, setMailFeedbackTone] = useState<'ok' | 'error'>('ok');

  async function saveMailSettings() {
    setMailSaving(true);
    setMailFeedback('');
    const body: Record<string, unknown> = {};
    if (mailHost !== null) body.host = mailHost;
    if (mailPort !== null) body.port = Number(mailPort);
    if (mailUser !== null) body.user = mailUser;
    if (mailPass.trim()) body.pass = mailPass.trim();
    if (mailFrom !== null) body.from = mailFrom;
    if (mailSecure !== null) body.secure = mailSecure;
    const out = await adminRequest<{ mail?: unknown }>('/admin/config/mail', { method: 'PUT', body });
    setMailSaving(false);
    if (out.ok) {
      setMailFeedback(tr('adminConfigMailSaved'));
      setMailFeedbackTone('ok');
      setMailPass('');
      mailRes.retry();
    } else {
      setMailFeedback(out.error ?? tr('error'));
      setMailFeedbackTone('error');
    }
  }

  async function sendMailTest() {
    if (!mailTestTo.trim()) { setMailFeedback(tr('adminConfigMailTestToRequired')); setMailFeedbackTone('error'); return; }
    setMailSaving(true);
    setMailFeedback('');
    const out = await adminRequest<{ ok?: boolean; messageId?: string }>('/admin/config/mail/test', {
      method: 'POST',
      body: { to: mailTestTo.trim() },
    });
    setMailSaving(false);
    setMailFeedback(out.ok ? tr('adminConfigMailTestSent') : (out.error ?? tr('error')));
    setMailFeedbackTone(out.ok ? 'ok' : 'error');
  }

  async function saveAuthSettings() {
    setAuthSaving(true);
    setAuthFeedback('');
    const body: Record<string, string> = {};
    if (googleClientId !== null) body.googleClientId = googleClientId;
    if (googleClientSecret.trim()) body.googleClientSecret = googleClientSecret.trim();
    if (googleRedirectUri !== null) body.googleRedirectUri = googleRedirectUri;
    if (telegramBotUsername !== null) body.telegramBotUsername = telegramBotUsername;
    if (telegramBotToken.trim()) body.telegramBotToken = telegramBotToken.trim();
    if (githubClientId !== null) body.githubClientId = githubClientId;
    if (githubClientSecret.trim()) body.githubClientSecret = githubClientSecret.trim();
    const out = await adminRequest<{ ok?: boolean }>('/admin/auth-settings', { method: 'PATCH', body });
    setAuthSaving(false);
    if (out.ok) {
      setAuthFeedback(tr('adminConfigAuthSaved'));
      setAuthFeedbackTone('ok');
      setGoogleClientSecret('');
      setTelegramBotToken('');
      setGithubClientSecret('');
      authSettingsRes.retry();
    } else {
      setAuthFeedback(out.error ?? tr('error'));
      setAuthFeedbackTone('error');
    }
  }

  async function saveAnnouncement(clear = false) {
    setAnnSaving(true);
    setMsg('');
    const nextText = clear ? '' : (annText ?? serverAnn?.text ?? '');
    const nextLevel = annLevel ?? serverAnn?.level ?? 'info';
    const out = await adminRequest<{ announcement?: { text: string; level: 'info' | 'warning' } | null }>(
      '/admin/config/announcement',
      { method: 'PATCH', body: { text: nextText, level: nextLevel } },
    );
    setAnnSaving(false);
    if (out.ok) {
      setAnnText(null);
      setAnnLevel(null);
      setMsg(clear ? tr('adminConfigAnnouncementCleared') : tr('adminConfigAnnouncementSaved'));
      routing.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function toggleFlag(key: string, value: boolean) {
    if (busy === `flag-${key}`) return;
    setBusy(`flag-${key}`);
    setMsg('');
    const out = await adminRequest(`/admin/config/${key}`, { method: 'POST', body: { value } });
    setBusy('');
    setMsg(out.ok ? tr('msgFlagUpdated', { key }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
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
      setRetentionFeedback({ tone: 'error', text: tr('retentionWholeDays') });
      return;
    }
    setRetentionBusy(true);
    const out = await adminRequest<RetentionPayload>('/admin/retention/config', {
      method: 'POST',
      body: { key, days: Number(raw) },
    });
    setRetentionBusy(false);
    if (out.ok) retentionDirtyRef.current.delete(key);
    setRetentionFeedback({
      tone: out.ok ? 'ok' : 'error',
      text: out.ok
        ? tr('msgRetentionSaved', { days: Number(raw) === 0 ? tr('retentionAlways') : tr('retentionDays', { n: num(Number(raw)) }) })
        : (out.error ?? tr('error')),
    });
    retention.retry();
  }

  async function applyRetention(confirm: boolean) {
    // Retention purges play/search rows, not the audit ledger — the audit copy
    // named the wrong table.
    if (confirm && !(await askConfirm(tr('confirmRetentionPurge')))) return;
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
        text: tr('retentionDryRunPlan', { n: num(total) }),
      });
    } else {
      setRetentionFeedback({ tone: 'error', text: out.error ?? tr('error') });
    }
    retention.retry();
  }

  const mobileRes = useResource<{
    mobileApp?: {
      versionCode: number;
      versionName: string;
      minSupportedVersionCode?: number;
      downloadUrl: string;
      releaseNotes: string;
    } | null;
  }>(allowed ? '/admin/config/mobile-app' : null);
  const relayRes = useResource<{
    configured: boolean;
    url: string | null;
    ok: boolean;
    status: number | null;
    latencyMs: number | null;
    error: string | null;
  }>(allowed ? '/admin/relay-health' : null);
  const [mobCode, setMobCode] = useState<string | null>(null);
  const [mobMinCode, setMobMinCode] = useState<string | null>(null);
  const [mobName, setMobName] = useState<string | null>(null);
  const [mobUrl, setMobUrl] = useState<string | null>(null);
  const [mobNotes, setMobNotes] = useState<string | null>(null);
  const [mobSaving, setMobSaving] = useState(false);
  const [mobFeedback, setMobFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  async function saveMobileApp() {
    if (mobSaving || mobileRes.status === 'loading' || mobileRes.status === 'idle' || mobileRes.data === null) return;
    setMobFeedback(null);
    const cur = mobileRes.data?.mobileApp;
    const code = Number(mobCode ?? cur?.versionCode ?? 1);
    const minCode = Number(mobMinCode ?? cur?.minSupportedVersionCode ?? 1);
    const nameValue = (mobName ?? cur?.versionName ?? '1.0.0').trim();
    const urlValue = (mobUrl ?? cur?.downloadUrl ?? 'https://kanzhe.ir/downloads/kanzhe-mobile.apk').trim();
    if (!Number.isInteger(code) || code < 1 || !Number.isInteger(minCode) || minCode < 1) {
      setMobFeedback({ tone: 'error', text: tr('adminSettingsVersionInvalid') });
      return;
    }
    if (minCode > code) {
      setMobFeedback({ tone: 'error', text: tr('adminConfigMinVersionTooHigh') });
      return;
    }
    if (!nameValue) {
      setMobFeedback({ tone: 'error', text: tr('adminConfigVersionNameRequired') });
      return;
    }
    let parsedUrl: URL;
    try { parsedUrl = new URL(urlValue); } catch { parsedUrl = null as unknown as URL; }
    if (!parsedUrl || !['http:', 'https:'].includes(parsedUrl.protocol)) {
      setMobFeedback({ tone: 'error', text: tr('adminSettingsUrlInvalid') });
      return;
    }
    setMobSaving(true);
    const out = await adminRequest('/admin/config/mobile-app', {
      method: 'PATCH',
      body: {
        versionCode: code,
        minSupportedVersionCode: minCode,
        versionName: nameValue,
        downloadUrl: urlValue,
        releaseNotes: (mobNotes ?? cur?.releaseNotes ?? '').trim(),
      },
    });
    setMobSaving(false);
    if (!out.ok) {
      setMobFeedback({ tone: 'error', text: out.error ?? tr('error') });
      return;
    }
    setMobFeedback({ tone: 'ok', text: tr('adminConfigMobileSaved') });
    mobileRes.retry();
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection title={tr('flagsTitle')}>
          {FLAG_ROWS.map((flagRow) => {
            const value = Boolean(flags[flagRow.key]);
            return (
              <div key={flagRow.key} style={row}>
                <span>{tr(flagRow.labelKey, { state: value ? tr('enabled') : tr('disabled') })}</span>
                {writable && (
                  <button style={btnGhost} disabled={busy === `flag-${flagRow.key}`} onClick={() => void toggleFlag(flagRow.key, !value)}>
                    {value ? tr('disableSource') : tr('enableSource')}
                  </button>
                )}
              </div>
            );
          })}
        </AdminSection>
      )}

      <AdminSection title={tr('mediaRoutingTitle')}>
        <p style={{ ...muted, marginTop: 0 }}>{tr('mediaRoutingDesc')}</p>
        <ResourceMessage status={routing.status} error={routing.error} retry={routing.retry} />
        {routing.status === 'loading' && routing.data === null && (
          <div className="adm-skeleton" style={{ height: 120, borderRadius: 12 }} />
        )}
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
                          <IconClose size={14} />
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
                style={{ ...muted, marginBottom: 0, color: feedback.tone === 'ok' ? 'var(--accent)' : 'var(--danger-fg)' }}
              >
                {feedback.text}
              </p>
            )}
          </>
        )}
      </AdminSection>

      <AdminSection title={tr('retentionLabel')}>
        <p style={{ ...muted, marginTop: 0 }}>
          {tr('retentionHelp')}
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
                name={`retention-${r.key}`}
                type="number"
                min={0}
                value={windowEdits[r.key] ?? String(r.days)}
                onChange={(e) => {
                  retentionDirtyRef.current.add(r.key);
                  setWindowEdits((prev) => ({ ...prev, [r.key]: e.target.value }));
                }}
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
              {tr('adminConfigDryRun')}
            </button>
            <button style={btn} disabled={retentionBusy} onClick={() => void applyRetention(true)}>
              {tr('deleteAction')}
            </button>
          </div>
        )}
        {retentionFeedback && (
          <p
            role={retentionFeedback.tone === 'error' ? 'alert' : 'status'}
            style={{ ...muted, marginBottom: 0, color: retentionFeedback.tone === 'ok' ? 'var(--accent)' : 'var(--danger-fg)' }}
          >
            {retentionFeedback.text}
          </p>
        )}
      </AdminSection>

      <AdminSection title={tr('adminConfigAnnouncementTitle')}>
        <p style={{ ...muted, marginTop: 0 }}>
          {tr('adminConfigAnnouncementHint')}
        </p>
        <div style={{ display: 'grid', gap: 10 }}>
          <label style={stacked}>
            <span style={belowLabel}>{tr('adminConfigAnnouncementTextLabel')}</span>
            <input
              id="jm-announcement-text"
              name="announcementText"
              type="text"
              value={annText ?? serverAnn?.text ?? ''}
              onChange={(e) => setAnnText(e.target.value)}
              disabled={!writable}
              maxLength={300}
              placeholder={tr('adminConfigAnnouncementPlaceholder')}
              style={input}
            />
          </label>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <label htmlFor="jm-announcement-level" style={belowLabel}>{tr('adminConfigAnnouncementLevelLabel')}</label>
            <select
              id="jm-announcement-level"
              name="announcementLevel"
              value={annLevel ?? serverAnn?.level ?? 'info'}
              onChange={(e) => setAnnLevel(e.target.value === 'warning' ? 'warning' : 'info')}
              disabled={!writable}
              style={{ ...input, width: 'auto' }}
            >
              <option value="info">{tr('adminConfigAnnouncementInfo')}</option>
              <option value="warning">{tr('adminConfigAnnouncementWarning')}</option>
            </select>
            {writable && (
              <>
                <button style={btn} disabled={annSaving || !(annText ?? serverAnn?.text ?? '').trim()} onClick={() => void saveAnnouncement(false)}>
                  {annSaving ? tr('loading') : tr('save')}
                </button>
                {(serverAnn?.text || annText) && (
                  <button
                    style={btnGhost}
                    disabled={annSaving}
                    onClick={async () => {
                      if (!(await askConfirm(tr('adminConfigAnnouncementClearConfirm')))) return;
                      void saveAnnouncement(true);
                    }}
                  >
                    {tr('adminConfigAnnouncementClear')}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </AdminSection>

      <AdminSection title={tr('adminConfigAuthTitle')}>
        <p style={{ ...muted, marginTop: 0 }}>
          {tr('adminConfigAuthHint')}
        </p>
        <AdminLoading status={authSettingsRes.status} hasData={authSettingsRes.data !== null} />
        <ResourceMessage status={authSettingsRes.status} error={authSettingsRes.error} retry={authSettingsRes.retry} />
        <div style={{ display: 'grid', gap: 10 }}>
          <label style={stacked}>
            <span style={belowLabel}>{tr('adminConfigGoogleClientId')}</span>
            <input
              type="text"
              id="jm-google-client-id"
              name="googleClientId"
              value={googleClientId ?? authSettingsRes.data?.googleClientId ?? ''}
              onChange={(e) => setGoogleClientId(e.target.value)}
              disabled={!writable || authSettingsRes.data === null}
              placeholder={tr('adminConfigGoogleClientIdPlaceholder')}
              dir="ltr"
              style={input}
            />
          </label>
          <label style={stacked}>
            <span style={belowLabel}>{tr('adminConfigGoogleClientSecret')}</span>
            <input
              type="password"
              id="jm-google-client-secret"
              name="googleClientSecret"
              value={googleClientSecret}
              onChange={(e) => setGoogleClientSecret(e.target.value)}
              disabled={!writable || authSettingsRes.data === null}
              autoComplete="new-password"
              placeholder={authSettingsRes.data?.googleClientSecretSet ? tr('adminConfigSecretSet') : tr('adminConfigGoogleClientSecretPh')}
              dir="ltr"
              style={input}
            />
          </label>
          <label style={stacked}>
            <span style={belowLabel}>{tr('adminConfigGoogleRedirect')}</span>
            <input
              type="text"
              id="jm-google-redirect-uri"
              name="googleRedirectUri"
              value={googleRedirectUri ?? authSettingsRes.data?.googleRedirectUri ?? ''}
              onChange={(e) => setGoogleRedirectUri(e.target.value)}
              disabled={!writable || authSettingsRes.data === null}
              placeholder={tr('adminConfigGoogleRedirectPlaceholder')}
              dir="ltr"
              style={input}
            />
          </label>
          <label style={stacked}>
            <span style={belowLabel}>{tr('adminConfigTelegramBot')}</span>
            <input
              type="text"
              id="jm-telegram-bot-username"
              name="telegramBotUsername"
              value={telegramBotUsername ?? authSettingsRes.data?.telegramBotUsername ?? ''}
              onChange={(e) => setTelegramBotUsername(e.target.value)}
              disabled={!writable || authSettingsRes.data === null}
              placeholder={tr('adminConfigTelegramBotPlaceholder')}
              dir="ltr"
              style={input}
            />
          </label>
          <label style={stacked}>
            <span style={belowLabel}>{tr('adminConfigTelegramToken')}</span>
            <input
              type="password"
              id="jm-telegram-bot-token"
              name="telegramBotToken"
              value={telegramBotToken}
              onChange={(e) => setTelegramBotToken(e.target.value)}
              disabled={!writable || authSettingsRes.data === null}
              autoComplete="new-password"
              placeholder={authSettingsRes.data?.telegramBotTokenSet ? tr('adminConfigSecretSet') : tr('adminConfigTelegramTokenPh')}
              dir="ltr"
              style={input}
            />
          </label>
          <label style={stacked}>
            <span style={belowLabel}>{tr('adminConfigGithubClientId')}</span>
            <input
              type="text"
              id="jm-github-client-id"
              name="githubClientId"
              value={githubClientId ?? authSettingsRes.data?.githubClientId ?? ''}
              onChange={(e) => setGithubClientId(e.target.value)}
              disabled={!writable || authSettingsRes.data === null}
              placeholder={tr('adminConfigGithubClientIdPlaceholder')}
              dir="ltr"
              style={input}
            />
          </label>
          <label style={stacked}>
            <span style={belowLabel}>{tr('adminConfigGithubClientSecret')}</span>
            <input
              type="password"
              id="jm-github-client-secret"
              name="githubClientSecret"
              value={githubClientSecret}
              onChange={(e) => setGithubClientSecret(e.target.value)}
              disabled={!writable || authSettingsRes.data === null}
              autoComplete="new-password"
              placeholder={authSettingsRes.data?.githubClientSecretSet ? tr('adminConfigSecretSet') : tr('adminConfigGithubClientSecretPh')}
              dir="ltr"
              style={input}
            />
          </label>
          {writable && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <button style={btn} disabled={authSaving || authSettingsRes.data === null} onClick={() => void saveAuthSettings()}>
                {authSaving ? tr('loading') : tr('adminConfigSaveAuth')}
              </button>
              {authFeedback && (
                <span role={authFeedbackTone === 'error' ? 'alert' : 'status'} style={{ color: authFeedbackTone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)', fontSize: 13 }}>
                  {authFeedback}
                </span>
              )}
            </div>
          )}
        </div>
      </AdminSection>

      <AdminSection title={tr('adminConfigMobileTitle')}>
        <p style={{ ...muted, marginTop: 0 }}>
          {tr('adminConfigMobileHint')}
        </p>
        <ResourceMessage status={mobileRes.status} error={mobileRes.error} retry={mobileRes.retry} />
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
            <input
              name="mobileVersionCode"
              type="number"
              min={1}
              value={mobCode ?? String(mobileRes.data?.mobileApp?.versionCode ?? 1)}
              onChange={(e) => setMobCode(e.target.value)}
              disabled={!writable || mobileRes.data === null}
              placeholder={tr('adminConfigVersionCodePlaceholder')}
              aria-label={tr('adminVersionCode')}
              dir="ltr"
              style={input}
            />
            <input
              name="mobileMinVersionCode"
              type="number"
              min={1}
              value={mobMinCode ?? String(mobileRes.data?.mobileApp?.minSupportedVersionCode ?? 1)}
              onChange={(e) => setMobMinCode(e.target.value)}
              disabled={!writable || mobileRes.data === null}
              placeholder={tr('adminConfigMinVersionPlaceholder')}
              aria-label={tr('adminConfigMinVersion')}
              title={tr('adminConfigMinVersionTitle')}
              style={input}
            />
            <input
              name="mobileVersionName"
              type="text"
              value={mobName ?? mobileRes.data?.mobileApp?.versionName ?? '1.0.0'}
              onChange={(e) => setMobName(e.target.value)}
              disabled={!writable || mobileRes.data === null}
              placeholder={tr('adminConfigVersionNamePlaceholder')}
              aria-label={tr('adminVersionName')}
              dir="ltr"
              style={input}
            />
          </div>
          <input
            name="mobileDownloadUrl"
            type="text"
            value={mobUrl ?? mobileRes.data?.mobileApp?.downloadUrl ?? 'https://kanzhe.ir/downloads/kanzhe-mobile.apk'}
            onChange={(e) => setMobUrl(e.target.value)}
            disabled={!writable || mobileRes.data === null}
            placeholder={tr('adminConfigApkUrlPlaceholder')}
            aria-label={tr('adminConfigApkUrlPlaceholder')}
            dir="ltr"
            style={input}
          />
          <input
            name="mobileReleaseNotes"
            type="text"
            value={mobNotes ?? mobileRes.data?.mobileApp?.releaseNotes ?? ''}
            onChange={(e) => setMobNotes(e.target.value)}
            disabled={!writable || mobileRes.data === null}
            placeholder={tr('adminConfigChangelogPlaceholder')}
            aria-label={tr('adminConfigChangelogA11y')}
            style={input}
          />
          {writable && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <button
                style={btn}
                disabled={mobSaving || mobileRes.status === 'loading' || mobileRes.status === 'idle' || mobileRes.data === null}
                onClick={() => void saveMobileApp()}
              >
                {mobSaving ? tr('loading') : tr('adminConfigSaveMobile')}
              </button>
              {mobFeedback && (
                <span role={mobFeedback.tone === 'error' ? 'alert' : 'status'} style={{ color: mobFeedback.tone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)', fontSize: 13 }}>
                  {mobFeedback.text}
                </span>
              )}
            </div>
          )}
        </div>
      </AdminSection>
      <AdminSection title={tr('adminConfigMailTitle')}>
        <p style={{ ...muted, marginTop: 0 }}>
          {tr('adminConfigMailDesc')}
        </p>
        <ResourceMessage status={mailRes.status} error={mailRes.error} retry={mailRes.retry} />
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
            <input
              type="text" dir="ltr" style={input} disabled={!writable}
              value={mailHost ?? mailRes.data?.mail?.host ?? ''}
              onChange={(e) => setMailHost(e.target.value)}
              placeholder="mail.kanzhe.ir" aria-label={tr('adminConfigMailHostLabel')}
            />
            <input
              type="number" style={input} disabled={!writable}
              value={mailPort ?? String(mailRes.data?.mail?.port ?? 587)}
              onChange={(e) => setMailPort(e.target.value)}
              placeholder="587" aria-label={tr('adminConfigMailPortLabel')} dir="ltr"
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <input
              type="text" dir="ltr" style={input} disabled={!writable}
              value={mailUser ?? mailRes.data?.mail?.user ?? ''}
              onChange={(e) => setMailUser(e.target.value)}
              placeholder="noreply@kanzhe.ir" aria-label={tr('adminConfigMailUserLabel')}
            />
            <input
              type="password" dir="ltr" style={input} disabled={!writable}
              value={mailPass} onChange={(e) => setMailPass(e.target.value)}
              placeholder={mailRes.data?.mail?.hasPassword ? tr('adminConfigMailPassChangePlaceholder') : tr('adminConfigMailPassPlaceholder')}
              aria-label={tr('adminConfigMailPassLabel')}
            />
          </div>
          <input
            type="text" style={input} disabled={!writable}
            value={mailFrom ?? mailRes.data?.mail?.from ?? ''}
            onChange={(e) => setMailFrom(e.target.value)}
            placeholder={`${tr('appName')} <noreply@kanzhe.ir>`} aria-label={tr('adminConfigMailFromLabel')}
          />
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
            <input
              type="checkbox" disabled={!writable}
              checked={mailSecure ?? Boolean(mailRes.data?.mail?.secure)}
              onChange={(e) => setMailSecure(e.target.checked)}
            />
            {tr('adminConfigMailSecure')}
          </label>
          {writable && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <button style={btn} disabled={mailSaving} onClick={() => void saveMailSettings()}>
                {mailSaving ? tr('loading') : tr('adminConfigMailSave')}
              </button>
              <input
                type="email" dir="ltr" style={{ ...input, maxWidth: 260 }}
                value={mailTestTo} onChange={(e) => setMailTestTo(e.target.value)}
                placeholder="test@example.com" aria-label={tr('adminConfigMailTestLabel')}
              />
              <button style={btnGhost} disabled={mailSaving} onClick={() => void sendMailTest()}>
                {tr('adminConfigMailTestSend')}
              </button>
              {mailFeedback && (
                <span role={mailFeedbackTone === 'error' ? 'alert' : 'status'} style={{ color: mailFeedbackTone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)', fontSize: 13 }}>
                  {mailFeedback}
                </span>
              )}
            </div>
          )}
        </div>
      </AdminSection>
      <AdminSection title={tr('adminConfigRelayTitle')}>
        <ResourceMessage status={relayRes.status} error={relayRes.error} retry={relayRes.retry} />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'grid', gap: 4 }}>
            {relayRes.data ? (
              <>
                <div style={{ fontWeight: 700, color: relayRes.data.ok ? 'var(--accent)' : 'var(--danger-fg)' }}>
                  {relayRes.data.ok
                    ? tr('adminConfigRelayConnected', { ms: relayRes.data.latencyMs ?? 0, status: relayRes.data.status ?? tr('dash') })
                    : relayRes.data.configured
                      ? tr('adminConfigRelayError', { error: relayRes.data.error ?? tr('adminConfigRelayUnknown') })
                      : tr('adminConfigRelayNotConfigured')}
                </div>
                {relayRes.data.url && (
                  <div dir="ltr" style={{ fontSize: 12, color: 'var(--muted)' }}>{relayRes.data.url}</div>
                )}
              </>
            ) : (relayRes.status === 'loading' || relayRes.status === 'idle') ? (
              <span style={muted}>{tr('adminConfigRelayChecking')}</span>
            ) : null}
          </div>
          <button style={btnGhost} type="button" disabled={relayRes.status === 'loading'} onClick={() => relayRes.retry()}>
            {tr('adminConfigRelayRecheck')}
          </button>
        </div>
      </AdminSection>
    </AdminGate>
  );
}
