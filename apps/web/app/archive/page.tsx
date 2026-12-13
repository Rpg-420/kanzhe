'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { formatDuration, type Track } from '@jamiomusic/core';
import { chip as chipToken, field, sectionTitle, surface } from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../i18n';
import { usePlayer } from '../player';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';
import { EqualizerBars, IconList, IconPlay } from '../components/Icons';

interface ArchiveResponse {
  tracks: Track[];
  total: number;
  facets: {
    genres: Array<{ name: string; count: number }>;
    years: Array<{ year: number; count: number }>;
    sources: Array<{ source: string; count: number }>;
  };
}

export default function ArchivePage() {
  const { locale, t: tr, num } = useLocale();
  const player = usePlayer();
  const currentId = player.current?.id;

  const [genre, setGenre] = useState('');
  const [year, setYear] = useState('');
  const [source, setSource] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sort, setSort] = useState<'recent' | 'title'>('recent');
  // The page used to render exactly the first 40 rows of a catalogue with thousands,
  // so most of the archive was unreachable from the UI. Paged, not endless: the list
  // is stable and the URL can carry the page later.
  const PAGE_SIZE = 40;
  const [page, setPage] = useState(0);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const g = q.get('genre');
    const y = q.get('year');
    const s = q.get('source');
    const term = q.get('search');
    if (g) setGenre(g);
    if (y) setYear(y);
    if (s) setSource(s);
    if (term) { setSearch(term); setDebouncedSearch(term); }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  // Any filter change starts from the first page again.
  useEffect(() => { setPage(0); }, [genre, year, source, debouncedSearch, sort]);

  const params = new URLSearchParams({ sort, limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
  if (genre) params.set('genre', genre);
  if (year) params.set('year', year);
  if (source) params.set('source', source);
  if (debouncedSearch) params.set('search', debouncedSearch);

  const { data, status, error, retry } = useResource<ArchiveResponse>(`/archive?${params.toString()}`);
  const tracks = data?.tracks ?? [];
  const facets = data?.facets;

  return (
    <main id="main" className="jm-page">
      <header className="jm-page-head">
        <div>
          <h1 className="jm-page-title">آرشیو جامع موسیقی</h1>
          <p className="jm-page-sub">مرور و فیلتر آثار بر اساس سبک، سال انتشار و منبع</p>
        </div>
        <span className="jm-page-actions">
          <Link href="/albums" className="jm-ctl">آلبوم‌ها</Link>
          <LocaleToggle style={ghost} />
          <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
        </span>
      </header>

      <section style={card}>
        <div className="jm-tbar">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="جست‌وجو در عنوان، خواننده یا آلبوم..."
            aria-label="جست‌وجو در آرشیو"
            className="jm-tbar-field"
            style={input}
          />
          <span className="jm-tbar-label">ترتیب:</span>
          <button type="button" onClick={() => setSort('recent')} aria-pressed={sort === 'recent'} className="jm-ctl">
            {tr('sortRecent')}
          </button>
          <button type="button" onClick={() => setSort('title')} aria-pressed={sort === 'title'} className="jm-ctl">
            {tr('sortTitle')}
          </button>
          <span className="jm-tbar-spacer" />
          {(genre || year || source || search) && (
            <button
              type="button"
              onClick={() => { setGenre(''); setYear(''); setSource(''); setSearch(''); }}
              className="jm-ctl"
            >
              پاک کردن فیلترها
            </button>
          )}
        </div>

        {facets && facets.genres.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>ژانرها:</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {facets.genres.map((g) => (
                <button
                  key={g.name}
                  type="button"
                  onClick={() => setGenre(genre === g.name ? '' : g.name)}
                  aria-pressed={genre === g.name}
                  style={genre === g.name ? { ...chip, borderColor: 'var(--accent)', color: 'var(--accent-text)', cursor: 'pointer', fontFamily: 'inherit' } : chipClickable}
                >
                  {g.name} ({num(g.count)})
                </button>
              ))}
            </div>
          </div>
        )}

        {facets && facets.years.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>سال انتشار:</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {facets.years.map((y) => (
                <button
                  key={y.year}
                  type="button"
                  onClick={() => setYear(year === String(y.year) ? '' : String(y.year))}
                  aria-pressed={year === String(y.year)}
                  style={year === String(y.year) ? { ...chip, borderColor: 'var(--accent)', color: 'var(--accent-text)', cursor: 'pointer', fontFamily: 'inherit' } : chipClickable}
                >
                  {num(y.year)} ({num(y.count)})
                </button>
              ))}
            </div>
          </div>
        )}

        {facets && facets.sources.length > 0 && (
          <div>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>منابع:</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {facets.sources.map((src) => (
                <button
                  key={src.source}
                  type="button"
                  onClick={() => setSource(source === src.source ? '' : src.source)}
                  aria-pressed={source === src.source}
                  style={source === src.source ? { ...chip, borderColor: 'var(--accent)', color: 'var(--accent-text)', cursor: 'pointer', fontFamily: 'inherit' } : chipClickable}
                >
                  {src.source} ({num(src.count)})
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {status === 'loading' && <p style={{ color: 'var(--muted)' }}>{tr('loading')}</p>}
      <ResourceMessage status={status} error={error} retry={retry} />

      {status === 'ok' && data && (
        <section style={card}>
          <div className="jm-tbar">
            <h2 style={{ ...h2, margin: 0, fontSize: 18 }}>نتایج آرشیو ({num(data.total)})</h2>
            <span className="jm-tbar-spacer" />
            {tracks.length > 0 && (
              <button type="button" className="jm-ctl" onClick={() => player.playTrack(tracks[0]!, tracks)}>
                <IconPlay size={15} /> {tr('playAll')}
              </button>
            )}
          </div>

          {tracks.length === 0 ? (
            <p style={{ color: 'var(--muted)', margin: 0 }}>ترکی با این فیلترها یافت نشد.</p>
          ) : (
            <>
            <ul className="jm-list">
              {tracks.map((track) => {
                const active = currentId === track.id;
                return (
                <li key={track.id} className="jm-row" data-active={active ? 'true' : undefined}>
                  <Image
                    src={track.coverUrl ?? '/icon.svg'}
                    alt=""
                    width={44}
                    height={44}
                    unoptimized
                    className="jm-row-art"
                  />
                  <div className="jm-row-main">
                    <span className="jm-row-title">
                      <span>{track.title}</span>
                      {active && <EqualizerBars active={player.state.playing} />}
                    </span>
                    <span className="jm-row-sub">
                      {track.artistName}
                      {track.albumTitle ? ` · ${track.albumTitle}` : ''}
                      {track.genre ? ` · ${track.genre}` : ''}
                      {track.releaseYear ? ` · ${num(track.releaseYear)}` : ''}
                    </span>
                  </div>
                  {track.duration ? (
                    <span className="jm-row-dur" dir="ltr">{formatDuration(track.duration, locale)}</span>
                  ) : null}
                  <span className="jm-row-actions">
                    <button
                      type="button"
                      className="jm-ctl jm-ctl-icon jm-desktop-only"
                      aria-label={active ? tr('nowPlaying') : `${tr('play')}: ${track.title}`}
                      onClick={() => player.playTrack(track, tracks)}
                    >
                      <IconPlay size={16} />
                    </button>
                    <button
                      type="button"
                      className="jm-ctl jm-ctl-icon jm-desktop-only"
                      aria-label={`${tr('queueAddAction')}: ${track.title}`}
                      onClick={() => player.enqueue(track)}
                    >
                      <IconList size={16} />
                    </button>
                    <Link href={`/track/${encodeURIComponent(track.id)}`} className="jm-ctl">جزئیات</Link>
                  </span>
                </li>
              );})}
            </ul>
            {(page > 0 || tracks.length + page * PAGE_SIZE < data.total) && (
              <div className="jm-tbar" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="jm-ctl"
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                >
                  قبلی
                </button>
                <span className="jm-tbar-label">
                  صفحهٔ {num(page + 1)} از {num(Math.max(1, Math.ceil(data.total / PAGE_SIZE)))}
                </span>
                <button
                  type="button"
                  className="jm-ctl"
                  disabled={tracks.length + page * PAGE_SIZE >= data.total}
                  onClick={() => setPage((p) => p + 1)}
                >
                  بعدی
                </button>
              </div>
            )}
            </>
          )}
        </section>
      )}
    </main>
  );
}

const card: React.CSSProperties = surface;
const h2: React.CSSProperties = sectionTitle;
const ghost: React.CSSProperties = { minHeight: 40, padding: '7px 14px', fontSize: 13 };
const chip: React.CSSProperties = { ...chipToken, cursor: 'pointer', color: 'var(--fg)', fontSize: 12, fontFamily: 'inherit' };
const chipClickable: React.CSSProperties = chip;
const input: React.CSSProperties = { ...field, padding: '8px 12px', fontSize: 13 };
