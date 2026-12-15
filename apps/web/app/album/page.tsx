'use client';

import { Suspense, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { formatDuration, streamProxyUrl, type Track } from '@jamiomusic/core';
import { btnSolid, btnGhost as btnGhostToken, surface } from '@jamiomusic/ui';
import { API } from '../api';
import { LocaleToggle, useLocale } from '../i18n';
import { usePlayer } from '../player';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';
import { EqualizerBars, IconList, IconPin, IconPlay } from '../components/Icons';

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
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
          <Link href="/albums" className="jm-ctl">همه آلبوم‌ها</Link>
        </div>
        <LocaleToggle style={btnGhost} />
      </div>

      {!title && (
        <div className="jm-empty" style={{ marginTop: 20 }}>
          <strong>عنوان آلبوم مشخص نشده</strong>
          <p>این صفحه از لینک آلبوم باز می‌شود؛ از فهرست آلبوم‌ها یکی را انتخاب کن.</p>
          <Link href="/albums" className="jm-ctl">همه آلبوم‌ها</Link>
        </div>
      )}
      {status === 'loading' && title && <p style={{ color: 'var(--muted)' }}>{tr('loading')}</p>}
      {status !== 'ok' && status !== 'loading' && title && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}

      {status === 'ok' && album && (
        <>
          <header className="jm-detail">
            <Image
              src={album.coverUrl ?? '/icon.svg'}
              alt=""
              width={160}
              height={160}
              unoptimized
              className="jm-detail-art"
            />
            <div className="jm-detail-main">
              <p className="jm-detail-kicker">آلبوم</p>
              <h1 className="jm-detail-title">{album.albumTitle}</h1>
              <p className="jm-detail-meta">
                {album.artistId ? (
                  <Link href={`/artist/${encodeURIComponent(album.artistId)}`} style={{ color: 'var(--accent-text)', fontWeight: 700 }}>
                    {album.artistName}
                  </Link>
                ) : (
                  <span>{album.artistName}</span>
                )}
                {' · '}
                {num(album.trackCount)} قطعه
                {album.releaseYear ? ` · ${num(album.releaseYear)}` : ''}
                {album.genre ? ` · ${album.genre}` : ''}
                {album.totalDuration > 0 ? ` · ${formatDuration(album.totalDuration, locale)}` : ''}
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="jm-ctl"
                  style={{ ...btn, borderRadius: 999 }}
                  disabled={tracks.length === 0}
                  onClick={() => tracks[0] && player.playTrack(tracks[0], tracks)}
                >
                  <IconPlay size={16} /> پخش آلبوم
                </button>
                <button
                  type="button"
                  className="jm-ctl"
                  disabled={tracks.length === 0}
                  onClick={enqueueAlbum}
                >
                  <IconList size={15} /> افزودن به صف
                </button>
                <button
                  type="button"
                  className="jm-ctl"
                  disabled={tracks.length === 0}
                  onClick={pinAlbumOffline}
                >
                  <IconPin size={15} /> ذخیره آفلاین آلبوم
                </button>
              </div>
              {albumNotice && (
                <p role="status" style={{ color: 'var(--accent-text)', fontSize: 13, margin: '10px 0 0' }}>
                  {albumNotice}
                </p>
              )}
            </div>
          </header>

          <section style={surface}>
            <div className="jm-section-head">
              <h2>قطعات آلبوم</h2>
              <span className="jm-section-count">{num(tracks.length)} قطعه</span>
            </div>
            <ol className="jm-list">
              {tracks.map((track, idx) => {
                const active = currentId === track.id;
                return (
                  <li key={track.id} className="jm-row" data-active={active ? 'true' : undefined}>
                    <span className="jm-row-idx">{num(idx + 1)}</span>
                    <Image
                      src={track.coverUrl ?? album.coverUrl ?? '/icon.svg'}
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
                      {track.artistName && album.artistName && track.artistName !== album.artistName ? (
                        <span className="jm-row-sub">{track.artistName}</span>
                      ) : null}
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
                        onClick={() => { player.enqueue(track); }}
                      >
                        <IconList size={16} />
                      </button>
                      <Link href={`/track/${encodeURIComponent(track.id)}`} className="jm-ctl">جزئیات</Link>
                    </span>
                  </li>
                );
              })}
            </ol>
          </section>
        </>
      )}
    </main>
  );
}

export default function AlbumDetailPage() {
  return (
    <Suspense fallback={<main id="main" className="jm-page"><p style={{ color: 'var(--muted)' }}>…</p></main>}>
      <AlbumDetailContent />
    </Suspense>
  );
}

const btn: React.CSSProperties = { ...btnSolid, padding: '9px 18px', fontSize: 13 };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '7px 13px', fontSize: 13 };
