'use client';

import { useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { formatDuration, type Track } from '@jamiomusic/core';
import { btnSolid, btnGhost as btnGhostToken, chip as chipToken, field, headerRow, pageWrap, sectionTitle, surface } from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../i18n';
import { usePlayer } from '../player';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';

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
  const [sort, setSort] = useState<'recent' | 'title'>('recent');

  const params = new URLSearchParams({ sort, limit: '40' });
  if (genre) params.set('genre', genre);
  if (year) params.set('year', year);
  if (source) params.set('source', source);
  if (search.trim()) params.set('search', search.trim());

  const { data, status, error, retry } = useResource<ArchiveResponse>(`/archive?${params.toString()}`);
  const tracks = data?.tracks ?? [];
  const facets = data?.facets;

  return (
    <main id="main" style={wrap}>
      <header style={headerRow}>
        <div>
          <h1 style={{ fontSize: 26, margin: 0 }}>آرشیو جامع موسیقی</h1>
          <div style={{ color: 'var(--muted)', fontSize: 13, marginTop: 4 }}>
            مرور و فیلتر آثار بر اساس سبک، سال انتشار و منبع
          </div>
        </div>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <Link href="/albums" style={{ color: 'var(--accent)' }}>آلبوم‌ها</Link>
          <LocaleToggle style={btnGhost} />
          <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        </span>
      </header>

      <section style={card}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="جست‌وجو در عنوان، خواننده یا آلبوم..."
            style={{ ...input, flex: 1, minWidth: 200 }}
          />
          <button
            type="button"
            onClick={() => setSort('recent')}
            style={sort === 'recent' ? { ...btnGhost, borderColor: 'var(--accent)', color: 'var(--accent)' } : btnGhost}
          >
            {tr('sortRecent')}
          </button>
          <button
            type="button"
            onClick={() => setSort('title')}
            style={sort === 'title' ? { ...btnGhost, borderColor: 'var(--accent)', color: 'var(--accent)' } : btnGhost}
          >
            {tr('sortTitle')}
          </button>
          {(genre || year || source || search) && (
            <button
              type="button"
              onClick={() => { setGenre(''); setYear(''); setSource(''); setSearch(''); }}
              style={btnGhost}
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
                  style={genre === g.name ? { ...chip, borderColor: 'var(--accent)', color: 'var(--accent)' } : chip}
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
                  style={year === String(y.year) ? { ...chip, borderColor: 'var(--accent)', color: 'var(--accent)' } : chip}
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
              {facets.sources.map((s) => (
                <button
                  key={s.source}
                  type="button"
                  onClick={() => setSource(source === s.source ? '' : s.source)}
                  style={source === s.source ? { ...chip, borderColor: 'var(--accent)', color: 'var(--accent)' } : chip}
                >
                  {s.source} ({num(s.count)})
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h2 style={{ ...h2, margin: 0 }}>نتایج آرشیو ({num(data.total)})</h2>
            {tracks.length > 0 && (
              <button type="button" style={btn} onClick={() => player.playTrack(tracks[0]!, tracks)}>
                ▶ {tr('playAll')}
              </button>
            )}
          </div>

          {tracks.length === 0 ? (
            <p style={{ color: 'var(--muted)', margin: 0 }}>ترکی با این فیلترها یافت نشد.</p>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
              {tracks.map((track) => (
                <li
                  key={track.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 10,
                    background: currentId === track.id ? 'var(--bg)' : 'transparent',
                    borderBottom: '1px solid var(--border)',
                  }}
                >
                  <Image
                    src={track.coverUrl ?? '/icon.svg'}
                    alt=""
                    width={42}
                    height={42}
                    unoptimized
                    style={{ borderRadius: 8, objectFit: 'cover', background: 'var(--border)' }}
                  />
                  <button
                    type="button"
                    onClick={() => player.playTrack(track, tracks)}
                    style={{ flex: 1, minWidth: 0, textAlign: 'start', background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit' }}
                  >
                    <div style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {track.title}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                      {track.artistName}
                      {track.albumTitle ? ` · ${track.albumTitle}` : ''}
                      {track.genre ? ` · ${track.genre}` : ''}
                      {track.releaseYear ? ` · ${num(track.releaseYear)}` : ''}
                    </div>
                  </button>
                  {track.duration ? (
                    <span style={{ fontSize: 12, color: 'var(--muted)' }} dir="ltr">
                      {formatDuration(track.duration, locale)}
                    </span>
                  ) : null}
                  <Link href={`/track/${encodeURIComponent(track.id)}`} style={{ ...btnGhost, fontSize: 12 }}>
                    جزئیات
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </main>
  );
}

const wrap: React.CSSProperties = { ...pageWrap, maxWidth: 920 };
const card: React.CSSProperties = surface;
const h2: React.CSSProperties = sectionTitle;
const btn: React.CSSProperties = { ...btnSolid, padding: '7px 16px', fontSize: 13 };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '6px 12px', fontSize: 13 };
const chip: React.CSSProperties = { ...chipToken, cursor: 'pointer', color: 'var(--fg)', fontSize: 12, fontFamily: 'inherit' };
const input: React.CSSProperties = field;
