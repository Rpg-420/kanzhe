'use client';

/**
 * A tiny in-app replacement for `window.confirm`.
 *
 * Native confirms are not rendered by the webview on every desktop target and
 * cannot be styled for RTL, so the security page asks through this hook instead.
 * It reuses `useDialog` for Escape / focus-trap / focus-return behaviour and
 * resolves a promise so callers keep their existing `if (!await confirm(...))`
 * control flow.
 */
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { btnGhost, btnSolid, surface } from '@jamiomusic/ui';
import { useLocale } from '../i18n';
import { useDialog } from '../use-dialog';

interface Pending {
  message: string;
  resolve: (ok: boolean) => void;
}

export function useConfirm(): { confirm: (message: string) => Promise<boolean>; dialog: ReactNode } {
  const { t } = useLocale();
  const [pending, setPending] = useState<Pending | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const confirm = useCallback((message: string): Promise<boolean> =>
    new Promise<boolean>((resolve) => setPending({ message, resolve })), []);

  const answer = useCallback((ok: boolean) => {
    setPending((current) => {
      current?.resolve(ok);
      return null;
    });
  }, []);

  useDialog(ref, pending !== null, () => answer(false));

  const dialog = pending && (
    <div style={backdrop} onMouseDown={(e) => { if (e.target === e.currentTarget) answer(false); }}>
      <div
        ref={ref}
        role="alertdialog"
        aria-modal="true"
        aria-label={pending.message}
        tabIndex={-1}
        style={{ ...surface, maxWidth: 440, width: 'calc(100% - 32px)' }}
      >
        <p style={{ margin: '0 0 16px' }}>{pending.message}</p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button type="button" style={btnGhost} onClick={() => answer(false)}>{t('cancel')}</button>
          <button type="button" style={btnSolid} onClick={() => answer(true)} autoFocus>{t('confirmAction')}</button>
        </div>
      </div>
    </div>
  );

  return { confirm, dialog };
}

const backdrop: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 200,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'color-mix(in srgb, var(--bg) 78%, transparent)',
  padding: 16,
};
