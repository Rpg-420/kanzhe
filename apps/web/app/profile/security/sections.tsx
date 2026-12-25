'use client';

/**
 * The three independent cards on the security page. State and API calls stay in
 * the parent; these sections only render them using the Kanzhe Pro card language
 * so the security screen matches `/profile`.
 */
import { useState, type FormEvent } from 'react';
import { useLocale } from '../../i18n';
import { IconCheck, IconClock, IconKey, IconLock, IconShield } from '../../components/Icons';
import QrSvg from '../../qr/QrSvg';

export interface TotpSetup {
  otpauthUri: string;
  secret: string;
  digits?: number;
  period?: number;
  enabled?: boolean;
}

export interface UserSession {
  id: string;
  createdAt: string;
  expiresAt: string;
}

const SESSIONS_PREVIEW = 5;

function IconCopySmall() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

export function TotpSetupPanel({
  setup, code, copied, busy, enabled, loadFailed, stepUp,
  onStepUp, onCode, onConfirm, onCancel, onCopy, onStart, onDisable, onRetry,
}: {
  setup: TotpSetup | null;
  code: string;
  copied: string;
  busy: string;
  enabled: boolean | null;
  loadFailed: boolean;
  stepUp: string;
  onStepUp: (value: string) => void;
  onCode: (code: string) => void;
  onConfirm: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  onCopy: (value: string, label: string) => void;
  onStart: () => void;
  onDisable: () => void;
  onRetry: () => void;
}) {
  const { t: tr } = useLocale();
  return (
    <section className="pref-card sec-card" aria-labelledby="sec-totp-title">
      <div className="sec-card-head">
        <div>
          <h2 id="sec-totp-title">
            <IconShield size={17} />
            <span>{tr('secTotpTitle')}</span>
          </h2>
          <p className="pf-muted" style={{ marginTop: 4 }}>{tr('secTotpDesc')}</p>
        </div>
        {enabled !== null && !loadFailed && (
          <span className={`sec-status${enabled ? ' is-on' : ''}`}>
            {enabled ? tr('secOn') : tr('secOff')}
          </span>
        )}
      </div>

      {loadFailed ? (
        <div className="sec-banner is-error" role="alert">
          {tr('secLoadFailed')}{' '}
          <button type="button" className="pf-link" style={{ background: 'none', border: 0, cursor: 'pointer', fontFamily: 'inherit', padding: '0 4px' }} onClick={onRetry}>
            {tr('secRetry')}
          </button>
        </div>
      ) : enabled === null ? (
        <div className="pf-stack" role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="kz-skel" style={{ height: 42, width: '52%' }} />
        </div>
      ) : null}

      {setup && (
        <div className="sec-totp-grid">
          <div className="sec-qr-col">
            <div className="sec-qr-frame">
              <QrSvg value={setup.otpauthUri} size={176} title={tr('secQrLabel')} />
            </div>
            <span className="pf-muted" style={{ fontSize: 11, textAlign: 'center', maxWidth: 196 }}>{tr('secQrLabel')}</span>
          </div>

          <div className="sec-setup-col">
            <p className="sec-step-title">{tr('secSetupTitle')}</p>

            <div>
              <span className="sec-label">{tr('secUriLabel')}</span>
              <div className="sec-copy-row">
                <code dir="ltr" className="sec-code">{setup.otpauthUri}</code>
                <button type="button" className="sec-copy-btn" onClick={() => onCopy(setup.otpauthUri, 'uri')}>
                  {copied === 'uri' ? <IconCheck size={14} /> : <IconCopySmall />}
                  <span>{copied === 'uri' ? tr('secCopied') : tr('secCopy')}</span>
                </button>
              </div>
            </div>

            <div>
              <span className="sec-label">{tr('secSecretLabel')}</span>
              <div className="sec-copy-row">
                <code dir="ltr" className="sec-code">{setup.secret}</code>
                <button type="button" className="sec-copy-btn" onClick={() => onCopy(setup.secret, 'secret')}>
                  {copied === 'secret' ? <IconCheck size={14} /> : <IconCopySmall />}
                  <span>{copied === 'secret' ? tr('secCopied') : tr('secCopy')}</span>
                </button>
              </div>
            </div>

            <div className="sec-manual">
              <b>{tr('secManualTitle')}</b>
              <ol>
                <li>{tr('secManual1')}</li>
                <li>{tr('secManual2')}</li>
                <li>{tr('secManual3')}</li>
              </ol>
            </div>

            <form onSubmit={onConfirm} className="sec-confirm-bar">
              <span className="sec-step-title">{tr('secConfirmTitle')}</span>
              <div className="sec-confirm-row">
                <input
                  value={code}
                  onChange={(event) => onCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="••••••"
                  aria-label={tr('secCodeLabel')}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  dir="ltr"
                  maxLength={6}
                  required
                  className="sec-input sec-otp-input"
                />
                <button type="submit" className="btn-primary" disabled={busy === 'confirm' || !/^\d{6}$/.test(code)} aria-busy={busy === 'confirm'}>
                  {busy === 'confirm' ? tr('secConfirmBusy') : tr('secConfirm')}
                </button>
                <button type="button" className="btn-ghost" onClick={onCancel} disabled={busy !== ''}>
                  {tr('secCancel')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {!setup && enabled === false && (
        <div className="sec-btn-row">
          <button type="button" className="btn-primary" onClick={onStart} disabled={busy !== '' || loadFailed} aria-busy={busy === 'setup'}>
            <IconShield size={15} />
            <span>{busy === 'setup' ? tr('secStartBusy') : tr('secStart')}</span>
          </button>
        </div>
      )}

      {!setup && enabled === true && (
        <div className="sec-disable-form">
          <label htmlFor="sec-stepup-totp" className="sec-field">
            <span>{tr('secStepUpLabel')}</span>
            <input
              id="sec-stepup-totp"
              name="totp_disable_stepup"
              value={stepUp}
              onChange={(event) => onStepUp(event.target.value)}
              type="password"
              autoComplete="current-password"
              dir="ltr"
              className="sec-input"
            />
          </label>
          <button type="button" className="btn-ghost" onClick={onDisable} disabled={busy !== ''} aria-busy={busy === 'disable'}>
            {busy === 'disable' ? tr('secDisableBusy') : tr('secDisable')}
          </button>
        </div>
      )}
    </section>
  );
}

export function SessionsPanel({
  sessions, sessionsLoaded, sessionsFailed, busy, onRevoke, onRetry,
}: {
  sessions: UserSession[];
  sessionsLoaded: boolean;
  sessionsFailed: boolean;
  busy: string;
  onRevoke: (id: string) => void;
  onRetry: () => void;
}) {
  const { t: tr, date, num } = useLocale();
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? sessions : sessions.slice(0, SESSIONS_PREVIEW);
  const hasMore = sessions.length > SESSIONS_PREVIEW;

  return (
    <section className="pref-card sec-card" aria-labelledby="sec-sessions-title">
      <div className="sec-card-head">
        <div>
          <h2 id="sec-sessions-title">
            <IconClock size={17} />
            <span>{tr('secSessionsTitle')}</span>
          </h2>
          <p className="pf-muted" style={{ marginTop: 4 }}>{tr('secSessionsDesc')}</p>
        </div>
        {sessionsLoaded && (
          <span className="ph-chip">{num(sessions.length)}</span>
        )}
      </div>

      {sessionsFailed ? (
        <div className="sec-banner is-error" role="alert">
          {tr('secSessionsFailed')}{' '}
          <button type="button" className="pf-link" style={{ background: 'none', border: 0, cursor: 'pointer', fontFamily: 'inherit', padding: '0 4px' }} onClick={onRetry}>
            {tr('secRetry')}
          </button>
        </div>
      ) : !sessionsLoaded ? (
        <div className="pf-stack" role="status" aria-live="polite" aria-label={tr('secSessionsLoading')}>
          <div className="kz-skel" style={{ height: 48 }} />
          <div className="kz-skel" style={{ height: 48 }} />
          <div className="kz-skel" style={{ height: 48 }} />
        </div>
      ) : sessions.length === 0 ? (
        <p className="pf-muted">{tr('secNoSessions')}</p>
      ) : (
        <>
          <ul className="sec-sessions">
            {visible.map((session) => (
              <li key={session.id} className="sec-session-row">
                <div className="sec-session-main">
                  <span className="sec-session-icon" aria-hidden="true">
                    <IconKey size={14} />
                  </span>
                  <div className="sec-session-meta">
                    <span>{tr('secCreatedAt')} {date(session.createdAt)}</span>
                    <small>{tr('secExpiresAt')} {date(session.expiresAt)}</small>
                  </div>
                </div>
                <button
                  type="button"
                  className="sec-revoke-btn"
                  onClick={() => onRevoke(session.id)}
                  disabled={busy !== ''}
                  aria-busy={busy === `session:${session.id}`}
                >
                  {busy === `session:${session.id}` ? tr('secRevokeBusy') : tr('secRevoke')}
                </button>
              </li>
            ))}
          </ul>
          {hasMore && (
            <div className="sec-sessions-foot">
              <button type="button" className="pf-mini" onClick={() => setExpanded((v) => !v)}>
                {expanded ? tr('pfShowLess') : tr('pfShowAll', { n: num(sessions.length) })}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function DangerZonePanel({
  phrase, onPhrase, stepUp, onStepUp, onSubmit, busy, confirmPhrase,
}: {
  phrase: string;
  onPhrase: (phrase: string) => void;
  stepUp: string;
  onStepUp: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  busy: string;
  confirmPhrase: string;
}) {
  const { t: tr } = useLocale();
  return (
    <section className="pref-card sec-card sec-danger-card" aria-labelledby="sec-danger-title">
      <div className="sec-card-head">
        <div>
          <h2 id="sec-danger-title">
            <IconLock size={17} />
            <span>{tr('secDangerTitle')}</span>
          </h2>
          <p className="pf-muted" style={{ marginTop: 4 }}>{tr('secDangerDesc')}</p>
        </div>
      </div>

      <form onSubmit={onSubmit} className="pf-stack" style={{ gap: 12 }} autoComplete="off">
        <div className="sec-danger-grid">
          <label htmlFor="sec-danger-phrase" className="sec-field">
            <span>{tr('secDangerLabel')}</span>
            <input
              id="sec-danger-phrase"
              name="account_delete_confirm_phrase"
              value={phrase}
              onChange={(event) => onPhrase(event.target.value)}
              placeholder={tr('secDangerPlaceholder')}
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              className="sec-input"
            />
          </label>
          <label htmlFor="sec-stepup-danger" className="sec-field">
            <span>{tr('secStepUpLabel')}</span>
            <input
              id="sec-stepup-danger"
              name="account_delete_stepup"
              value={stepUp}
              onChange={(event) => onStepUp(event.target.value)}
              type="password"
              autoComplete="new-password"
              dir="ltr"
              className="sec-input"
            />
          </label>
        </div>
        <div className="sec-danger-actions">
          <button
            type="submit"
            disabled={busy !== '' || phrase !== confirmPhrase || !stepUp.trim()}
            aria-busy={busy === 'delete-account'}
            className="sec-danger-btn"
          >
            {busy === 'delete-account' ? tr('secDangerBusy') : tr('secDangerAction')}
          </button>
        </div>
      </form>
    </section>
  );
}
