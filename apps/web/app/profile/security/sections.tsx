'use client';

/**
 * The three independent cards on the security page. State and API calls stay in
 * the parent; these sections only render it, which keeps the page's form logic
 * in one place while shrinking its JSX considerably.
 */
import type { FormEvent } from 'react';
import { Button, Card, SectionTitle, field, mutedText } from '@jamiomusic/ui';
import { useLocale } from '../../i18n';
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

const codeBox: React.CSSProperties = {
  background: 'var(--bg)',
  border: '1px dashed var(--accent)',
  borderRadius: 8,
  padding: '8px 10px',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 12,
  overflowWrap: 'anywhere',
  margin: '4px 0',
};

const stepUpLabel: React.CSSProperties = { fontSize: 12, display: 'grid', gap: 4 };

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
    <Card>
      <SectionTitle>{tr('secTotpTitle')}</SectionTitle>
      <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>{tr('secTotpDesc')}</p>
      {loadFailed ? (
        <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 12 }}>
          {tr('secLoadFailed')}{' '}
          <button
            type="button"
            onClick={onRetry}
            style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontFamily: 'inherit', padding: '8px 4px', minHeight: 44 }}
          >
            {tr('secRetry')}
          </button>
        </p>
      ) : enabled === null ? (
        <div style={{ display: 'grid', gap: 8 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 20, width: '55%' }} />
        </div>
      ) : (
        <p style={{ color: enabled ? 'var(--accent)' : 'var(--muted)', fontWeight: 700, marginTop: 0 }}>
          {enabled ? tr('secOn') : tr('secOff')}
        </p>
      )}

      {setup && (
        <div style={{ display: 'grid', gap: 6, margin: '10px 0 14px' }}>
          <b style={{ fontSize: 14 }}>{tr('secSetupTitle')}</b>
          <span style={{ fontSize: 12 }}>{tr('secQrLabel')}</span>
          <div style={{ display: 'flex', justifyContent: 'center', background: 'var(--qr-bg)', borderRadius: 8, padding: 8 }}>
            <QrSvg value={setup.otpauthUri} size={192} title={tr('secQrLabel')} />
          </div>
          <span style={{ fontSize: 12 }}>{tr('secUriLabel')}</span>
          <code dir="ltr" style={codeBox}>{setup.otpauthUri}</code>
          <button type="button" onClick={() => onCopy(setup.otpauthUri, 'uri')} style={{ ...field, width: 'auto', cursor: 'pointer', minHeight: 44 }}>
            {copied === 'uri' ? tr('secCopied') : tr('secCopy')}
          </button>
          <span style={{ fontSize: 12 }}>{tr('secSecretLabel')}</span>
          <code dir="ltr" style={codeBox}>{setup.secret}</code>
          <button type="button" onClick={() => onCopy(setup.secret, 'secret')} style={{ ...field, width: 'auto', cursor: 'pointer', minHeight: 44 }}>
            {copied === 'secret' ? tr('secCopied') : tr('secCopy')}
          </button>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            <b>{tr('secManualTitle')}</b>
            <ol style={{ margin: '4px 0', paddingInlineStart: 20 }}>
              <li>{tr('secManual1')}</li>
              <li>{tr('secManual2')}</li>
              <li>{tr('secManual3')}</li>
            </ol>
          </div>
          <b style={{ fontSize: 14 }}>{tr('secConfirmTitle')}</b>
          <form onSubmit={onConfirm} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            <input
              value={code}
              onChange={(event) => onCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder={tr('secCodeLabel')}
              aria-label={tr('secCodeLabel')}
              inputMode="numeric"
              autoComplete="one-time-code"
              dir="ltr"
              maxLength={6}
              required
              style={{ ...field, width: 150, letterSpacing: 4 }}
            />
            <Button type="submit" disabled={busy === 'confirm' || !/^\d{6}$/.test(code)} aria-busy={busy === 'confirm'}>
              {busy === 'confirm' ? tr('secConfirmBusy') : tr('secConfirm')}
            </Button>
            <Button variant="ghost" onClick={onCancel} disabled={busy !== ''}>
              {tr('secCancel')}
            </Button>
          </form>
        </div>
      )}

      {!setup && enabled === false && (
        <Button onClick={onStart} disabled={busy !== '' || loadFailed} aria-busy={busy === 'setup'}>
          {busy === 'setup' ? tr('secStartBusy') : tr('secStart')}
        </Button>
      )}
      {!setup && enabled === true && (
        <div style={{ display: 'grid', gap: 8, maxWidth: 380 }}>
          <label htmlFor="sec-stepup-totp" style={stepUpLabel}>
            {tr('secStepUpLabel')}
            <input
              id="sec-stepup-totp"
              value={stepUp}
              onChange={(event) => onStepUp(event.target.value)}
              type="password"
              autoComplete="current-password"
              dir="ltr"
              style={field}
            />
          </label>
          <Button variant="ghost" onClick={onDisable} disabled={busy !== ''} aria-busy={busy === 'disable'}>
            {busy === 'disable' ? tr('secDisableBusy') : tr('secDisable')}
          </Button>
        </div>
      )}
    </Card>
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
  const { t: tr, date } = useLocale();
  return (
    <Card>
      <SectionTitle>{tr('secSessionsTitle')}</SectionTitle>
      <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>{tr('secSessionsDesc')}</p>
      {sessionsFailed ? (
        <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 12 }}>
          {tr('secSessionsFailed')}{' '}
          <button
            type="button"
            onClick={onRetry}
            style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontFamily: 'inherit', padding: '8px 4px', minHeight: 44 }}
          >
            {tr('secRetry')}
          </button>
        </p>
      ) : !sessionsLoaded ? (
        <div style={{ display: 'grid', gap: 8 }} role="status" aria-live="polite" aria-label={tr('secSessionsLoading')}>
          <div className="jm-skeleton" style={{ height: 44 }} />
          <div className="jm-skeleton" style={{ height: 44 }} />
        </div>
      ) : sessions.length === 0 ? (
        <p style={mutedText}>{tr('secNoSessions')}</p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
          {sessions.map((session) => (
            <li key={session.id} style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', border: '1px solid var(--border)', borderRadius: 10, padding: '8px 10px' }}>
              <span style={{ fontSize: 12 }}>
                {tr('secCreatedAt')} {date(session.createdAt)} · {tr('secExpiresAt')} {date(session.expiresAt)}
              </span>
              <Button
                variant="ghost"
                onClick={() => onRevoke(session.id)}
                disabled={busy !== ''}
                aria-busy={busy === `session:${session.id}`}
              >
                {busy === `session:${session.id}` ? tr('secRevokeBusy') : tr('secRevoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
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
    <Card style={{ borderColor: 'var(--danger)' }}>
      <SectionTitle style={{ color: 'var(--danger-fg)' }}>{tr('secDangerTitle')}</SectionTitle>
      <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>{tr('secDangerDesc')}</p>
      <form onSubmit={onSubmit} style={{ display: 'grid', gap: 8 }}>
        <label style={{ fontSize: 12, display: 'grid', gap: 4 }}>
          {tr('secDangerLabel')}
          <input
            value={phrase}
            onChange={(event) => onPhrase(event.target.value)}
            placeholder={tr('secDangerPlaceholder')}
            aria-label={tr('secDangerLabel')}
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            style={field}
          />
        </label>
        <label htmlFor="sec-stepup-danger" style={stepUpLabel}>
          {tr('secStepUpLabel')}
          <input
            id="sec-stepup-danger"
            value={stepUp}
            onChange={(event) => onStepUp(event.target.value)}
            type="password"
            autoComplete="current-password"
            dir="ltr"
            style={field}
          />
        </label>
        <Button
          type="submit"
          disabled={busy !== '' || phrase !== confirmPhrase || !stepUp.trim()}
          aria-busy={busy === 'delete-account'}
          style={{ background: 'var(--danger)', color: 'var(--danger-fg)', width: 'fit-content', minHeight: 44 }}
        >
          {busy === 'delete-account' ? tr('secDangerBusy') : tr('secDangerAction')}
        </Button>
      </form>
    </Card>
  );
}
