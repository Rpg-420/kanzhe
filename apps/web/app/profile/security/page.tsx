'use client';

/**
 * /profile/security — TOTP enrolment, account export and session management.
 *
 * All four endpoints come from `apps/api/src/account.ts` (registered under the
 * `/api/v1` prefix by the shared api client):
 *   POST   /me/totp/setup   -> { otpauthUri, secret, enabled, digits, period }
 *   POST   /me/totp/confirm -> { ok, enabled }   (body { code })
 *   DELETE /me/totp         -> { ok, enabled }
 *   GET    /me/sessions     -> { sessions: [{ id, createdAt, expiresAt }] }
 *   DELETE /me/sessions/:id -> { ok, removed }
 *   GET    /me/account/export -> JSON attachment (raw fetch, needs the token)
 *   DELETE /me/account       -> { ok, removed }  (body { confirm: 'DELETE MY ACCOUNT' })
 *
 * The otpauth URI is rendered as a real, locally generated QR code (see
 * `app/qr/QrSvg.tsx`) plus the copyable provisioning URI, the one-time plaintext
 * secret and explicit manual steps. QR encoding runs entirely in the browser
 * so the secret never leaves the device. All copy comes from the shared
 * message catalog so the page follows the visitor's locale.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import {
  Button,
  Card,
  PageHeader,
  SectionTitle,
  mutedText,
  pageWrap,
} from '@jamiomusic/ui';
import { API, api, authHeaders } from '../../api';
import { LocaleToggle, useLocale } from '../../i18n';
import { useConfirm } from '../../components/confirm-dialog';
import { TotpSetupPanel, SessionsPanel, DangerZonePanel, type TotpSetup, type UserSession } from './sections';
import { storageGet, storageRemove } from '../../storage';
import { clearPrivateServiceWorkerCaches } from '../../sw-client';

/** The server accepts erasure only with this exact phrase (no trim/case folding). */
const DELETE_PHRASE = 'DELETE MY ACCOUNT';

/** `/auth/me` puts the user under `user`; accept a flat field too. */
interface MePayload {
  totpEnabled?: boolean;
  user?: { totpEnabled?: boolean };
}

const totpEnabledFrom = (payload: MePayload | null): boolean | null => {
  const value = payload?.totpEnabled ?? payload?.user?.totpEnabled;
  return typeof value === 'boolean' ? value : null;
};

/** Step-up takes either the current password or a fresh 6-digit TOTP code. */
function stepUpBody(value: string): Record<string, string> {
  const trimmed = value.trim();
  // The API checks `password` first, then `code` when 2FA is on. Sending the
  // value as a password and also as a code when it is 6 digits covers both a
  // numeric password and a verification code.
  return /^\d{6}$/.test(trimmed) ? { password: value, code: trimmed } : { password: value };
}

/** The API answers 403 with `{ stepUpRequired: true }` when a password/code is needed. */
function stepUpRequired(res: { status: number; body: unknown }): boolean {
  if (res.status !== 403) return false;
  const body = res.body;
  return Boolean(body && typeof body === 'object' && (body as { stepUpRequired?: unknown }).stepUpRequired === true);
}

