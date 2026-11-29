'use client';

import { useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { formatDuration } from '@jamiomusic/core';
import { btnGhost as btnGhostToken, field, headerRow, pageWrap, surface } from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../i18n';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';

interface AlbumSummary {
  albumTitle: string;
  artistName: string;
  artistId: string | null;
  coverUrl: string | null;
  releaseYear: number | null;
  trackCount: number;
  totalDuration: number;
}

export default function AlbumsDirectoryPage() {
  const { locale, t: tr, num } = useLocale();
  const [search, setSearch] = useState('');

  const qs = search.trim() ? `?search=${encodeURIComponent(search.trim())}&limit=48` : '?limit=48';
  const { data, status, error, retry } = useResource<{ albums: AlbumSummary[] }>(`/albums${qs}`);
  const albums = data?.albums ?? [];

  return (
    <main id="main" style={wrap}>
      <header style={headerRow}>
        <div>
          <h1 style={{ fontSize: 26, margin: 0 }}>آلبوم‌ها</h1>
          <div style={{ color: 'var(--muted)', fontSize: 13, marginTop: 4 }}>
            مجموعه آلبوم‌های گردآوری‌شده بر اساس هنرمند
          </div>
        </div>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <Link href="/archive" style={{ color: 'var(--accent)' }}>آرشیو</Link>
          <LocaleToggle style={btnGhost} />
          <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        </span>
      </header>

      <div style={{ marginBottom: 18 }}>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="جست‌وجوی نام آلبوم یا هنرمند..."
          style={{ ...field, width: '100%' }}
        />
      </div>

      {status === 'loading' && <p style={{ color: 'var(--muted)' }}>{tr('loading')}</p>}
      <ResourceMessage status={status} error={error} retry={retry} />

      {status === 'ok' && (
        albums.length === 0 ? (
          <p style={surface}>هنوز آلبومی در آرشیو ثبت نشده است.</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 14 }}>
            {albums.map((album) => (
              <Link
                key={`${album.albumTitle}-${album.artistName}`}
                href={`/album?title=${encodeURIComponent(album.albumTitle)}&artist=${encodeURIComponent(album.artistName)}`}
                style={{ ...surface, marginBottom: 0, padding: 12, display: 'flex', flexDirection: 'column', gap: 8, textDecoration: 'none' }}
              >
                <div style={{ position: 'relative', width: '100%', aspectRatio: '1/1', borderRadius: 10, overflow: 'hidden', background: 'var(--border)' }}>
                  <Image
                    src={album.coverUrl ?? '/icon.svg'}
                    alt=""
                    fill
                    unoptimized
                    style={{ objectFit: 'cover' }}
                  />
                </div>
                <div style={{ fontWeight: 700, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {album.albumTitle}
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {album.artistName}
                </div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                  {num(album.trackCount)} قطعه
                  {album.releaseYear ? ` · ${num(album.releaseYear)}` : ''}
                  {album.totalDuration > 0 ? ` · ${formatDuration(album.totalDuration, locale)}` : ''}
                </div>
              </Link>
            ))}
          </div>
        )
      )}
    </main>
  );
}

const wrap: React.CSSProperties = { ...pageWrap, maxWidth: 960 };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '6px 12px', fontSize: 13 };
