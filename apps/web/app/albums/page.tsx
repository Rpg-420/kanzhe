'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { formatDuration } from '@jamiomusic/core';
import { btnGhost as btnGhostToken, field, surface } from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../i18n';
import { useResource } from '../use-resource';
import { api } from '../api';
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
  // One request per pause, not per keystroke: typing "پاپ" used to fire three.
  const [term, setTerm] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setTerm(search), 250);
    return () => clearTimeout(id);
  }, [search]);

  const qs = term.trim() ? `?search=${encodeURIComponent(term.trim())}&limit=48` : '?limit=48';
  const { data, status, error, retry } = useResource<{ albums: AlbumSummary[]; total?: number }>(`/albums${qs}`);
  const firstPage = data?.albums ?? [];
  const [extra, setExtra] = useState<AlbumSummary[]>([]);
  const [moreBusy, setMoreBusy] = useState(false);
  useEffect(() => { setExtra([]); }, [term]);
  const albums = [...firstPage, ...extra];
  const total = data?.total ?? albums.length;
  const hasMore = albums.length < total;
  async function loadMore() {
    if (moreBusy || !hasMore) return;
    setMoreBusy(true);
    const search = term.trim() ? `&search=${encodeURIComponent(term.trim())}` : '';
    const res = await api.get<{ albums?: AlbumSummary[] }>(`/albums?limit=48&offset=${albums.length}${search}`);
    if (res.ok && Array.isArray(res.data?.albums)) {
      setExtra((prev) => [...prev, ...(res.data?.albums ?? [])]);
    }
    setMoreBusy(false);
  }

  return (
    <main id="main" className="jm-page">
      <header className="jm-page-head">
        <div>
          <h1 className="jm-page-title">{tr('topNavAlbums')}</h1>
          <p className="jm-page-sub">{tr('albumsSubtitle')}</p>
        </div>
        <span className="jm-page-actions">
          <Link href="/archive" className="jm-ctl">{tr('topNavArchive')}</Link>
          <LocaleToggle style={btnGhost} />
          <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
        </span>
      </header>

      <div className="jm-tbar">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={tr('albumsSearchPlaceholder')}
          aria-label={tr('albumsSearchLabel')}
          className="jm-tbar-field"
          style={{ ...field, width: '100%' }}
        />
      </div>

      <div className="jm-section-head">
        <h2>{tr('albumsAll')}</h2>
        <span className="jm-section-count">{tr('albumsCount', { n: `${num(albums.length)} / ${num(total)}` })}</span>
      </div>

      {status === 'loading' && (
        <div className="jm-album-grid" role="status" aria-live="polite" aria-label={tr('loading')}>
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="jm-skeleton jm-album-skeleton" aria-hidden="true" />
          ))}
        </div>
      )}
      <ResourceMessage status={status} error={error} retry={retry} />

      {status === 'ok' && (
        albums.length === 0 ? (
          <div className="jm-empty">
            <strong>{tr('albumsEmptyTitle')}</strong>
            <p>{tr('albumsEmptyHint')}</p>
          </div>
        ) : (
          <div className="jm-album-grid">
            {albums.map((album) => (
              <Link
                key={`${album.albumTitle}-${album.artistName}`}
                href={`/album?title=${encodeURIComponent(album.albumTitle)}&artist=${encodeURIComponent(album.artistName)}`}
                className="jm-magic-card"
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
                  {tr('albumsTrackCount', { n: num(album.trackCount) })}
                  {album.releaseYear ? ` · ${num(album.releaseYear)}` : ''}
                  {album.totalDuration > 0 ? ` · ${formatDuration(album.totalDuration, locale)}` : ''}
                </div>
              </Link>
            ))}
          </div>
        )
      )}
      {status === 'ok' && hasMore && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 22 }}>
          <button type="button" style={btnGhost} disabled={moreBusy} onClick={() => void loadMore()}>
            {moreBusy ? tr('loading') : `${tr('loadMore')} (${num(total - albums.length)})`}
          </button>
        </div>
      )}
    </main>
  );
}

const btnGhost: React.CSSProperties = { ...btnGhostToken, minHeight: 40, padding: '7px 13px', fontSize: 13 };
