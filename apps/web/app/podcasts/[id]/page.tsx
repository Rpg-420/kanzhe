'use client';

/**
 * One podcast show, with its episodes.
 *
 * The catalogue page could open a show but had nowhere to go: the list of
 * episodes lived only inside the same page's state, so a show could not be
 * linked to, shared, or refreshed. This is that missing page. Playback goes
 * through the same API route as everywhere else — the API decides whether an
 * episode is playable (an attached track, or a stream it has probed itself) and
 * this page never guesses a URL.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { api } from '../../api';
import { usePlayer, type PlayerTrack } from '../../player';
import { LocaleToggle, useLocale } from '../../i18n';
import { IconPlay } from '../../components/Icons';
import { ResourceMessage } from '../../resource-state';
import { useResource } from '../../use-resource';

interface Show {
  id: string;
  title: string;
  description: string | null;
  coverUrl: string | null;
  source: string;
}

interface Episode {
  id: string;
  showId: string;
  title: string;
  description: string | null;
  publishedAt: string | null;
  duration: number | null;
  coverUrl: string | null;
  streamUrl: string | null;
  trackId: string | null;
}

interface PlayData {
  track: PlayerTrack;
  playbackRate: number;
}

const SPEEDS = [1, 1.25, 1.5, 2] as const;

const wrap: CSSProperties = { maxWidth: 860, margin: '0 auto', padding: '18px 16px 120px' };
const muted: CSSProperties = { color: 'var(--muted)', fontSize: 13, margin: 0 };

/** `h:mm:ss` / `m:ss` in the locale's digits. */
function formatClock(seconds: number | null, locale: 'fa' | 'en', num: (n: number) => string): string {
  if (!seconds || seconds <= 0) return '';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const zero = locale === 'fa' ? '۰' : '0';
  const two = (value: number) => num(value).padStart(2, zero);
  return h > 0 ? `${num(h)}:${two(m)}:${two(sec)}` : `${num(m)}:${two(sec)}`;
}

export default function PodcastShowPage() {
  const params = useParams<{ id: string }>();
  const id = typeof params?.id === 'string' ? params.id : '';
  const { locale, t, num, date } = useLocale();
  const { playTrack, setRate } = usePlayer();
  const [speed, setSpeed] = useState<number>(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState('');

  // The shared player owns the audio rate; bind the chips to it and reset on
  // leave so a 1.5× show never leaks into ordinary music playback. The setter
  // is kept in a ref so a provider re-render cannot reset the rate mid-episode.
  const setRateRef = useRef(setRate);
  setRateRef.current = setRate;
  useEffect(() => { setRateRef.current(speed); }, [speed]);
  useEffect(() => () => { setRateRef.current(1); }, []);

  // useResource cancels stale requests when the id changes, so an older
  // response can never overwrite the show now on screen.
  const { data, status, error, retry } = useResource<{ show: Show; episodes: Episode[] }>(
    id ? `/podcasts/${encodeURIComponent(id)}` : null,
  );
  const show = data?.show ?? null;
  const episodes = data?.episodes ?? [];

  const play = async (episode: Episode) => {
    setBusy(episode.id);
    setMsg('');
    const res = await api.get<PlayData>(
      `/podcasts/${encodeURIComponent(episode.showId)}/episodes/${encodeURIComponent(episode.id)}/play`,
      { playbackRate: speed },
    );
    setBusy(null);
    if (!res.ok || !res.data) {
      setMsg(res.error ?? t('podUnplayable'));
      return;
    }
    setRate(res.data.playbackRate ?? speed);
    playTrack(res.data.track);
  };

  const playable = (episode: Episode): boolean => Boolean(episode.trackId || episode.streamUrl);

  return (
    <main id="main" style={wrap}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <Link href="/podcasts" style={{ color: 'var(--accent)' }}>
          {t('navPodcasts')}
        </Link>
        <LocaleToggle />
      </div>

      {status === 'loading' && (
        <div style={{ display: 'grid', gap: 12, marginTop: 16 }} role="status" aria-live="polite" aria-label={t('loading')}>
          <div className="jm-skeleton" style={{ height: 160, borderRadius: 14 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
        </div>
      )}

      {status !== 'ok' && status !== 'loading' && status !== 'idle' && (
        <div style={{ marginTop: 16 }}>
          <ResourceMessage status={status} error={error} retry={retry} messages={{ notfound: 'notFoundTitle' }} />
        </div>
      )}

      {show && (
        <header className="jm-detail">
          {show.coverUrl ? (
            <Image
              src={show.coverUrl.startsWith('/api/') ? `${process.env.NEXT_PUBLIC_API_URL ?? ''}${show.coverUrl}` : show.coverUrl}
              alt={show.title}
              width={160}
              height={160}
              unoptimized
              className="jm-detail-art"
            />
          ) : (
            <div className="jm-detail-art" style={{ width: 160, height: 160, background: 'var(--card)' }} />
          )}
          <div className="jm-detail-main">
            <p className="jm-detail-kicker">{t('podKicker')}</p>
            <h1 className="jm-detail-title">{show.title}</h1>
            <p className="jm-detail-meta">
              {num(episodes.length)} {t('podEpisodeUnit')}
              {show.description ? ` · ${show.description}` : ''}
            </p>
          </div>
        </header>
      )}

      {show && (
        <div className="jm-chips" role="group" aria-label={t('speed')} style={{ marginBottom: 14 }}>
          <span className="jm-section-count" style={{ alignSelf: 'center' }}>{t('speed')}</span>
          {SPEEDS.map((rate) => (
            <button key={rate} type="button" className="jm-chip" aria-pressed={speed === rate} onClick={() => setSpeed(rate)}>
              {num(rate)}×
            </button>
          ))}
        </div>
      )}

      {msg && <p style={{ ...muted, color: 'var(--accent)' }} role="status">{msg}</p>}

      {status === 'ok' && episodes.length > 0 && (
        <div className="jm-section-head">
          <h2>{t('podEpisodes')}</h2>
          <span className="jm-section-count">{num(episodes.length)} {t('podEpisodeUnit')}</span>
        </div>
      )}
      <ul className="jm-list">
        {episodes.map((episode) => (
          <li key={episode.id} className="jm-row">
            <button
              type="button"
              className="jm-ctl jm-ctl-icon"
              onClick={() => void play(episode)}
              disabled={!playable(episode) || busy === episode.id}
              title={playable(episode) ? t('podLinkedTrack') : t('podNoLinkedTrack')}
              aria-label={`${t('play')}: ${episode.title}`}
            >
              <IconPlay size={16} />
            </button>
            <div className="jm-row-main">
              <span className="jm-row-title"><span>{episode.title}</span></span>
              <span className="jm-row-sub">
                {episode.publishedAt ? date(episode.publishedAt) : t('podNoDate')}
                {episode.duration ? ` · ${formatClock(episode.duration, locale, num)}` : ''}
                {episode.description ? ` · ${episode.description}` : ''}
              </span>
            </div>
          </li>
        ))}
      </ul>

      {status === 'ok' && episodes.length === 0 && (
        <div className="jm-empty">
          <strong>{t('podNoEpisodes')}</strong>
          <p>{t('podEmptyHint')}</p>
        </div>
      )}
    </main>
  );
}
