'use client';

/**
 * Global command palette (Ctrl/Cmd+K).
 *
 * Two kinds of result share one keyboard list: the app's own pages and live
 * track suggestions from the same `/tracks` endpoint the library uses. Picking
 * a track starts it in the shared player, so the palette never owns playback.
 */
import { useCallback, useEffect, useId, useRef, useState, type ComponentType } from 'react';
import { useRouter } from 'next/navigation';
import { formatDuration, type MessageKey, type Track } from '@jamiomusic/core';
import { useLocale } from './i18n';
import { usePlayer } from './player';
import { useDialog } from './use-dialog';
import { api } from './api';
import { IconEdit, IconHeadphones, IconHome, IconPlay, IconSettings, IconSparkles, IconUser, type IconProps } from './components/Icons';

interface PageEntry {
  href: string;
  key: MessageKey;
  icon: ComponentType<IconProps>;
}

const PAGES: PageEntry[] = [
  { href: '/', key: 'home', icon: IconHome },
  { href: '/room', key: 'room', icon: IconHeadphones },
  { href: '/profile', key: 'profile', icon: IconUser },
  { href: '/wrapped', key: 'wrapped', icon: IconSparkles },
  { href: '/admin', key: 'admin', icon: IconSettings },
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
        if (window.location.pathname.startsWith('/admin')) return;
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
              <div role="group" aria-label={tr('commandPages')} className="jm-cmd-group">
                <div className="jm-cmd-head">{tr('commandPages')}</div>
                {pages.map((page, index) => {
                  const PageIcon = page.icon;
                  return (
                    <button
                      key={page.href}
                      id={`${listId}-${index}`}
                      type="button"
                      role="option"
                      aria-selected={index === active}
                      onMouseEnter={() => setActive(index)}
                      onClick={() => run({ kind: 'page', page })}
                      className="jm-cmd-row"
                    >
                      <span className="jm-cmd-glyph" aria-hidden="true"><PageIcon size={16} /></span>
                      <span className="jm-cmd-main">
                        <span className="jm-cmd-title">{tr(page.key)}</span>
                      </span>
                      <span className="jm-cmd-hint" dir="ltr">{page.href}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {tracks.length > 0 && (
              <div role="group" aria-label={tr('commandTracks')} className="jm-cmd-group">
                <div className="jm-cmd-head">{tr('commandTracks')}</div>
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
                      className="jm-cmd-row"
                    >
                      <span className="jm-cmd-glyph" aria-hidden="true"><IconPlay size={14} /></span>
                      <span className="jm-cmd-main">
                        <span className="jm-cmd-title">{track.title}</span>
                        <span className="jm-cmd-sub">{track.artistName}</span>
                      </span>
                      <span className="jm-cmd-hint" dir="ltr">{formatDuration(track.duration)}</span>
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
                  className="jm-cmd-row"
                  onClick={() => run({ kind: 'suggestion', value: suggestion })}
                >
                  <span className="jm-cmd-glyph" aria-hidden="true"><IconEdit size={15} /></span>
                  <span className="jm-cmd-main">
                    <span className="jm-cmd-title">{tr('didYouMean', { title: suggestion })}</span>
                  </span>
                </button>
              );
            })()}
          </div>
          {entries.length === 0 && (
            <div role="status" style={empty}>{failed ? tr('errLoad') : tr('commandNoResults')}</div>
          )}
          {/* When the palette has nothing to search yet, surface the transport
              shortcuts so they are discoverable — they are otherwise invisible. */}
          {q.length === 0 && (
            <div style={shortcutsWrap} aria-label={tr('shortcutsTitle')}>
              <div className="jm-cmd-head">{tr('shortcutsTitle')}</div>
              <div style={shortcutsGrid}>
                {SHORTCUTS.map((sc) => (
                  <div key={sc.keys} style={shortcutRow}>
                    <kbd style={kbd}>{sc.keys}</kbd>
                    <span style={{ color: 'var(--muted)', fontSize: 12 }}>{tr(sc.key)}</span>
                  </div>
                ))}
              </div>
            </div>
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

/** Transport + UI shortcuts. Single source of truth: the player owns the
 *  transport keys, the home view owns `L`, so this list documents reality. */
const SHORTCUTS: ReadonlyArray<{ keys: string; key: MessageKey }> = [
  { keys: 'Space', key: 'shortcutPlayPause' },
  { keys: '← / →', key: 'shortcutSeek' },
  { keys: 'Shift+N / Shift+P', key: 'shortcutNextPrev' },
  { keys: 'M', key: 'shortcutMute' },
  { keys: 'L', key: 'shortcutLyrics' },
  { keys: 'Ctrl+K', key: 'shortcutPalette' },
];

const shortcutsWrap: React.CSSProperties = { borderTop: '1px solid var(--border)', padding: '4px 0 10px' };
const shortcutsGrid: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 18px', padding: '0 14px' };
const shortcutRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0' };
const kbd: React.CSSProperties = {
  fontFamily: 'inherit', fontSize: 11, color: 'var(--fg)',
  border: '1px solid var(--border)', borderRadius: 6,
  padding: '1px 6px', minWidth: 20, textAlign: 'center',
  background: 'var(--bg)', flexShrink: 0,
};
const backdrop: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 200,
  background: 'color-mix(in srgb, var(--bg) 75%, transparent)',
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
  boxShadow: 'var(--shadow-card)',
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
