'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { btnSolid, surface } from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../../i18n';
import { toPlayerTrack, usePlayer } from '../../player';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { EqualizerBars, IconPlay, IconRadio } from '../../components/Icons';
import { relativeTime } from '../../relative-time';
import { formatDuration, localeTag } from '@jamiomusic/core';

interface RadioTrack {
  id: string;
  title: string;
  artistName: string;
  coverUrl: string | null;
  streamUrl: string;
  duration: number;
  genre?: string | null;
  playedAt: string;
  isLive?: boolean;
}

interface UserRadioData {
  user: { id: string; displayName: string; showActivity: boolean };
  nowPlaying: RadioTrack | null;
  recentTracks: RadioTrack[];
}

export default function PersonalRadioPage({ params }: { params: Promise<{ id: string }> }) {
  const player = usePlayer();
  const { locale, t: tr, num } = useLocale();
  const [id, setId] = useState<string | null>(null);

  useEffect(() => {
    void params.then((p) => setId(p.id));
  }, [params]);

  const { data, status, error, retry } = useResource<UserRadioData>(
    id ? `/users/${encodeURIComponent(id)}/radio` : null,
  );

  function tuneIn() {
    if (!data?.recentTracks.length) return;
    player.setEndlessRadio(true);
    const queue = data.recentTracks.map((t) => toPlayerTrack({
      id: t.id,
      title: t.title,
      artistName: t.artistName,
      coverUrl: t.coverUrl,
      streamUrl: t.streamUrl,
      duration: t.duration,
    }));
    player.playQueue(queue, 0);
  }

  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
        <Link href={id ? `/u/${encodeURIComponent(id)}` : '/'} className="jm-ctl">
          {locale === 'fa' ? '→' : '←'} {locale === 'fa' ? 'بازگشت به پروفایل' : 'Back to profile'}
        </Link>
        <LocaleToggle />
      </div>

      {status === 'loading' && (
        <div style={{ display: 'grid', gap: 10 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 120, borderRadius: 14 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
        </div>
      )}
      {status !== 'ok' && status !== 'loading' && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}

      {status === 'ok' && data && (
        <>
          <header className="jm-detail" style={{ alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
              <Image
                src={data.nowPlaying?.coverUrl || '/icon.svg'}
                alt=""
                width={120}
                height={120}
                unoptimized
                style={{ borderRadius: 14, objectFit: 'cover', background: 'var(--border)', flexShrink: 0, boxShadow: '0 12px 28px rgba(0,0,0,0.4)' }}
              />
              <div style={{ flex: 1, minWidth: 200 }}>
                {data.nowPlaying?.isLive ? (
                  <span className="jm-live-pill">در حال پخش زنده</span>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 700 }}>
                    <IconRadio size={16} /> ایستگاه رادیوی شخصی
                  </div>
                )}
                <h1 className="jm-detail-title" style={{ margin: '4px 0' }}>رادیو {data.user.displayName}</h1>
                {data.nowPlaying ? (
                  <p style={{ margin: '4px 0 12px', color: 'var(--muted)' }}>
                    آخرین قطعه: <strong style={{ color: 'var(--fg)' }}>{data.nowPlaying.title}</strong> — {data.nowPlaying.artistName}
                    {' '}({relativeTime(data.nowPlaying.playedAt, localeTag(locale))})
                  </p>
                ) : (
                  <p style={{ margin: '4px 0 12px', color: 'var(--muted)' }}>
                    {data.user.showActivity
                      ? 'هنوز هیچ قطعه‌ای در این ایستگاه پخش نشده است.'
                      : 'این کاربر نمایش فعالیت‌های شنیداری خود را خصوصی کرده است.'}
                  </p>
                )}
                {data.recentTracks.length > 0 && (
                  <button type="button" style={{ ...btn, borderRadius: 999 }} onClick={tuneIn}>
                    <IconPlay size={16} /> {locale === 'fa' ? 'هم‌شنوایی و پخش ایستگاه' : 'Listen together'} ({num(data.recentTracks.length)})
                  </button>
                )}
              </div>
            </div>
          </header>

          {data.recentTracks.length > 0 && (
            <section style={card}>
              <div className="jm-section-head">
                <h2>قطعات اخیر ایستگاه</h2>
                <span className="jm-section-count">{num(data.recentTracks.length)} {locale === 'fa' ? 'قطعه' : 'tracks'}</span>
              </div>
              <ul className="jm-list">
                {data.recentTracks.map((track, idx) => {
                  const active = player.current?.id === track.id;
                  return (
                    <li key={track.id} className="jm-row" data-active={active ? 'true' : undefined}>
                      <Image
                        src={track.coverUrl || '/icon.svg'}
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
                          {track.genre ? ` · ${track.genre}` : ''}
                          {' · '}
                          {relativeTime(track.playedAt, localeTag(locale))}
                        </span>
                      </div>
                      {track.duration ? (
                        <span className="jm-row-dur" dir="ltr">{formatDuration(track.duration, locale)}</span>
                      ) : null}
                      <button
                        type="button"
                        className="jm-ctl jm-ctl-icon"
                        aria-label={`${tr('play')}: ${track.title}`}
                        onClick={() => {
                          const queue = data.recentTracks.map((t) => toPlayerTrack({
                            id: t.id,
                            title: t.title,
                            artistName: t.artistName,
                            coverUrl: t.coverUrl,
                            streamUrl: t.streamUrl,
                            duration: t.duration,
                          }));
                          player.playQueue(queue, idx);
                        }}
                      >
                        <IconPlay size={16} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}
    </main>
  );
}

const card: React.CSSProperties = { ...surface, padding: 16, marginBottom: 14 };
const btn = btnSolid;
