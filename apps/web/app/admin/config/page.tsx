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

const stacked: React.CSSProperties = { display: 'grid', gap: 5 };
const belowLabel: React.CSSProperties = {
  fontSize: 12.5,
  fontWeight: 700,
  color: 'color-mix(in srgb, var(--fg) 82%, transparent)',
};

export default function ConfigPage() {
  const { t: tr, num } = useLocale();
  const { canRead, canWrite, setMsg, busy, setBusy } = useAdmin();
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
  const [authSaving, setAuthSaving] = useState(false);
  const [authFeedback, setAuthFeedback] = useState('');

  async function saveAuthSettings() {
    setAuthSaving(true);
    setAuthFeedback('');
    const body: Record<string, string> = {};
    if (googleClientId !== null) body.googleClientId = googleClientId;
    if (googleClientSecret.trim()) body.googleClientSecret = googleClientSecret.trim();
    if (googleRedirectUri !== null) body.googleRedirectUri = googleRedirectUri;
    if (telegramBotUsername !== null) body.telegramBotUsername = telegramBotUsername;
    if (telegramBotToken.trim()) body.telegramBotToken = telegramBotToken.trim();
    const out = await adminRequest<{ ok?: boolean }>('/admin/auth-settings', { method: 'PATCH', body });
    setAuthSaving(false);
    if (out.ok) {
      setAuthFeedback('تنظیمات ورود با گوگل و تلگرام با موفقیت ذخیره شد.');
      setGoogleClientSecret('');
      setTelegramBotToken('');
      authSettingsRes.retry();
    } else {
      setAuthFeedback(out.error ?? tr('error'));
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
      setMsg(clear ? 'اطلاعیه سراسری پاک شد' : 'اطلاعیه سراسری ذخیره شد');
      routing.retry();
    } else {
      setMsg(out.error ?? tr('error'));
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
    if (confirm && !window.confirm(tr('confirmRetentionPurge'))) return;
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
  const [mobFeedback, setMobFeedback] = useState<string | null>(null);

  async function saveMobileApp() {
    if (mobSaving || mobileRes.status === 'loading' || mobileRes.status === 'idle' || mobileRes.data === null) return;
    setMobSaving(true);
    setMobFeedback(null);
    const cur = mobileRes.data?.mobileApp;
    const out = await adminRequest('/admin/config/mobile-app', {
      method: 'PATCH',
      body: {
        versionCode: Number(mobCode ?? cur?.versionCode ?? 1),
        minSupportedVersionCode: Number(mobMinCode ?? cur?.minSupportedVersionCode ?? 1),
        versionName: (mobName ?? cur?.versionName ?? '1.0.0').trim(),
        downloadUrl: (mobUrl ?? cur?.downloadUrl ?? 'https://kanzhe.ir/downloads/jamio-mobile.apk').trim(),
        releaseNotes: (mobNotes ?? cur?.releaseNotes ?? '').trim(),
      },
    });
    setMobSaving(false);
    if (!out.ok) {
      setMobFeedback(out.error ?? tr('error'));
      return;
    }
    setMobFeedback('نسخه اپلیکیشن موبایل ذخیره شد.');
    mobileRes.retry();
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
              <button style={btnGhost} disabled={busy === 'flag-registrationEnabled'} onClick={() => void toggleFlag('registrationEnabled', !flags.registrationEnabled)}>
                {flags.registrationEnabled ? tr('disableSource') : tr('enableSource')}
              </button>
            )}
          </div>
          <div style={row}>
            <span>{tr('releaseRadarFlag', { state: flags.releaseRadarEnabled ? tr('enabled') : tr('disabled') })}</span>
            {writable && (
              <button style={btnGhost} disabled={busy === 'flag-releaseRadarEnabled'} onClick={() => void toggleFlag('releaseRadarEnabled', !flags.releaseRadarEnabled)}>
                {flags.releaseRadarEnabled ? tr('disableSource') : tr('enableSource')}
              </button>
            )}
          </div>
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
            style={{ ...muted, marginBottom: 0, color: retentionFeedback.tone === 'ok' ? 'var(--accent)' : 'var(--danger-fg)' }}
          >
            {retentionFeedback.text}
          </p>
        )}
      </AdminSection>

      <AdminSection title="بنر اطلاع‌رسانی سراسری (Global Announcement)">
        <p style={{ ...muted, marginTop: 0 }}>
          پیام کوتاهی که در بالای صفحه اصلی برای همه کاربران نمایش داده می‌شود (خالی گذاشتن = مخفی).
        </p>
        <div style={{ display: 'grid', gap: 10 }}>
          <input
            type="text"
            value={annText ?? serverAnn?.text ?? ''}
            onChange={(e) => setAnnText(e.target.value)}
            disabled={!writable}
            maxLength={300}
            placeholder="مثلاً: نسخه جدید اپلیکیشن یا راهنمای پخش منتشر شد..."
            style={input}
          />
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <select
              value={annLevel ?? serverAnn?.level ?? 'info'}
              onChange={(e) => setAnnLevel(e.target.value === 'warning' ? 'warning' : 'info')}
              disabled={!writable}
              style={{ ...input, width: 'auto' }}
            >
              <option value="info">اطلاع‌رسانی (آبی/سبز)</option>
              <option value="warning">هشدار مهم (طلایی)</option>
            </select>
            {writable && (
              <>
                <button style={btn} disabled={annSaving} onClick={() => void saveAnnouncement(false)}>
                  {annSaving ? tr('loading') : tr('save')}
                </button>
                {(serverAnn?.text || annText) && (
                  <button style={btnGhost} disabled={annSaving} onClick={() => void saveAnnouncement(true)}>
                    پاک کردن بنر
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </AdminSection>

      <AdminSection title="تنظیمات ورود با Google و Telegram (OAuth / Login Widget)">
        <p style={{ ...muted, marginTop: 0 }}>
          با وارد کردن کلیدهای گوگل و ربات تلگرام، دکمه‌های ورود و عضویت سریع در وب و موبایل فعال می‌شوند.
        </p>
        <div style={{ display: 'grid', gap: 10 }}>
          <label style={stacked}>
            <span style={belowLabel}>شناسهٔ کلاینت Google OAuth</span>
            <input
              type="text"
              id="jm-google-client-id"
              value={googleClientId ?? authSettingsRes.data?.googleClientId ?? ''}
              onChange={(e) => setGoogleClientId(e.target.value)}
              disabled={!writable}
              placeholder="Google OAuth Client ID (مثلاً ...apps.googleusercontent.com)"
              dir="ltr"
              style={input}
            />
          </label>
          <label style={stacked}>
            <span style={belowLabel}>رمز کلاینت Google OAuth</span>
            <input
              type="password"
              id="jm-google-client-secret"
              value={googleClientSecret}
              onChange={(e) => setGoogleClientSecret(e.target.value)}
              disabled={!writable}
              placeholder={authSettingsRes.data?.googleClientSecretSet ? 'تنظیم شده — برای تغییر وارد کنید' : 'Google Client Secret'}
              dir="ltr"
              style={input}
            />
          </label>
          <label style={stacked}>
            <span style={belowLabel}>نشانی بازگشت Google (Redirect URI)</span>
            <input
              type="text"
              id="jm-google-redirect-uri"
              value={googleRedirectUri ?? authSettingsRes.data?.googleRedirectUri ?? ''}
              onChange={(e) => setGoogleRedirectUri(e.target.value)}
              disabled={!writable}
              placeholder="اختیاری — پیش‌فرض خودکار دامنه"
              dir="ltr"
              style={input}
            />
          </label>
          <label style={stacked}>
            <span style={belowLabel}>نام کاربری ربات تلگرام (بدون @)</span>
            <input
              type="text"
              id="jm-telegram-bot-username"
              value={telegramBotUsername ?? authSettingsRes.data?.telegramBotUsername ?? ''}
              onChange={(e) => setTelegramBotUsername(e.target.value)}
              disabled={!writable}
              placeholder="مثلاً JamioMusicBot"
              dir="ltr"
              style={input}
            />
          </label>
          <label style={stacked}>
            <span style={belowLabel}>توکن ربات تلگرام</span>
            <input
              type="password"
              id="jm-telegram-bot-token"
              value={telegramBotToken}
              onChange={(e) => setTelegramBotToken(e.target.value)}
              disabled={!writable}
              placeholder={authSettingsRes.data?.telegramBotTokenSet ? 'تنظیم شده — برای تغییر وارد کنید' : 'Telegram Bot Token'}
              dir="ltr"
              style={input}
            />
          </label>
          {writable && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <button style={btn} disabled={authSaving} onClick={() => void saveAuthSettings()}>
                {authSaving ? tr('loading') : 'ذخیره تنظیمات گوگل و تلگرام'}
              </button>
              {authFeedback && <span role="status" style={{ color: 'var(--accent)', fontSize: 13 }}>{authFeedback}</span>}
            </div>
          )}
        </div>
      </AdminSection>

      <AdminSection title="نسخه و آپدیت اپلیکیشن اندروید (Auto-Update)">
        <p style={{ ...muted, marginTop: 0 }}>
          انتشار نسخه جدید برای کاربران اپلیکیشن (نسخه‌هایی که پایین‌تر از Version Code باشند اعلان آپدیت درون‌برنامه‌ای می‌گیرند).
        </p>
        <ResourceMessage status={mobileRes.status} error={mobileRes.error} retry={mobileRes.retry} />
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
            <input
              type="number"
              value={mobCode ?? String(mobileRes.data?.mobileApp?.versionCode ?? 1)}
              onChange={(e) => setMobCode(e.target.value)}
              disabled={!writable}
              placeholder="Version Code (مثلاً 1)"
              aria-label="Version Code"
              style={input}
            />
            <input
              type="number"
              value={mobMinCode ?? String(mobileRes.data?.mobileApp?.minSupportedVersionCode ?? 1)}
              onChange={(e) => setMobMinCode(e.target.value)}
              disabled={!writable}
              placeholder="حداقل نسخه مجاز (اجباری)"
              aria-label="حداقل نسخه مجاز"
              title="کاربرانی که Version Code پایین‌تر از این عدد دارند مجبور به آپدیت می‌شوند"
              style={input}
            />
            <input
              type="text"
              value={mobName ?? mobileRes.data?.mobileApp?.versionName ?? '1.0.0'}
              onChange={(e) => setMobName(e.target.value)}
              disabled={!writable}
              placeholder="Version Name (مثلاً 1.0.0)"
              aria-label="Version Name"
              style={input}
            />
          </div>
          <input
            type="text"
            value={mobUrl ?? mobileRes.data?.mobileApp?.downloadUrl ?? 'https://kanzhe.ir/downloads/jamio-mobile.apk'}
            onChange={(e) => setMobUrl(e.target.value)}
            disabled={!writable}
            placeholder="لینک دانلود مستقیم APK"
            aria-label="لینک دانلود مستقیم APK"
            dir="ltr"
            style={input}
          />
          <input
            type="text"
            value={mobNotes ?? mobileRes.data?.mobileApp?.releaseNotes ?? ''}
            onChange={(e) => setMobNotes(e.target.value)}
            disabled={!writable}
            placeholder="توضیحات تغییرات نسخه جدید برای نمایش به کاربر..."
            aria-label="توضیحات تغییرات نسخه جدید"
            style={input}
          />
          {writable && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <button
                style={btn}
                disabled={mobSaving || mobileRes.status === 'loading' || mobileRes.status === 'idle' || mobileRes.data === null}
                onClick={() => void saveMobileApp()}
              >
                {mobSaving ? tr('loading') : 'ذخیره تنظیمات نسخه موبایل'}
              </button>
              {mobFeedback && <span role="status" style={{ color: 'var(--accent)', fontSize: 13 }}>{mobFeedback}</span>}
            </div>
          )}
        </div>
      </AdminSection>
      <AdminSection title="وضعیت سلامت رله استریم (EU Relay Health)">
        <ResourceMessage status={relayRes.status} error={relayRes.error} retry={relayRes.retry} />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'grid', gap: 4 }}>
            {relayRes.data ? (
              <>
                <div style={{ fontWeight: 700, color: relayRes.data.ok ? 'var(--accent)' : 'var(--danger-fg)' }}>
                  {relayRes.data.ok
                    ? `متصل و سالم (${relayRes.data.latencyMs ?? 0}ms — HTTP ${relayRes.data.status})`
                    : relayRes.data.configured
                      ? `خطا در اتصال (${relayRes.data.error ?? 'نامشخص'})`
                      : 'رله اروپا تنظیم نشده است'}
                </div>
                {relayRes.data.url && (
                  <div dir="ltr" style={{ fontSize: 12, color: 'var(--muted)' }}>{relayRes.data.url}</div>
                )}
              </>
            ) : (relayRes.status === 'loading' || relayRes.status === 'idle') ? (
              <span style={muted}>در حال بررسی وضعیت رله...</span>
            ) : null}
          </div>
          <button style={btnGhost} type="button" disabled={relayRes.status === 'loading'} onClick={() => relayRes.retry()}>
            بررسی مجدد اتصال رله
          </button>
        </div>
      </AdminSection>
    </AdminGate>
  );
}
