'use client';

import Link from 'next/link';
import Image from 'next/image';
import type { Track } from '@jamiomusic/core';
import { chip as chipToken, sectionTitle, surface } from '@jamiomusic/ui';
import { useResource } from '../use-resource';
import { TrackCard } from './TrackCard';

interface DiscoverHomeData {
  trending: Track[];
  newAlbums: Array<{ albumTitle: string; artistName: string; coverUrl: string | null; trackCount: number }>;
  topGenres: Array<{ genre: string; count: number }>;
}

export function DiscoverShelves({ onPlay }: { onPlay: (track: Track) => void }) {
  const { data } = useResource<DiscoverHomeData>('/discover/home');
  if (!data) return null;

  const hasContent = data.trending.length > 0 || data.newAlbums.length > 0 || data.topGenres.length > 0;
  if (!hasContent) return null;

  return (
    <>
      {data.topGenres.length > 0 && (
        <section style={card}>
          <h2 style={h2}>🏷️ مرور بر اساس سبک</h2>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {data.topGenres.map((g) => (
              <Link
                key={g.genre}
                href={`/archive?genre=${encodeURIComponent(g.genre)}`}
                style={{ ...chip, textDecoration: 'none', color: 'var(--fg)' }}
              >
                {g.genre} ({g.count})
              </Link>
            ))}
          </div>
        </section>
      )}

      {data.trending.length > 0 && (
        <section style={card}>
          <h2 style={h2}>🔥 داغ‌ترین‌های هفته</h2>
          <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
            {data.trending.map((track) => (
              <TrackCard key={track.id} track={track} onPlay={onPlay} />
            ))}
          </div>
        </section>
      )}

      {data.newAlbums.length > 0 && (
        <section style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <h2 style={{ ...h2, margin: 0 }}>💿 تازه‌ترین آلبوم‌ها</h2>
            <Link href="/albums" style={{ fontSize: 12, color: 'var(--accent)', textDecoration: 'none' }}>
              مشاهده همه →
            </Link>
          </div>
          <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
            {data.newAlbums.map((alb) => (
              <Link
                key={`${alb.artistName}-${alb.albumTitle}`}
                href={`/album?artist=${encodeURIComponent(alb.artistName)}&title=${encodeURIComponent(alb.albumTitle)}`}
                style={albumCard}
              >
                <Image
                  src={alb.coverUrl || '/icon.svg'}
                  alt=""
                  width={130}
                  height={130}
                  unoptimized
                  style={{ borderRadius: 8, objectFit: 'cover', background: 'var(--border)' }}
                />
                <div style={{ fontWeight: 700, fontSize: 13, marginTop: 6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {alb.albumTitle}
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {alb.artistName}
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

const card: React.CSSProperties = { ...surface, padding: 16, marginBottom: 14 };
const h2 = sectionTitle;
const chip = chipToken;
const albumCard: React.CSSProperties = {
  width: 146,
  flex: '0 0 auto',
  padding: 8,
  borderRadius: 10,
  border: '1px solid var(--border)',
  textDecoration: 'none',
  color: 'inherit',
  background: 'rgba(255,255,255,.02)',
};
