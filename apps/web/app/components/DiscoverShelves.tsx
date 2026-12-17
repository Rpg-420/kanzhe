'use client';

import Link from 'next/link';
import Image from 'next/image';
import type { Track } from '@jamiomusic/core';
import { surface } from '@jamiomusic/ui';
import { useResource } from '../use-resource';
import { useLocale } from '../i18n';
import { TrackCard } from './TrackCard';
import { IconDisc, IconMusic, IconSparkles } from './Icons';

interface DiscoverHomeData {
  trending: Track[];
  newAlbums: Array<{ albumTitle: string; artistName: string; coverUrl: string | null; trackCount: number }>;
  topGenres: Array<{ genre: string; count: number }>;
}

export function DiscoverShelves({ onPlay }: { onPlay: (track: Track) => void }) {
  const { num, t: tr } = useLocale();
  const { data } = useResource<DiscoverHomeData>('/discover/home');
  if (!data) return null;

  const hasContent = data.trending.length > 0 || data.newAlbums.length > 0 || data.topGenres.length > 0;
  if (!hasContent) return null;

  // A rail with one lonely card (or a 5th card alone on row two) reads as a
  // layout bug. Trim each rail to a clean multiple so every row is full, and
  // drop rails that can't fill a single row — an empty-looking shelf is worse
  // than no shelf at all.
  const fillRow = <T,>(items: T[], perRow: number, min: number): T[] => {
    if (items.length < min) return [];
    const full = Math.max(min, Math.floor(items.length / perRow) * perRow);
    return items.slice(0, full);
  };
  const trending = fillRow(data.trending, 6, 6);
  const seen = new Set<string>();
  const uniqueAlbums = data.newAlbums.filter((alb) => {
    const key = `${alb.artistName}::${alb.albumTitle}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const newAlbums = fillRow(uniqueAlbums, 6, 6);

  return (
    <>
      {data.topGenres.length > 0 && (() => {
        // A trailing row of 1-2 genre chips reads as a broken wrap. Keep a clean
        // multiple of 4 (the chips-per-row at panel width) so every row is full.
        const sorted = [...data.topGenres].sort((a, b) => Number(b.count) - Number(a.count));
        const genres = sorted.slice(0, Math.max(4, Math.floor(sorted.length / 4) * 4));
        return (
        <section style={card}>
          <div className="jm-section-head">
            <h2><IconMusic size={18} /> {tr('browseByGenre')}</h2>
            <span className="jm-section-count">{tr('genreCount', { n: num(genres.length) })}</span>
          </div>
          <div className="jm-chips">
            {genres.map((g) => (
              <Link
                key={g.genre}
                href={`/archive?genre=${encodeURIComponent(g.genre)}`}
                className="jm-chip"
              >
                {g.genre} <span className="jm-section-count">{num(Number(g.count))}</span>
              </Link>
            ))}
          </div>
        </section>
        );
      })()}

      {trending.length > 0 && (
        <section style={card}>
          <h2 className="jm-rail-head">
            <IconSparkles size={18} /> {tr('trendingWeek')}
          </h2>
          <ul className="jm-rail-scroll" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {trending.map((track) => (
              <li key={track.id} style={{ width: 152, flex: '0 0 auto' }}>
                <TrackCard track={track} onPlay={onPlay} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {newAlbums.length > 0 && (
        <section style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <h2 className="jm-rail-head" style={{ marginInlineEnd: 'auto' }}>
              <IconDisc size={18} /> {tr('newAlbums')}
            </h2>
            <Link
              href="/albums"
              style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--accent-text)', textDecoration: 'none', whiteSpace: 'nowrap' }}
            >
              {tr('seeAll')} ←
            </Link>
          </div>
          <ul className="jm-rail-scroll" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {newAlbums.map((alb) => {
              const albumLabel = tr('albumByArtist', { album: alb.albumTitle, artist: alb.artistName });
              return (
                <li key={`${alb.artistName}-${alb.albumTitle}`} style={{ flex: '0 0 auto' }}>
                  {/* Album card: the artwork is a single link to the album page
                      (where playback lives), so nothing nests inside it. */}
                  <article className="jm-magic-card" style={albumCard} aria-label={albumLabel}>
                    <Link href={albumHref(alb)} className="jm-mcard-cover-btn" aria-label={albumLabel}>
                      <div className="jm-mcard-cover" style={alb.coverUrl ? undefined : { background: 'linear-gradient(140deg, var(--surface-elevated), var(--card))' }}>
                        {alb.coverUrl ? (
                          <Image
                            src={alb.coverUrl}
                            alt=""
                            width={200}
                            height={200}
                            unoptimized
                            loading="lazy"
                            style={{ objectFit: 'cover', width: '100%', height: '100%', display: 'block', borderRadius: 'inherit' }}
                          />
                        ) : (
                          <span className="jm-cover-fallback" aria-hidden="true">
                            <IconDisc size={36} />
                          </span>
                        )}
                      </div>
                      <div className="jm-mcard-title">{alb.albumTitle}</div>
                      <div className="jm-mcard-artist">{alb.artistName}</div>
                    </Link>
                  </article>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

const card: React.CSSProperties = { ...surface, padding: 18, marginBottom: 16 };
const albumHref = (alb: { artistName: string; albumTitle: string }) =>
  `/album?artist=${encodeURIComponent(alb.artistName)}&title=${encodeURIComponent(alb.albumTitle)}`;
const albumCard: React.CSSProperties = {
  width: 152,
  flex: '0 0 auto',
  textDecoration: 'none',
  color: 'inherit',
  background: 'color-mix(in srgb, var(--fg) 3%, transparent)',
};
