'use client';

import studio from '../catalog-studio.module.css';
import { Suspense, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { formatDuration, type Track } from '@kanzhe/core';
import { btnSolid, btnGhost as btnGhostToken, surface } from '@kanzhe/ui';
import { pinAudio } from '../offline-audio';
import { LocaleToggle, useLocale } from '../i18n';
import { usePlayer } from '../player';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';
import { EqualizerBars, IconList, IconPin, IconPlay } from '../components/Icons';
import { storageGet } from '../storage';
import { useRoutingConfig } from '../media-routing';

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
  const routing = useRoutingConfig();
  const currentId = player.current?.id;

  const qs = new URLSearchParams({ title });
  if (artist) qs.set('artist', artist);
  const { data, status, error, retry } = useResource<AlbumDetailResponse>(
    title ? `/albums/detail?${qs.toString()}` : null,
  );

  const album = data?.album;
  const tracks = data?.tracks ?? [];
  const [albumNotice, setAlbumNotice] = useState('');
  const [pinProgress, setPinProgress] = useState<{ total: number; done: number; failed: number; cancelled: boolean } | null>(null);
  const pinAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => { pinAbortRef.current?.abort(); }, []);

  const pinAlbumOffline = async () => {
    if (tracks.length === 0) return;
    if (pinProgress && !pinProgress.cancelled) return;
    if (!storageGet('jm_token') && !routing.guestOfflineAllowed) {
      setAlbumNotice(tr('offlineSignInRequired'));
      return;
    }
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (!sw) {
      setAlbumNotice(locale === 'fa' ? 'این مرورگر از ذخیره آفلاین پشتیبانی نمی‌کند.' : 'This browser does not support offline saving.');
      return;
    }
    let worker = sw.controller;
    if (!worker) {
      try {
        const reg = await Promise.race([
          sw.ready,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
        ]);
        worker = reg?.active ?? null;
      } catch {
        worker = null;
      }
    }
    if (!worker) {
      setAlbumNotice(locale === 'fa' ? 'سرویس آفلاین هنوز آماده نیست؛ کمی بعد دوباره تلاش کنید.' : 'The offline service is not ready yet; try again in a moment.');
      return;
    }
    const controller = new AbortController();
    pinAbortRef.current = controller;
    let ready = 0;
    let failed = 0;
    setAlbumNotice('');
    setPinProgress({ total: tracks.length, done: 0, failed: 0, cancelled: false });
    for (const track of tracks) {
      if (controller.signal.aborted) break;
      try {
        await pinAudio(track, controller.signal);
        ready += 1;
      } catch {
        if (controller.signal.aborted) break;
        failed += 1;
      }
      setPinProgress({ total: tracks.length, done: ready, failed, cancelled: controller.signal.aborted });
    }
    const cancelled = controller.signal.aborted;
    setPinProgress(cancelled ? { total: tracks.length, done: ready, failed, cancelled: true } : null);
    pinAbortRef.current = null;
    setAlbumNotice(
      cancelled
        ? `${tr('cancel')}: ${num(ready)} / ${num(tracks.length)}`
        : `${tr('pinnedOffline')}: ${num(ready)} / ${num(tracks.length)}${failed > 0 ? ` (${num(failed)} ${tr('error')})` : ''}`,
    );
  };

  const enqueueAlbum = () => {
    let added = 0;
    for (const t of tracks) {
      if (player.enqueue(t)) added += 1;
    }
    setAlbumNotice(added > 0
      ? tr('albumAddedToQueue', { n: num(added) })
      : tr('albumAllQueued'));
  };

  return (
    <div id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
          <Link href="/albums" className="jm-ctl">{tr('albumsAll')}</Link>
        </div>
        <LocaleToggle style={btnGhost} />
      </div>

      {!title && (
        <div className="jm-empty" style={{ marginTop: 20 }}>
          <strong>{tr('albumMissingTitle')}</strong>
          <p>{tr('albumMissingHint')}</p>
          <Link href="/albums" className="jm-ctl">{tr('albumsAll')}</Link>
        </div>
      )}
      {status === 'loading' && title && (
        <div style={{ display: 'grid', gap: 10, marginTop: 14 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 120, borderRadius: 14 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
        </div>
      )}
      {status !== 'ok' && status !== 'loading' && title && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}

      {status === 'ok' && album && (
        <div className={studio.record}>
          <header className={`jm-detail ${studio.sleeve}`}>
            <Image
              src={album.coverUrl ?? '/icon.svg'}
              alt=""
              width={160}
              height={160}
              unoptimized
              className="jm-detail-art"
            />
            <div className="jm-detail-main">
              <p className="jm-detail-kicker">{tr('fieldAlbum')}</p>
              <h1 className="jm-detail-title"><bdi>{album.albumTitle}</bdi></h1>
              <p className="jm-detail-meta">
                {album.artistId ? (
                  <Link href={`/artist/${encodeURIComponent(album.artistId)}`} style={{ color: 'var(--accent-text)', fontWeight: 700 }}>
                    {album.artistName}
                  </Link>
                ) : (
                  <span>{album.artistName}</span>
                )}
                {' · '}
                {tr('albumsTrackCount', { n: num(album.trackCount) })}
                {album.releaseYear ? ` · ${num(album.releaseYear)}` : ''}
                {album.genre ? ` · ${album.genre}` : ''}
                {album.totalDuration > 0 ? ` · ${formatDuration(album.totalDuration, locale)}` : ''}
              </p>
              <div className={studio.controls}>
                <button
                  type="button"
                  className="jm-ctl"
                  style={{ ...btn, borderRadius: 999 }}
                  disabled={tracks.length === 0}
                  onClick={() => tracks[0] && player.playTrack(tracks[0], tracks)}
                >
                  <IconPlay size={16} /> {tr('albumPlay')}
                </button>
                <button
                  type="button"
                  className="jm-ctl"
                  disabled={tracks.length === 0}
                  onClick={enqueueAlbum}
                >
                  <IconList size={15} /> {tr('queueAddAction')}
                </button>
                {pinProgress && !pinProgress.cancelled ? (
                  <button
                    type="button"
                    className="jm-ctl"
                    onClick={() => pinAbortRef.current?.abort()}
                  >
                    {tr('cancel')} · {num(pinProgress.done)} / {num(pinProgress.total)}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="jm-ctl"
                    disabled={tracks.length === 0}
                    onClick={() => void pinAlbumOffline()}
                  >
                    <IconPin size={15} /> {tr('albumPinOffline')}
                  </button>
                )}
                {pinProgress && pinProgress.cancelled && (
                  <button type="button" className="jm-ctl" onClick={() => void pinAlbumOffline()}>
                    {tr('retryAction')}
                  </button>
                )}
              </div>
              {(albumNotice || pinProgress) && (
                <p role="status" style={{ color: 'var(--accent-text)', fontSize: 13, margin: '10px 0 0' }}>
                  {pinProgress && !pinProgress.cancelled
                    ? `${tr('pinnedOffline')}: ${num(pinProgress.done)} / ${num(pinProgress.total)}${pinProgress.failed ? ` (${num(pinProgress.failed)} ${tr('error')})` : ''}`
                    : albumNotice}
                </p>
              )}
            </div>
          </header>

          <section style={surface}>
            <div className="jm-section-head">
              <h2>{tr('albumTracksHeading')}</h2>
              <span className="jm-section-count">{tr('albumsTrackCount', { n: num(tracks.length) })}</span>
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
                        onClick={() => { player.enqueue(track); }}
                      >
                        <IconList size={16} />
                      </button>
                      <Link href={`/track/${encodeURIComponent(track.id)}`} className="jm-ctl">{tr('archiveDetails')}</Link>
                    </span>
                  </li>
                );
              })}
            </ol>
          </section>
        </div>
      )}
    </div>
  );
}

export default function AlbumDetailPage() {
  return (
    <Suspense
      fallback={(
        <div id="main" className="jm-page">
          <div style={{ display: 'grid', gap: 10 }} role="status" aria-live="polite">
            <div className="jm-skeleton" style={{ height: 120, borderRadius: 14 }} />
            <div className="jm-skeleton" style={{ height: 52 }} />
          </div>
        </div>
      )}
    >
      <AlbumDetailContent />
    </Suspense>
  );
}

const btn: React.CSSProperties = { ...btnSolid, padding: '9px 18px', fontSize: 13 };
const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '7px 13px', fontSize: 13 };
