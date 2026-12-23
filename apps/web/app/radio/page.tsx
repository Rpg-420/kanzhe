'use client';

/**
 * Live radio landing page.
 *
 * The nav has always linked to `/radio/latest`, which only matched the dynamic
 * `[id]` route (a personal-radio page) and therefore dead-ended on "no such
 * listener". This page is the real destination: it lists the 24/7 stations from
 * `/api/v1/radio/stations` and starts one with the shared player.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { btnSolid, surface } from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../i18n';
import { toPlayerTrack, usePlayer } from '../player';
import { useResource } from '../use-resource';
import { api } from '../api';
import { ResourceMessage } from '../resource-state';
import { IconPlay, IconRadio } from '../components/Icons';

interface RadioTrack {
  id: string;
  slug?: string | null;
  title: string;
  artistName: string;
  coverUrl: string | null;
  streamUrl: string;
  duration: number;
}

interface Station {
  slug: string;
  nameFa: string;
  nameEn: string;
  subtitleFa: string;
  subtitleEn: string;
  color: string;
  trackCount: number;
  currentTrack: RadioTrack | null;
  elapsedSeconds?: number;
  queue: RadioTrack[];
}

export default function RadioIndexPage() {
  const player = usePlayer();
  const { locale, num } = useLocale();
  const fa = locale === 'fa';
  const { data, status, error, retry } = useResource<{ stations?: Station[] }>('/radio/stations');
  const loading = status === 'loading';
  const failed = status !== 'ok' && status !== 'loading' && status !== 'idle';
  const [stations, setStations] = useState<Station[]>([]);

  useEffect(() => {
    if (Array.isArray(data?.stations)) setStations(data.stations);
  }, [data]);

  // Live stations advance continuously; revalidate the server clock while the
  // page is visible so a long-open tab does not join a finished track.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void api.get<{ stations?: Station[] }>('/radio/stations').then((res) => {
        if (res.ok && Array.isArray(res.data?.stations)) setStations(res.data.stations);
      });
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <main id="main" className="jm-page">
      <header className="jm-page-head">
        <div>
          <h1 className="jm-page-title">
            <IconRadio size={20} /> {fa ? 'رادیو کانژه' : 'Radio Kanzhe'}
          </h1>
          <p className="jm-page-sub">
            {fa ? 'پخش زندهٔ ۲۴ ساعته، بدون توقف و بدون نیاز به انتخاب' : 'Live around the clock, no stops and nothing to choose'}
          </p>
        </div>
        <span className="jm-page-actions">
          <LocaleToggle />
          <Link href="/" className="jm-ctl">{fa ? 'بازگشت به خانه' : 'Back home'}</Link>
        </span>
      </header>

      <div className="jm-section-head">
        <h2>{fa ? 'ایستگاه‌ها' : 'Stations'}</h2>
        <span className="jm-section-count">
          {num(stations.length)} {fa ? 'ایستگاه' : 'stations'}
        </span>
      </div>

      {loading && (
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }} role="status" aria-live="polite" aria-label={fa ? 'در حال بارگذاری' : 'Loading'}>
          <div className="jm-skeleton" style={{ height: 80, borderRadius: 14 }} />
          <div className="jm-skeleton" style={{ height: 80, borderRadius: 14 }} />
        </div>
      )}
      {failed && (
        <ResourceMessage status={status} error={error} retry={retry} />
      )}

      {status === 'ok' && stations.length === 0 && (
        <p className="jm-page-sub">
          {fa
            ? 'هنوز ایستگاهی ثبت نشده است. از پنل مدیریت می‌توانید ایستگاه بسازید.'
            : 'No stations yet. Create one from the admin panel.'}
        </p>
      )}

      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
        {stations.map((st) => {
          const cover = st.currentTrack?.coverUrl ?? null;
          const queue = st.queue?.length ? st.queue : st.currentTrack ? [st.currentTrack] : [];
          return (
            <article key={st.slug} style={{ ...surface, padding: 12, display: 'flex', gap: 12, alignItems: 'center' }}>
              {cover ? (
                <Image src={cover} alt="" width={56} height={56} style={{ borderRadius: 10, objectFit: 'cover' }} />
              ) : (
                <div style={{ width: 56, height: 56, borderRadius: 10, background: 'var(--surface-elevated)', display: 'grid', placeItems: 'center' }}>
                  <IconRadio size={22} />
                </div>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ fontWeight: 700, margin: 0, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', lineHeight: 1.4 }}>
                  {fa ? st.nameFa : st.nameEn}
                </p>
                <p className="jm-page-sub" style={{ margin: 0, fontSize: 12, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', lineHeight: 1.4 }}>
                  {st.currentTrack
                    ? `${st.currentTrack.title} · ${st.currentTrack.artistName}`
                    : fa ? st.subtitleFa : st.subtitleEn}
                </p>
              </div>
              <button
                type="button"
                style={btnSolid}
                disabled={queue.length === 0}
                onClick={() => {
                  const playlist = queue.map(toPlayerTrack);
                  const start = Math.max(0, playlist.findIndex((t) => t.id === st.currentTrack?.id));
                  player.playTrack(playlist[start] ?? playlist[0]!, playlist);
                  // Join the live broadcast at the position the server reported.
                  const elapsed = st.elapsedSeconds ?? 0;
                  if (elapsed > 0) {
                    window.setTimeout(() => player.seek(elapsed), 700);
                  }
                }}
                aria-label={fa ? `پخش ${st.nameFa}` : `Play ${st.nameEn}`}
              >
                <IconPlay size={16} />
              </button>
            </article>
          );
        })}
      </div>

      <p className="jm-page-sub" style={{ marginTop: 18, fontSize: 13 }}>
        <Link href="/">{fa ? 'بازگشت به خانه' : 'Back home'}</Link>
        {' · '}
        <Link href="/podcasts">{fa ? 'همهٔ پادکست‌ها' : 'All podcasts'}</Link>
      </p>
    </main>
  );
}
