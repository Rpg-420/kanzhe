'use client';

/**
 * The one place a failed read becomes a sentence.
 *
 * Each failure class gets its own translated line (signed out, not allowed,
 * gone, offline, broken) plus a retry button, instead of a page sitting on
 * "loading…" forever.
 */
import type { MessageKey } from '@jamiomusic/core';
import { useLocale } from './i18n';
import type { ResourceStatus } from './use-resource';

const DEFAULT_MESSAGE: Partial<Record<ResourceStatus, MessageKey>> = {
  unauthorized: 'errUnauthorized',
  forbidden: 'errForbidden',
  notfound: 'errNotFound',
  offline: 'errOffline',
  error: 'errLoad',
};

export interface ResourceMessageProps {
  status: ResourceStatus;
  /** The server's own reason, shown small under the translated line. */
  error?: string | null;
  retry: () => void;
  /** Per-page overrides (e.g. the wrapped page has its own copy). */
  messages?: Partial<Record<ResourceStatus, MessageKey>>;
}

/** Renders nothing for the states that are not failures. */
export function ResourceMessage({ status, error, retry, messages }: ResourceMessageProps) {
  const { t } = useLocale();
  if (status === 'idle' || status === 'loading' || status === 'ok') return null;
  const key = messages?.[status] ?? DEFAULT_MESSAGE[status] ?? 'errLoad';
  return (
    <div role="alert" style={box}>
      <p style={{ margin: 0 }}>{t(key)}</p>
      {error && <p style={{ ...muted, margin: '4px 0 0' }} dir="auto">{error}</p>}
      <button onClick={retry} style={btn}>{t('retryAction')}</button>
    </div>
  );
}

const box: React.CSSProperties = {
  background: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: 12,
  padding: '14px 16px',
  margin: '18px 0',
  display: 'grid',
  gap: 10,
  justifyItems: 'start',
};
const muted: React.CSSProperties = { color: 'var(--muted)', fontSize: 12 };
const btn: React.CSSProperties = {
  background: 'var(--accent)',
  color: '#04211d',
  border: 'none',
  borderRadius: 8,
  padding: '7px 16px',
  fontWeight: 700,
  cursor: 'pointer',
  fontFamily: 'inherit',
};
