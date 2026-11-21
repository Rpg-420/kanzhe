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
  | { kind: 'track'; track: Track }
  | { kind: 'suggestion'; value: string };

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
  const [failed, setFailed] = useState(false);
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
    setSuggestion(null);
    setFailed(false);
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
      setSuggestion(null);
      setFailed(false);
      return;
    }
    let cancelled = false;
    setFailed(false);
    setSuggestion(null);
    const timer = window.setTimeout(() => {
      void api.get<{ tracks: Track[]; suggestion?: string }>('/tracks', { q, limit: 6 }).then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setTracks([]);
          setSuggestion(null);
          setFailed(true);
          setActive(0);
          return;
        }
        setTracks(res.data?.tracks ?? []);
        setSuggestion(res.data?.suggestion ?? null);
        setActive(0);
      }).catch(() => {
        if (cancelled) return;
        setTracks([]);
        setSuggestion(null);
        setFailed(true);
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
    ...(tracks.length === 0 && suggestion ? [{ kind: 'suggestion' as const, value: suggestion }] : []),
  ];

  // Filtering pages is synchronous; network results can shrink the list too.
  // Keep aria-activedescendant pointed at an option that still exists.
  useEffect(() => {
    setActive((current) => Math.max(0, Math.min(current, entries.length - 1)));
  }, [entries.length]);

  const run = useCallback((entry: Entry) => {
    if (entry.kind === 'suggestion') {
      setQuery(entry.value);
      setActive(0);
      return;
    }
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
      setActive((i) => entries.length === 0 ? 0 : Math.min(i + 1, entries.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === 'Home' && entries.length > 0) {
      event.preventDefault();
      setActive(0);
    } else if (event.key === 'End' && entries.length > 0) {
      event.preventDefault();
      setActive(entries.length - 1);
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
          onChange={(event) => { setQuery(event.target.value); setActive(0); }}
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
        <div style={list}>
          <div id={listId} role="listbox" aria-label={tr('commandPalette')}>
            {pages.length > 0 && (
              <div role="group" aria-label={tr('commandPages')}>
                <div style={groupTitle}>{tr('commandPages')}</div>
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
              </div>
            )}

            {tracks.length > 0 && (
              <div role="group" aria-label={tr('commandTracks')}>
                <div style={groupTitle}>{tr('commandTracks')}</div>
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
              </div>
            )}

            {tracks.length === 0 && suggestion && (() => {
              const row = pages.length;
              return (
                <button
                  id={`${listId}-${row}`}
                  type="button"
                  role="option"
                  aria-selected={row === active}
                  onMouseEnter={() => setActive(row)}
                  style={{ ...item, background: row === active ? 'var(--bg)' : 'transparent' }}
                  onClick={() => run({ kind: 'suggestion', value: suggestion })}
                >
                  <span style={icon}>✎</span>
                  <span style={{ flex: 1, textAlign: 'start' }}>{tr('didYouMean', { title: suggestion })}</span>
                </button>
              );
            })()}
          </div>
          {entries.length === 0 && (
            <div role="status" style={empty}>{failed ? tr('errLoad') : tr('commandNoResults')}</div>
          )}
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
