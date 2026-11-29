'use client';

import { Suspense, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { formatDuration, streamProxyUrl, type Track } from '@jamiomusic/core';
import { btnSolid, btnGhost as btnGhostToken, pageWrap, surface } from '@jamiomusic/ui';
import { API } from '../api';
import { LocaleToggle, useLocale } from '../i18n';
import { usePlayer } from '../player';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';

interface AlbumDetailResponse {
  album: {
    albumTitle: string;
    artistName: string;
    artistId: string | null;
    coverUrl: string | null;
    releaseYear: number | null;
    genre: string | null;
    trackCount: number;
    totalDuration: number;
  };
  tracks: Track[];
}

function AlbumDetailContent() {
  const searchParams = useSearchParams();
  const title = searchParams.get('title') ?? '';
  const artist = searchParams.get('artist') ?? '';

  const { locale, t: tr, num } = useLocale();
  const player = usePlayer();
  const currentId = player.current?.id;

  const qs = new URLSearchParams({ title });
  if (artist) qs.set('artist', artist);
  const { data, status, error, retry } = useResource<AlbumDetailResponse>(
    title ? `/albums/detail?${qs.toString()}` : null,
  );

  const album = data?.album;
  const tracks = data?.tracks ?? [];
  const [albumNotice, setAlbumNotice] = useState('');

  const pinAlbumOffline = () => {
    if (tracks.length === 0) return;
    for (const t of tracks) {
      const url = streamProxyUrl(t.id, API);
      navigator.serviceWorker?.controller?.postMessage({ type: 'jm-pin', url });
    }
    setAlbumNotice(`${num(tracks.length)} قطعه آلبوم برای پخش آفلاین در کش ذخیره شد ✓`);
  };

  const enqueueAlbum = () => {
    let added = 0;
    for (const t of tracks) {
      if (player.enqueue(t)) added += 1;
    }
    setAlbumNotice(added > 0 ? `${num(added)} قطعه به صف پخش اضافه شد ✓` : 'همه قطعات آلبوم از قبل در صف هستند.');
  };

  return (
    <main id="main" style={wrap}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div style={{ display: 'flex', gap: 14 }}>
          <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
          <Link href="/albums" style={{ color: 'var(--accent)' }}>همه آلبوم‌ها</Link>
        </div>
        <LocaleToggle style={btnGhost} />
      </div>

      {!title && <p style={{ ...surface, marginTop: 20 }}>عنوان آلبوم مشخص نشده است.</p>}
      {status === 'loading' && title && <p style={{ color: 'var(--muted)' }}>{tr('loading')}</p>}
      {status !== 'ok' && status !== 'loading' && title && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}

      {status === 'ok' && album && (
        <>
          <header style={{ display: 'flex', gap: 20, alignItems: 'center', margin: '22px 0', flexWrap: 'wrap' }}>
            <Image
              src={album.coverUrl ?? '/icon.svg'}
              alt=""
              width={140}
              height={140}
              unoptimized
              style={{ borderRadius: 16, objectFit: 'cover', background: 'var(--border)' }}
            />
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 700, marginBottom: 4 }}>آلبوم</div>
              <h1 style={{ margin: '0 0 8px', fontSize: 28 }}>{album.albumTitle}</h1>
              <div style={{ fontSize: 15, marginBottom: 8 }}>
                {album.artistId ? (
                  <Link href={`/artist/${encodeURIComponent(album.artistId)}`} style={{ color: 'var(--accent)', fontWeight: 600 }}>
                    {album.artistName}
                  </Link>
                ) : (
                  <span>{album.artistName}</span>
                )}
              </div>
              <div style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 14 }}>
                {num(album.trackCount)} قطعه
                {album.releaseYear ? ` · ${num(album.releaseYear)}` : ''}
                {album.genre ? ` · ${album.genre}` : ''}
                {album.totalDuration > 0 ? ` · ${formatDuration(album.totalDuration, locale)}` : ''}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  style={btn}
                  disabled={tracks.length === 0}
                  onClick={() => tracks[0] && player.playTrack(tracks[0], tracks)}
                >
                  ▶ پخش آلبوم
                </button>
                <button
                  type="button"
                  style={btnGhost}
                  disabled={tracks.length === 0}
                  onClick={enqueueAlbum}
                >
                  + افزودن به صف
                </button>
                <button
                  type="button"
                  style={btnGhost}
                  disabled={tracks.length === 0}
                  onClick={pinAlbumOffline}
                >
                  📌 ذخیره آفلاین آلبوم
                </button>
              </div>
              {albumNotice && (
                <p role="status" style={{ color: 'var(--accent)', fontSize: 13, margin: '10px 0 0' }}>
                  {albumNotice}
                </p>
              )}
            </div>
          </header>

          <section style={surface}>
            <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
              {tracks.map((track, idx) => (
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
                  <span style={{ color: 'var(--muted)', width: 24, fontSize: 13 }}>{num(idx + 1)}</span>
                  <button
                    type="button"
                    onClick={() => player.playTrack(track, tracks)}
                    style={{ flex: 1, minWidth: 0, textAlign: 'start', background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit' }}
                  >
                    <div style={{ fontWeight: 600 }}>{track.title}</div>
                  </button>
                  {track.duration ? (
                    <span style={{ color: 'var(--muted)', fontSize: 12 }} dir="ltr">
                      {formatDuration(track.duration, locale)}
                    </span>
                  ) : null}
                  <Link href={`/track/${encodeURIComponent(track.id)}`} style={{ ...btnGhost, fontSize: 12 }}>
                    جزئیات
                  </Link>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
    </main>
  );
}

export default function AlbumDetailPage() {
  return (
    <Suspense fallback={<main style={wrap}><p style={{ color: 'var(--muted)' }}>…</p></main>}>
      <AlbumDetailContent />
    </Suspense>
  );
}

const wrap: React.CSSProperties = { ...pageWrap, maxWidth: 820 };
const btn: React.CSSProperties = { ...btnSolid, padding: '8px 20px' };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '6px 12px', fontSize: 13 };