/** Copy with a textarea fallback for browsers without the async clipboard API. */
async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export default function SecurityPage() {
  const { t: tr } = useLocale();
  const { confirm, dialog } = useConfirm();

  const [token, setToken] = useState<string | null>(null);
  const [tokenReady, setTokenReady] = useState(false);
  // null = still reading /auth/me; never render «disabled» before we know.
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [code, setCode] = useState('');
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [sessionsFailed, setSessionsFailed] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState('');
  const [stepUp, setStepUp] = useState('');
  const [deletePhrase, setDeletePhrase] = useState('');

  useEffect(() => {
    const sync = () => {
      setToken(storageGet('jm_token'));
      setTokenReady(true);
    };
    sync();
    window.addEventListener('jm-auth-changed', sync);
    return () => window.removeEventListener('jm-auth-changed', sync);
  }, []);

  const load = useCallback(async () => {
    setLoadFailed(false);
    setSessionsFailed(false);
    setEnabled(null);
    setSessionsLoaded(false);
    const [me, list] = await Promise.all([
      api.get<MePayload>('/auth/me'),
      api.get<{ sessions: UserSession[] }>('/me/sessions'),
    ]);
    if (me.ok) {
      setEnabled(totpEnabledFrom(me.data));
    } else {
      setEnabled(null);
      setLoadFailed(true);
    }
    if (list.ok) {
      setSessions(list.data?.sessions ?? []);
      setSessionsLoaded(true);
      setSessionsFailed(false);
    } else {
      setSessions([]);
      setSessionsLoaded(false);
      setSessionsFailed(true);
    }
  }, []);

  useEffect(() => { if (token) void load(); }, [token, load]);

  const needStepUp = tr('secStepUpRequired');
  const stepUpFailed = tr('secStepUpRejected');

  const say = (text: string, isError = false) => {
    setMessage(text);
    setFailed(isError);
  };

  const startSetup = async () => {
    if (enabled && !await confirm(tr('secRestartConfirm'))) return;
    if (enabled && !stepUp.trim()) { say(needStepUp, true); return; }
    setBusy('setup');
    say('');
    const res = await api.post<TotpSetup>(
      '/me/totp/setup',
      enabled ? stepUpBody(stepUp) : undefined,
    );
    setBusy('');
    if (!res.ok || !res.data?.otpauthUri || !res.data.secret) {
      say(stepUpRequired(res) ? (res.error ?? stepUpFailed) : (res.error ?? tr('secGenericError')), true);
      return;
    }
    setSetup(res.data);
    setCode('');
    setCopied('');
    // The server keeps an existing enrolment active until the new secret is confirmed.
    if (typeof res.data.enabled === 'boolean') setEnabled(res.data.enabled);
    setStepUp('');
    say('');
  };

  const confirmCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = code.trim();
    if (!/^\d{6}$/.test(value)) { say(tr('secBadCode'), true); return; }
    setBusy('confirm');
    say('');
    const res = await api.post<{ ok?: boolean; enabled?: boolean }>('/me/totp/confirm', { code: value });
    setBusy('');
    if (!res.ok) { say(res.error ?? tr('secGenericError'), true); return; }
    setEnabled(true);
    setSetup(null);
    setCode('');
    setCopied('');
    say(tr('secEnabled'));
  };

  const disableTotp = async () => {
    if (!stepUp.trim()) { say(needStepUp, true); return; }
    if (!await confirm(tr('secDisableConfirm'))) return;
    setBusy('disable');
    say('');
    const res = await api.del<{ ok?: boolean; enabled?: boolean }>('/me/totp', stepUpBody(stepUp));
    setBusy('');
    if (!res.ok) {
      say(stepUpRequired(res) ? (res.error ?? stepUpFailed) : (res.error ?? tr('secGenericError')), true);
      return;
    }
    setEnabled(false);
    setSetup(null);
    setCode('');
    setCopied('');
    setStepUp('');
    say(tr('secDisabled'));
  };

  const loading = busy === 'export';

  const exportAccount = async () => {
    setBusy('export');
    say('');
    try {
      const res = await fetch(`${API}/api/v1/me/account/export`, { headers: authHeaders(), signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (blob.size === 0) throw new Error('Empty export');
      const url = URL.createObjectURL(blob);
      const matched = /filename="?([^";]+)"?/i.exec(res.headers.get('content-disposition') ?? '');
      const headerName = matched?.[1]?.trim() ?? '';
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = headerName.length === 0
        ? `kanzhe-account-${new Date().toISOString().slice(0, 10)}.json`
        : headerName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      say(tr('secExportReady'));
    } catch {
      say(tr('secExportFailed'), true);
    } finally {
      setBusy('');
    }
  };

  const revokeSession = async (id: string) => {
    if (!await confirm(tr('secRevokeConfirm'))) return;
    setBusy(`session:${id}`);
    say('');
    const res = await api.del<{ ok?: boolean; removed?: number }>(`/me/sessions/${encodeURIComponent(id)}`);
    setBusy('');
    if (!res.ok) { say(res.error ?? tr('secRevokeFailed'), true); return; }
    setSessions((current) => current.filter((item) => item.id !== id));
    say(tr('secRevoked'));
  };

  /**
   * Irreversible: typed phrase + a final dialog guard the real erasure call.
   * `api.del` attaches the bearer token (auth headers) and sends the JSON body.
   * On success we drop every local auth trace and navigate home; the deleted
   * session is already gone server-side, so nothing can silently re-auth.
   */
  const deleteAccount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (deletePhrase !== DELETE_PHRASE) { say(tr('secDangerMismatch'), true); return; }
    if (!stepUp.trim()) { say(needStepUp, true); return; }
    if (!await confirm(tr('secDangerFinalConfirm'))) return;
    setBusy('delete-account');
    say('');
    const res = await api.del<{ ok?: boolean }>('/me/account', {
      confirm: DELETE_PHRASE,
      ...stepUpBody(stepUp),
    });
    if (!res.ok) {
      setBusy('');
      say(stepUpRequired(res) ? (res.error ?? stepUpFailed) : (res.error ?? tr('secDangerFailed')), true);
      return;
    }
    say(tr('secDangerSuccess'));
    clearPrivateServiceWorkerCaches();
    storageRemove('jm_token');
    storageRemove('jm_profile');
    window.dispatchEvent(new Event('jm-auth-changed'));
    window.location.assign('/');
  };

  const copy = async (value: string, label: string) => {
    setCopied('');
    const ok = await copyText(value);
    if (ok) { setCopied(label); say(''); }
    else say(tr('secCopyFailed'), true);
  };

  const header = (
    <PageHeader
      title={tr('secTitle')}
      right={(
        <span style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <LocaleToggle />
          <Link href="/profile" style={{ color: 'var(--accent)' }}>{tr('secBackProfile')}</Link>
          <Link href="/" style={{ color: 'var(--accent)' }}>{tr('secBackPlayer')}</Link>
        </span>
      )}
    />
  );

  return (
    <main id="main" style={pageWrap}>
      {header}
      {!tokenReady ? (
        <Card>
          <div style={{ display: 'grid', gap: 10 }} role="status" aria-live="polite" aria-label={tr('loading')}>
            <div className="jm-skeleton" style={{ height: 22, width: '40%' }} />
            <div className="jm-skeleton" style={{ height: 72 }} />
          </div>
        </Card>
      ) : !token ? (
        <Card>
          <p style={mutedText}>{tr('secLoginRequired')}</p>
          <Link href="/" style={{ color: 'var(--accent)' }}>{tr('secBackPlayer')}</Link>
        </Card>
      ) : (
        <>
          <TotpSetupPanel
            setup={setup}
            code={code}
            copied={copied}
            busy={busy}
            enabled={enabled}
            loadFailed={loadFailed}
            stepUp={stepUp}
            onStepUp={setStepUp}
            onCode={setCode}
            onConfirm={(event) => { void confirmCode(event); }}
            onCancel={() => { setSetup(null); setCode(''); setCopied(''); setStepUp(''); say(''); }}
            onCopy={(value, label) => void copy(value, label)}
            onStart={() => void startSetup()}
            onDisable={() => void disableTotp()}
            onRetry={() => void load()}
          />

          <Card>
            <SectionTitle>{tr('secExportTitle')}</SectionTitle>
            <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>{tr('secExportDesc')}</p>
            <Button onClick={() => void exportAccount()} disabled={busy !== ''} aria-busy={loading}>
              {loading ? tr('secExportBusy') : tr('secExportAction')}
            </Button>
            <p style={{ ...mutedText, fontSize: 12, marginBottom: 0 }}>
              <Link href="/profile" style={{ color: 'var(--accent)' }}>{tr('secBackProfile')}</Link>
            </p>
          </Card>

          <SessionsPanel
            sessions={sessions}
            sessionsLoaded={sessionsLoaded}
            sessionsFailed={sessionsFailed}
            busy={busy}
            onRevoke={(id) => void revokeSession(id)}
            onRetry={() => void load()}
          />

          <DangerZonePanel
            phrase={deletePhrase}
            onPhrase={setDeletePhrase}
            stepUp={stepUp}
            onStepUp={setStepUp}
            onSubmit={(event) => { void deleteAccount(event); }}
            busy={busy}
            confirmPhrase={DELETE_PHRASE}
          />

          {message && (
            <p
              role={failed ? 'alert' : 'status'}
              aria-live={failed ? 'assertive' : 'polite'}
              style={{ color: failed ? 'var(--danger-fg)' : 'var(--accent)', marginBottom: 0 }}
            >
              {message}
            </p>
          )}
        </>
      )}
      {dialog}
    </main>
  );
}
