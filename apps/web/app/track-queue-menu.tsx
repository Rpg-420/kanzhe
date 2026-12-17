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
import { IconDots, IconNext, IconPlus } from './components/Icons';

export function TrackQueueMenu({ track, style }: { track: PlayerTrack; style?: React.CSSProperties }) {
  const player = usePlayer();
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (open) itemRefs.current[active]?.focus();
  }, [open, active]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const openMenu = (index: number) => {
    setActive(index);
    setOpen(true);
  };

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLSpanElement>) => {
    if (e.key === 'Tab') {
      setOpen(false);
      return;
    }
    let target: number | null = null;
    if (e.key === 'ArrowDown') target = (active + 1) % 2;
    else if (e.key === 'ArrowUp') target = (active + 1) % 2; // 2 items ⇒ same step either way
    else if (e.key === 'Home') target = 0;
    else if (e.key === 'End') target = 1;
    if (target === null) return;
    e.preventDefault();
    setActive(target);
  };

  return (
    <span ref={rootRef} style={{ position: 'relative', display: 'inline-flex', ...style }}>
      <button
        ref={triggerRef}
        type="button"
        style={trigger}
        aria-label={t('queueAddAction')}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('queueAddAction')}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          openMenu(e.key === 'ArrowUp' ? 1 : 0);
        }}
        onClick={() => (open ? setOpen(false) : openMenu(0))}
      ><IconDots size={16} /></button>
      {open && (
        <span role="menu" aria-label={t('queueAddAction')} onKeyDown={onMenuKeyDown} style={menu}>
          <button
            ref={(el) => { itemRefs.current[0] = el; }}
            type="button"
            role="menuitem"
            tabIndex={active === 0 ? 0 : -1}
            onFocus={() => setActive(0)}
            style={item}
            onClick={() => { player.queueNext(track); setOpen(false); triggerRef.current?.focus(); }}
          >
            <IconNext size={15} /> {t('queueNextAction')}
          </button>
          <button
            ref={(el) => { itemRefs.current[1] = el; }}
            type="button"
            role="menuitem"
            tabIndex={active === 1 ? 0 : -1}
            onFocus={() => setActive(1)}
            style={item}
            onClick={() => { player.enqueue(track); setOpen(false); triggerRef.current?.focus(); }}
          >
            <IconPlus size={15} /> {t('queueAddAction')}
          </button>
        </span>
      )}
    </span>
  );
}

const trigger: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)',
  borderRadius: 8, padding: '5px 9px', minWidth: 44, minHeight: 44,
  cursor: 'pointer', fontFamily: 'inherit', lineHeight: 1,
};
const menu: React.CSSProperties = {
  position: 'absolute', insetBlockStart: '100%', insetInlineEnd: 0, zIndex: 40,
  display: 'flex', flexDirection: 'column', minWidth: 160,
  background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8,
  boxShadow: 'var(--shadow-card)', padding: 4,
};
const item: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8,
  background: 'transparent', color: 'var(--fg)', border: 'none', borderRadius: 6,
  padding: '7px 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
  textAlign: 'start', whiteSpace: 'nowrap',
};
