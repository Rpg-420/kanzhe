'use client';

import studio from '../catalog-studio.module.css';
import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { formatDuration, type Track } from '@kanzhe/core';
import { field, surface } from '@kanzhe/ui';
import { LocaleToggle, useLocale } from '../i18n';
import { usePlayer } from '../player';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';
import { EqualizerBars, IconList, IconPlay } from '../components/Icons';
import { GenreTiles } from '../components/GenreTiles';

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

  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => {
    setFiltersOpen(window.matchMedia('(min-width: 60rem)').matches);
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
    <div id="main" className={`jm-page ${studio.browse}`}>
      <header className="jm-page-head">
        <div>
          <h1 className="jm-page-title">{tr('navArchiveMusic')}</h1>
          <p className="jm-page-sub">{tr('archiveSubtitle')}</p>
        </div>
        <span className="jm-page-actions">
          <Link href="/albums" className="jm-ctl">{tr('topNavAlbums')}</Link>
          <LocaleToggle style={ghost} />
          <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
        </span>
      </header>

      <div className={`jm-tbar ${studio.search}`}>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={tr('archiveSearchPlaceholder')}
          aria-label={tr('archiveSearchLabel')}
          className="jm-tbar-field"
          style={input}
        />
        <span className="jm-tbar-label">{tr('archiveSortLabel')}</span>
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
            {tr('archiveClearFilters')}
          </button>
        )}
      </div>
      <div className={studio.archive}>
        <details className={studio.filters} open={filtersOpen} onToggle={(event) => setFiltersOpen(event.currentTarget.open)}>
          <summary>
            {locale === 'fa' ? 'فیلترها' : 'Filters'}
            <bdi>{[genre, year ? num(Number(year)) : '', source].filter(Boolean).join(' · ')}</bdi>
          </summary>
          {facets && facets.genres.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div className="jm-section-count" style={{ marginBottom: 8 }}>{tr('archiveGenres')}</div>
              <GenreTiles
                items={facets.genres}
                active={genre}
                onSelect={(name) => setGenre(genre === name ? '' : name)}
                ariaLabel={tr('archiveGenres')}
              />
            </div>
          )}

          {facets && facets.years.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <div className="jm-section-count" style={{ marginBottom: 6 }}>{tr('archiveReleaseYear')}</div>
              <div className="jm-chips jm-filter-rail" role="group" aria-label={tr('archiveReleaseYear')} tabIndex={0}>
                {facets.years.map((y) => (
                  <button
                    key={y.year}
                    type="button"
                    onClick={() => setYear(year === String(y.year) ? '' : String(y.year))}
                    aria-pressed={year === String(y.year)}
                    className="jm-chip"
                  >
                    {num(y.year)} <span className="jm-section-count">{num(y.count)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {facets && facets.sources.length > 0 && (
            <div>
              <div className="jm-section-count" style={{ marginBottom: 6 }}>{tr('archiveSources')}</div>
              <div className="jm-chips jm-filter-rail" role="group" aria-label={tr('archiveSources')} tabIndex={0}>
                {facets.sources.map((src) => (
                  <button
                    key={src.source}
                    type="button"
                    onClick={() => setSource(source === src.source ? '' : src.source)}
                    aria-pressed={source === src.source}
                    className="jm-chip"
                  >
                    {src.source} <span className="jm-section-count">{num(src.count)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </details>
        <div>

          {status === 'loading' && (
            <div style={{ display: 'grid', gap: 12 }} role="status" aria-live="polite" aria-label={tr('loading')}>
              <div className="jm-skeleton" style={{ height: 140, borderRadius: 12 }} />
              <div className="jm-skeleton" style={{ height: 110, borderRadius: 12 }} />
              <div className="jm-skeleton" style={{ height: 110, borderRadius: 12 }} />
            </div>
          )}
          <ResourceMessage status={status} error={error} retry={retry} />

          {status === 'ok' && data && (
            <section style={card}>
              <div className="jm-section-head">
                <h2>{tr('archiveResults')}</h2>
                <span className="jm-section-count">{tr('archiveTrackCount', { n: num(data.total) })}</span>
                {tracks.length > 0 && (
                  <button type="button" className="jm-section-more" onClick={() => player.playTrack(tracks[0]!, tracks)}>
                    <IconPlay size={15} /> {tr('playAll')}
                  </button>
                )}
              </div>

              {tracks.length === 0 ? (
                <p style={{ color: 'var(--muted)', margin: 0 }}>{tr('archiveEmptyFiltered')}</p>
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
                          className="jm-ctl jm-ctl-icon"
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
                        <Link href={`/track/${encodeURIComponent(track.id)}`} className="jm-ctl">{tr('archiveDetails')}</Link>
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
                      {tr('previous')}
                    </button>
                    <span className="jm-tbar-label">
                      {tr('archivePageOf', { page: num(page + 1), total: num(Math.max(1, Math.ceil(data.total / PAGE_SIZE))) })}
                    </span>
                    <button
                      type="button"
                      className="jm-ctl"
                      disabled={tracks.length + page * PAGE_SIZE >= data.total}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      {tr('next')}
                    </button>
                  </div>
                )}
                </>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

const card: React.CSSProperties = surface;
const ghost: React.CSSProperties = { minHeight: 40, padding: '7px 14px', fontSize: 13 };
const input: React.CSSProperties = { ...field, padding: '8px 12px', fontSize: 13 };
