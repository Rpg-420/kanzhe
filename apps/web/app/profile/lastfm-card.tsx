'use client';

/**
 * Last.fm scrobbling card.
 *
 * Three real states, because the API distinguishes them:
 *  • `configured: false` - the server has no LASTFM_API_KEY/SECRET. Nothing the
 *    listener can do, so this is read-only text (a button here would be dead).
 *  • configured but not linked - the two-step authorise flow: `start` returns a
 *    Last.fm URL plus a request token; the page opens the URL, the listener
 *    approves there, then `complete { token }` stores the session key.
 *  • linked - username, queue health, an on/off switch and unlink.
 *
 * Failures always show the API's own `{ error }` text: `/me/lastfm/start` says
 * exactly why it refused (503 = not configured, 502 = Last.fm rejected us).
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { IconMusic } from '../components/Icons';
import { useLocale } from '../i18n';

interface LastfmCounts {
  pending: number;
  sent: number;
  failed: number;
}

interface LastfmState {
  configured: boolean;
  linked: boolean;
  username?: string;
  enabled?: boolean;
  lastError?: string | null;
  counts: LastfmCounts;
}

type Busy = 'start' | 'complete' | 'toggle' | 'unlink' | null;

const emptyCounts: LastfmCounts = { pending: 0, sent: 0, failed: 0 };

export function LastfmCard({ signedIn }: { signedIn: boolean }) {
  const { t, num } = useLocale();
  const [state, setState] = useState<LastfmState | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<Busy>(null);
  const [token, setToken] = useState('');
  const [awaiting, setAwaiting] = useState(false);

  const load = useCallback(async () => {
    if (!signedIn) return;
    setStatus('loading');
    const res = await api.get<LastfmState>('/me/lastfm');
    if (!res.ok || !res.data) {
      setStatus('error');
      setMessage(res.error ?? t('lastfmFailed'));
      return;
    }
    setState({ ...res.data, counts: res.data.counts ?? emptyCounts });
    setStatus('idle');
    setMessage('');
  }, [signedIn, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const start = async () => {
    if (busy) return;
    setBusy('start');
    setMessage('');
    setNote('');
    const res = await api.post<{ url: string; token: string }>('/me/lastfm/start');
    setBusy(null);
    if (!res.ok || !res.data) {
      setMessage(res.error ?? t('lastfmFailed'));
      return;
    }
    setToken(res.data.token);
    setAwaiting(true);
    window.open(res.data.url, '_blank', 'noopener,noreferrer');
  };

  const complete = async () => {
    const code = token.trim();
    if (!code || busy) return;
    setBusy('complete');
    setMessage('');
    const res = await api.post<{ username: string }>('/me/lastfm/complete', { token: code });
    setBusy(null);
    if (!res.ok || !res.data) {
      setMessage(res.error ?? t('lastfmFailed'));
      return;
    }
    setAwaiting(false);
    setToken('');
    setNote(t('lastfmLinkedAs', { username: res.data.username }));
    await load();
  };

  const setEnabled = async (enabled: boolean) => {
    if (busy) return;
    setBusy('toggle');
    setMessage('');
    const res = await api.patch<{ enabled: boolean }>('/me/lastfm', { enabled });
    setBusy(null);
    if (!res.ok) {
      setMessage(res.error ?? t('lastfmFailed'));
      return;
    }
    setState((prev) => (prev ? { ...prev, enabled } : prev));
  };

  const unlink = async () => {
    if (busy || !window.confirm(t('lastfmDisconnectConfirm'))) return;
    setBusy('unlink');
    setMessage('');
    const res = await api.del('/me/lastfm');
    setBusy(null);
    if (!res.ok) {
      setMessage(res.error ?? t('lastfmFailed'));
      return;
    }
    setAwaiting(false);
    setToken('');
    setNote(t('lastfmDisconnected'));
    await load();
  };

  const linked = Boolean(state?.configured && state.linked);

  return (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconMusic size={16} />{t('lastfmTitle')}</h3>
      </div>
      <p className="pf-muted">{t('lastfmDesc')}</p>

      {!signedIn && <p className="pf-muted">{t('lastfmNeedsLogin')}</p>}

      {signedIn && status === 'loading' && <p className="pf-muted">{t('loading')}</p>}

      {signedIn && status === 'error' && (
        <div className="pf-stack">
          <p className="pf-note pf-err" role="status" aria-live="polite">{message || t('msgGenericError')}</p>
          <div>
            <button type="button" className="btn-ghost" onClick={() => void load()}>{t('retryAction')}</button>
          </div>
        </div>
      )}

      {/* Configured by the operator or not - nothing the listener can do here. */}
      {signedIn && state && !state.configured && (
        <p className="pf-muted">{t('lastfmNotConfigured')}</p>
      )}

      {signedIn && state && state.configured && !state.linked && (
        <div className="pf-stack">
          <div>
            <button type="button" className="btn-primary" onClick={() => void start()} disabled={busy === 'start'}>
              {busy === 'start' ? t('lastfmConnectBusy') : t('lastfmConnect')}
            </button>
          </div>
          {awaiting && (
            <>
              <p className="pf-muted">{t('lastfmAuthorizeHint')}</p>
              <form
                className="pf-form"
                onSubmit={(e) => { e.preventDefault(); void complete(); }}
              >
                <label className="pf-field">
                  {t('lastfmTokenLabel')}
                  <input
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder={t('lastfmTokenLabel')}
                    autoComplete="off"
                    dir="ltr"
                    style={input}
                  />
                </label>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={!token.trim() || busy === 'complete'}
                  style={{ alignSelf: 'end' }}
                >
                  {busy === 'complete' ? t('lastfmCompleteBusy') : t('lastfmComplete')}
                </button>
              </form>
            </>
          )}
        </div>
      )}

      {linked && state && (
        <div className="pf-stack">
          <p style={{ margin: 0 }}>
            {t('lastfmLinkedAs', { username: state.username ?? t('dash') })}
          </p>
          <p className="pf-muted">
            {t('lastfmCounts', {
              pending: num(state.counts.pending),
              sent: num(state.counts.sent),
              failed: num(state.counts.failed),
            })}
          </p>
          {state.lastError && (
            <p className="pf-note pf-err">{t('lastfmLastError', { error: state.lastError })}</p>
          )}
          <div className="pf-form-actions">
            <button
              type="button"
              className={state.enabled ? 'btn-ghost liked' : 'btn-ghost'}
              onClick={() => void setEnabled(!state.enabled)}
              aria-pressed={Boolean(state.enabled)}
              disabled={busy === 'toggle'}
            >
              {state.enabled ? `${t('lastfmScrobbling')} · ${t('enabled')}` : `${t('lastfmScrobbling')} · ${t('disabled')}`}
            </button>
            <button type="button" className="btn-ghost" onClick={() => void unlink()} disabled={busy === 'unlink'}>
              {t('lastfmDisconnectAction')}
            </button>
          </div>
        </div>
      )}

      {message && status !== 'error' && (
        <p className="pf-note pf-err" role="status" aria-live="polite">{message}</p>
      )}
      {note && (
        <p className="pf-note" role="status" aria-live="polite">{note}</p>
      )}
    </section>
  );
}

// `t()` is typed by `MessageKey`, so a mistyped key is already a compile error;
// no runtime list of used keys is needed here.

const input: React.CSSProperties = {
  background: 'var(--bg)',
  border: '1px solid var(--border)',
  color: 'var(--fg)',
  borderRadius: 8,
  padding: '7px 10px',
  fontFamily: 'inherit',
};
