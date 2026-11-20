'use client';

/**
 * Compact per-row queue actions: one small button that opens a menu with
 * "Play next" and "Add to queue". It only calls the shared player's existing
 * methods (`queueNext` / `enqueue`) — no new engine API — so the same row can
 * live on the home list, a playlist or any future list surface.
 *
 * The popup closes on outside click, Escape, or after a choice so it never
 * lingers over the scrollable lists it lives in.
 */
import { useEffect, useRef, useState } from 'react';
import { type PlayerTrack, usePlayer } from './player';
import { useLocale } from './i18n';

export function TrackQueueMenu({ track, style }: { track: PlayerTrack; style?: React.CSSProperties }) {
  const player = usePlayer();
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <span ref={rootRef} style={{ position: 'relative', display: 'inline-flex', ...style }}>
      <button
        type="button"
        style={trigger}
        aria-label={t('queueAddAction')}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('queueAddAction')}
        onClick={() => setOpen((v) => !v)}
      >⋮</button>
      {open && (
        <span role="menu" style={menu}>
          <button type="button" role="menuitem" style={item} onClick={() => { player.queueNext(track); setOpen(false); }}>
            ⏭＋ {t('queueNextAction')}
          </button>
          <button type="button" role="menuitem" style={item} onClick={() => { player.enqueue(track); setOpen(false); }}>
            ＋ {t('queueAddAction')}
          </button>
        </span>
      )}
    </span>
  );
}

const trigger: React.CSSProperties = {
  background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)',
  borderRadius: 8, padding: '5px 9px', cursor: 'pointer', fontFamily: 'inherit', lineHeight: 1,
};
const menu: React.CSSProperties = {
  position: 'absolute', insetBlockStart: '100%', insetInlineEnd: 0, zIndex: 40,
  display: 'flex', flexDirection: 'column', minWidth: 160,
  background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8,
  boxShadow: '0 8px 24px rgba(0,0,0,.45)', padding: 4,
};
const item: React.CSSProperties = {
  background: 'transparent', color: 'var(--fg)', border: 'none', borderRadius: 6,
  padding: '7px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
  textAlign: 'start', whiteSpace: 'nowrap',
};
