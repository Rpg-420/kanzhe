'use client';

/**
 * Live search box for the library.
 *
 * The form still owns "search everything" (submit → full list), but while the
 * visitor types it asks `/tracks?q=` and `/artists?q=` for a short list and
 * offers a play action (or an artist page) right there — the same endpoints and
 * the same Persian skeleton matching, so a suggestion never disagrees with the
 * results page.
 */
import { useEffect, useId, useRef, useState } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { formatDuration, type Track } from '@jamiomusic/core';
import { useLocale } from './i18n';
import { api } from './api';

interface ArtistHit {
  id: string;
  name: string;
  slug: string;
  avatarUrl: string | null;
}

interface SearchBoxProps {
  value: string;
  onChange: (value: string) => void;
  onSearch: (query: string) => void;
  onPick: (track: Track, list: Track[]) => void;
}

export function SearchBox({ value, onChange, onSearch, onPick }: SearchBoxProps) {
  const { locale, t: tr } = useLocale();
  const router = useRouter();
  const listId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<Track[]>([]);
  const [artists, setArtists] = useState<ArtistHit[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reqMsg, setReqMsg] = useState('');
  const [reqBusy, setReqBusy] = useState(false);
  // One keyboard cursor over both sections: artists first, then tracks.
  const total = artists.length + items.length;

  // Debounced suggestions. A stale request is ignored, not aborted, so the last
  // keystroke always wins even if an earlier response arrives later.
  useEffect(() => {
    const q = value.trim();
    if (q.length < 2) {
      setItems([]);
      setArtists([]);
      setOpen(false);
      setFailed(false);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setReqMsg('');
    setLoading(true);
    setFailed(false);
    const timer = window.setTimeout(() => {
      void Promise.all([
        api.get<{ tracks: Track[] }>('/tracks', { q, limit: 6 }),
        api.get<{ artists: ArtistHit[] }>('/artists', { q, limit: 3 }),
      ]).then(([trackRes, artistRes]) => {
        if (cancelled) return;
        const requestFailed = !trackRes.ok && !artistRes.ok;
        // Track and artist search are independent surfaces behind one menu. A
        // missing optional artist endpoint must not discard valid track hits.
        setItems(trackRes.ok ? (trackRes.data?.tracks ?? []) : []);
        setArtists(artistRes.ok ? (artistRes.data?.artists ?? []) : []);
        setFailed(requestFailed);
        setActive(-1);
        setOpen(true);
        setLoading(false);
      }).catch(() => {
        if (cancelled) return;
        setItems([]);
        setArtists([]);
        setFailed(true);
        setActive(-1);
        setOpen(true);
        setLoading(false);
      });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [value]);

  // Clicking anywhere outside closes the menu without stealing the click.
  useEffect(() => {
    if (!open) return;
    const onDoc = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const pick = (index: number) => {
    const artist = artists[index];
    if (artist) {
      setOpen(false);
      setActive(-1);
      router.push(`/artist/${encodeURIComponent(artist.slug)}`);
      return;
    }
    const track = items[index - artists.length];
    if (track) {
      onPick(track, items);
      setOpen(false);
      setActive(-1);
    }
  };

  const requestMissing = async () => {
    const q = value.trim();
    if (q.length < 2 || reqBusy) return;
    setReqBusy(true);
    // Split "artist - title" when present, otherwise send the whole query as title.
    const parts = q.split(/\s+[-–—]\s+/);
    const title = parts.length > 1 ? parts.slice(1).join(' - ') : q;
    const artist = parts.length > 1 ? parts[0] : '';
    const out = await api.post<{ request?: { status?: string }; alreadyInArchive?: boolean }>('/requests', { title, artist });
    setReqBusy(false);
    if (out.ok) setReqMsg(out.data?.alreadyInArchive ? 'این آهنگ از قبل در آرشیو است.' : `درخواست ثبت شد (${out.data?.request?.status === 'PENDING' ? 'در صف' : 'ثبت‌شده'})`);
    else setReqMsg(out.error || 'ثبت درخواست ناموفق بود.');
  };

  const submit = () => {
    setOpen(false);
    onSearch(value);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      setOpen(false);
      setActive(-1);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) setOpen(true);
      setActive((i) => Math.min(i + 1, total - 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, -1));
      return;
    }
    if (event.key === 'Home' && total > 0) {
      event.preventDefault();
      setActive(0);
      return;
    }
    if (event.key === 'End' && total > 0) {
      event.preventDefault();
      setActive(total - 1);
      return;
    }
    // Enter on a highlighted suggestion opens it; otherwise the form submits.
    if (event.key === 'Enter' && open && active >= 0 && active < total) {
      event.preventDefault();
      pick(active);
    }
  };

  return (
    <div ref={boxRef} style={{ position: 'relative', flex: 1 }}>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => { if (items.length > 0) setOpen(true); }}
        placeholder={tr('searchPlaceholder')}
        aria-label={tr('search')}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        style={inputStyle}
      />
      {open && (
        <div style={menu}>
          <div id={listId} role="listbox" aria-label={tr('searchSuggestions')}>
            {artists.length > 0 && (
              <div role="group" aria-label={tr('artists')}>
                <div style={menuTitle}>{tr('artists')}</div>
                {artists.map((artist, index) => (
                  <button
                    key={artist.id}
                    id={`${listId}-${index}`}
                    type="button"
                    role="option"
                    aria-selected={index === active}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => pick(index)}
                    style={{ ...item, background: index === active ? 'var(--bg)' : 'transparent' }}
                  >
                    {/* Arbitrary artist hosts; `unoptimized` keeps the URL. */}
                    <Image src={artist.avatarUrl ?? '/icon.svg'} alt="" width={34} height={34} unoptimized loading="lazy" style={cover} />
                    <span style={{ ...title, flex: 1, minWidth: 0, textAlign: 'start' }}>{artist.name}</span>
                  </button>
                ))}
              </div>
            )}
            {items.length > 0 && (
              <div role="group" aria-label={tr('searchSuggestions')}>
                <div style={menuTitle}>{tr('searchSuggestions')}</div>
                {items.map((track, index) => (
                  <button
                    key={track.id}
                    id={`${listId}-${artists.length + index}`}
                    type="button"
                    role="option"
                    aria-selected={artists.length + index === active}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActive(artists.length + index)}
                    onClick={() => pick(artists.length + index)}
                    style={{ ...item, background: artists.length + index === active ? 'var(--bg)' : 'transparent' }}
                  >
                    {/* Arbitrary cover hosts; `unoptimized` keeps the URL. */}
                    <Image src={track.coverUrl ?? '/icon.svg'} alt="" width={34} height={34} unoptimized loading="lazy" style={cover} />
                    <span style={{ flex: 1, minWidth: 0, textAlign: 'start' }}>
                      <span style={title}>{track.title}</span>
                      <span style={subtitle}>{track.artistName}</span>
                    </span>
                    <span style={badge}>موجود در آرشیو</span>
                    <span style={{ color: 'var(--muted)', fontSize: 11 }} dir="ltr">{formatDuration(track.duration, locale)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {items.length === 0 && artists.length === 0 && (
            <div role="status" style={empty}>
              {loading ? tr('loading') : failed ? tr('errLoad') : (
                <>
                  <div>{tr('noResults')}</div>
                  {value.trim().length >= 2 && (
                    <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <button type="button" onClick={() => void requestMissing()} disabled={reqBusy} style={requestBtn}>
                        {reqBusy ? '…' : 'درخواست این آهنگ'}
                      </button>
                      {reqMsg && <span>{reqMsg}</span>}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={submit}
            style={seeAll}
          >
            {tr('searchSeeAll')}
          </button>
        </div>
      )}
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  background: 'var(--bg)',
  border: '1px solid var(--border)',
  color: 'var(--fg)',
  borderRadius: 8,
  padding: '8px 12px',
  fontFamily: 'inherit',
  width: '100%',
};
const menu: React.CSSProperties = {
  position: 'absolute',
  top: 'calc(100% + 4px)',
  insetInlineStart: 0,
  width: '100%',
  zIndex: 60,
  background: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-card)',
  overflow: 'hidden',
};
const menuTitle: React.CSSProperties = { fontSize: 11, color: 'var(--muted)', padding: '8px 12px 4px' };
const empty: React.CSSProperties = { padding: '10px 12px', color: 'var(--muted)', fontSize: 13 };
const item: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  padding: '7px 12px',
  border: 'none',
  color: 'var(--fg)',
  cursor: 'pointer',
  fontFamily: 'inherit',
};
const badge: React.CSSProperties = { fontSize: 10, padding: '2px 6px', borderRadius: 999, border: '1px solid var(--border)', color: 'var(--muted)', whiteSpace: 'nowrap' };
const requestBtn: React.CSSProperties = { padding: '4px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'var(--accent)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12 };
const cover: React.CSSProperties = { width: 34, height: 34, borderRadius: 6, objectFit: 'cover', background: 'var(--border)' };
const title: React.CSSProperties = { display: 'block', fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const subtitle: React.CSSProperties = { display: 'block', fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const seeAll: React.CSSProperties = {
  width: '100%',
  padding: '9px 12px',
  border: 'none',
  borderTop: '1px solid var(--border)',
  background: 'transparent',
  color: 'var(--accent)',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 12,
  textAlign: 'start',
};
