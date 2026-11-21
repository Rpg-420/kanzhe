'use client';

/**
 * Global command palette (Ctrl/Cmd+K).
 *
 * Two kinds of result share one keyboard list: the app's own pages and live
 * track suggestions from the same `/tracks` endpoint the library uses. Picking
 * a track starts it in the shared player, so the palette never owns playback.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { formatDuration, type MessageKey, type Track } from '@jamiomusic/core';
import { useLocale } from './i18n';
import { usePlayer } from './player';
import { useDialog } from './use-dialog';
import { api } from './api';

interface PageEntry {
  href: string;
  key: MessageKey;
  icon: string;
}

const PAGES: PageEntry[] = [
  { href: '/', key: 'home', icon: '🏠' },
  { href: '/room', key: 'room', icon: '🎧' },
  { href: '/profile', key: 'profile', icon: '👤' },
  { href: '/wrapped', key: 'wrapped', icon: '✨' },
  { href: '/admin', key: 'admin', icon: '⚙️' },
];

type Entry =
  | { kind: 'page'; page: PageEntry }
  | { kind: 'track'; track: Track };

export function CommandPalette() {
  const { t: tr } = useLocale();
  const router = useRouter();
  const player = usePlayer();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tracks, setTracks] = useState<Track[]>([]);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [active, setActive] = useState(0);

  // Ctrl/Cmd+K toggles from anywhere; the home header dispatches the event so
  // mouse users get the same palette without knowing the shortcut.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((value) => !value);
      }
      // Escape is handled by `useDialog` while the palette is open, so it can
      // also restore focus to whatever opened the palette.
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('jm-command-open', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('jm-command-open', onOpen);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setTracks([]);
    setActive(0);
    inputRef.current?.focus();
  }, [open]);

  // Escape closes, Tab stays inside, focus goes back to the trigger.
  useDialog(dialogRef, open, () => setOpen(false));

  // Debounced track lookup; pages are filtered locally and instantly.
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) {
      setTracks([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api.get<{ tracks: Track[]; suggestion?: string }>('/tracks', { q, limit: 6 }).then((res) => {
        if (cancelled) return;
        setTracks(res.data?.tracks ?? []);
        setSuggestion(res.data?.suggestion ?? null);
        setActive(0);
      });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, open]);

  const q = query.trim().toLowerCase();
  const pages = PAGES.filter((page) => {
    const label = tr(page.key).toLowerCase();
    return !q || label.includes(q) || page.href.includes(q);
  });
  const entries: Entry[] = [
    ...pages.map((page) => ({ kind: 'page' as const, page })),
    ...tracks.map((track) => ({ kind: 'track' as const, track })),
  ];

  const run = useCallback((entry: Entry) => {
    if (entry.kind === 'page') {
      router.push(entry.page.href);
    } else {
      player.playTrack(entry.track, tracks);
    }
    setOpen(false);
  }, [player, router, tracks]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((i) => Math.min(i + 1, entries.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === 'Enter' && entries[active]) {
      event.preventDefault();
      run(entries[active]);
    }
  };

  if (!open) return null;

  return (
    <div style={backdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={tr('commandPalette')} style={dialog}>
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={tr('commandPlaceholder')}
          aria-label={tr('commandPlaceholder')}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={entries.length > 0}
          aria-controls={listId}
          aria-activedescendant={entries[active] ? `${listId}-${active}` : undefined}
          autoComplete="off"
          style={inputStyle}
        />
        <div id={listId} role="listbox" style={list}>
          {pages.length > 0 && <div style={groupTitle}>{tr('commandPages')}</div>}
          {pages.map((page, index) => (
            <button
              key={page.href}
              id={`${listId}-${index}`}
              type="button"
              role="option"
              aria-selected={index === active}
              onMouseEnter={() => setActive(index)}
              onClick={() => run({ kind: 'page', page })}
              style={{ ...item, background: index === active ? 'var(--bg)' : 'transparent' }}
            >
              <span style={icon}>{page.icon}</span>
              <span style={{ flex: 1, textAlign: 'start' }}>{tr(page.key)}</span>
              <span style={hint}>{page.href}</span>
            </button>
          ))}

          {tracks.length > 0 && (
            <div style={groupTitle}>{tr('commandTracks')}</div>
          )}
          {tracks.map((track, index) => {
            const row = pages.length + index;
            return (
              <button
                key={track.id}
                id={`${listId}-${row}`}
                type="button"
                role="option"
                aria-selected={row === active}
                onMouseEnter={() => setActive(row)}
                onClick={() => run({ kind: 'track', track })}
                style={{ ...item, background: row === active ? 'var(--bg)' : 'transparent' }}
              >
                <span style={icon}>▶</span>
                <span style={{ flex: 1, minWidth: 0, textAlign: 'start' }}>
                  <span style={trackTitle}>{track.title}</span>
                  <span style={trackArtist}>{track.artistName}</span>
                </span>
                <span style={hint}><span dir="ltr">{formatDuration(track.duration)}</span></span>
              </button>
            );
          })}

          {tracks.length === 0 && suggestion && (
            <button type="button" style={item} onClick={() => setQuery(suggestion)}>
              <span style={icon}>✎</span>
              <span style={{ flex: 1, textAlign: 'start' }}>{tr('didYouMean', { title: suggestion })}</span>
            </button>
          )}

          {entries.length === 0 && <div style={empty}>{tr('commandNoResults')}</div>}
        </div>
        <div style={footer}>
          <span>↑↓</span>
          <span>↵</span>
          <span style={{ marginInlineStart: 'auto' }}>{tr('commandHint')}</span>
        </div>
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 200,
  background: 'rgba(0, 0, 0, 0.55)',
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'center',
  paddingTop: '12vh',
  paddingInline: 16,
};
const dialog: React.CSSProperties = {
  width: '100%',
  maxWidth: 560,
  background: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: 12,
  boxShadow: '0 24px 64px rgba(0, 0, 0, 0.45)',
  overflow: 'hidden',
};
const inputStyle: React.CSSProperties = {
  width: '100%',
  border: 'none',
  borderBottom: '1px solid var(--border)',
  background: 'transparent',
  color: 'var(--fg)',
  padding: '14px 16px',
  fontSize: 15,
  fontFamily: 'inherit',
  outline: 'none',
};
const list: React.CSSProperties = { maxHeight: '50vh', overflowY: 'auto', padding: '6px 0' };
const groupTitle: React.CSSProperties = { fontSize: 11, color: 'var(--muted)', padding: '8px 14px 4px' };
const item: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  padding: '9px 14px',
  border: 'none',
  color: 'var(--fg)',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 13,
};
const icon: React.CSSProperties = { width: 18, textAlign: 'center', flexShrink: 0 };
const hint: React.CSSProperties = { color: 'var(--muted)', fontSize: 11, flexShrink: 0 };
const trackTitle: React.CSSProperties = { display: 'block', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const trackArtist: React.CSSProperties = { display: 'block', fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const empty: React.CSSProperties = { padding: '18px 16px', color: 'var(--muted)', fontSize: 13, textAlign: 'center' };
const footer: React.CSSProperties = {
  display: 'flex',
  gap: 12,
  alignItems: 'center',
  padding: '8px 14px',
  borderTop: '1px solid var(--border)',
  color: 'var(--muted)',
  fontSize: 11,
};
