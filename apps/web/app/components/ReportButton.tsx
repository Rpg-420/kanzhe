'use client';

/**
 * Small user-facing «گزارش تخلف» control. Posts to `POST /api/v1/reports`
 * and expands an inline form, so it fits inside lists without a portal.
 */
import { useState } from 'react';
import { api } from '../api';
import { useLocale } from '../i18n';

const REASONS = ['spam', 'abuse', 'copyright', 'other'] as const;
type Reason = (typeof REASONS)[number];

const REASON_KEYS = {
  spam: 'adminReportsReasonSpam',
  abuse: 'adminReportsReasonAbuse',
  copyright: 'adminReportsReasonCopyright',
  other: 'adminReportsReasonOther',
} as const;

const control: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--muted)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: '6px 10px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 12,
  minHeight: 44,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
};

const form: React.CSSProperties = {
  display: 'grid',
  gap: 8,
  background: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: 10,
  padding: 12,
  maxWidth: 340,
  textAlign: 'start',
};

const fieldStyle: React.CSSProperties = {
  background: 'var(--bg)',
  border: '1px solid var(--border)',
  color: 'var(--fg)',
  borderRadius: 8,
  padding: '8px 10px',
  fontFamily: 'inherit',
  fontSize: 12.5,
};

export function ReportButton({ targetType, targetId, label }: {
  targetType: 'track' | 'comment' | 'playlist' | 'user';
  targetId: string;
  label?: string;
}) {
  const { t: tr } = useLocale();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Reason>('spam');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<'sent' | 'already' | null>(null);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const res = await api.post<{ ok?: boolean; alreadyReported?: boolean }>('/reports', {
      targetType,
      targetId,
      reason,
      details,
    });
    setBusy(false);
    if (res.ok) {
      setOpen(false);
      setDone(res.data?.alreadyReported ? 'already' : 'sent');
      return;
    }
    setError(res.status === 401 ? tr('reportNeedLogin') : (res.error ?? tr('reportFailed')));
  }

  if (done) {
    return (
      <span role="status" style={{ color: 'var(--accent)', fontSize: 12 }}>
        {done === 'sent' ? tr('reportSent') : tr('reportAlready')}
      </span>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        style={control}
        aria-haspopup="dialog"
      >
        {label ?? tr('reportAction')}
      </button>
    );
  }

  return (
    <form onSubmit={submit} style={form} aria-label={tr('reportAction')}>
      <label style={{ display: 'grid', gap: 4, fontSize: 12 }}>
        <span style={{ color: 'var(--muted)' }}>{tr('reportReason')}</span>
        <select value={reason} onChange={(e) => setReason(e.target.value as Reason)} style={fieldStyle}>
          {REASONS.map((key) => (
            <option key={key} value={key}>{tr(REASON_KEYS[key])}</option>
          ))}
        </select>
      </label>
      <textarea
        value={details}
        onChange={(e) => setDetails(e.target.value)}
        placeholder={tr('reportDetailsPh')}
        aria-label={tr('reportDetailsPh')}
        maxLength={1000}
        rows={2}
        style={{ ...fieldStyle, resize: 'vertical' }}
      />
      {error && <p role="alert" style={{ margin: 0, color: 'var(--danger-fg)', fontSize: 12 }}>{error}</p>}
      <span style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
        <button type="button" onClick={() => { setOpen(false); setError(''); }} style={control}>
          {tr('reportCancel')}
        </button>
        <button
          type="submit"
          disabled={busy}
          style={{ ...control, background: 'var(--accent-soft)', color: 'var(--accent-text, var(--accent))', borderColor: 'var(--accent)' }}
        >
          {busy ? tr('loading') : tr('reportSubmit')}
        </button>
      </span>
    </form>
  );
}
