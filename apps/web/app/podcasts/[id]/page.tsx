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
import { useEffect, useState, type CSSProperties } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { api } from '../../api';
import { usePlayer, type PlayerTrack } from '../../player';
import { LocaleToggle, useLocale } from '../../i18n';
import { IconPlay } from '../../components/Icons';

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

const clock = (seconds: number | null): string => {
  if (!seconds || seconds <= 0) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

export default function PodcastShowPage() {
  const params = useParams<{ id: string }>();
  const id = typeof params?.id === 'string' ? params.id : '';
  const { t, num } = useLocale();
  const { playTrack } = usePlayer();
  const [show, setShow] = useState<Show | null>(null);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [speed, setSpeed] = useState<number>(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    setLoading(true);
    void api
      .get<{ show: Show; episodes: Episode[] }>(`/podcasts/${encodeURIComponent(id)}`)
      .then((res) => {
        if (!alive) return;
        if (res.ok && res.data) {
          setShow(res.data.show);
          setEpisodes(res.data.episodes ?? []);
        } else {
          setMsg(res.error ?? '');
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [id]);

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

      {loading && <p style={{ ...muted, marginTop: 16 }}>{t('loading')}</p>}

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
            <p className="jm-detail-kicker">پادکست</p>
            <h1 className="jm-detail-title">{show.title}</h1>
            <p className="jm-detail-meta">
              {num(episodes.length)} قسمت
              {show.description ? ` · ${show.description}` : ''}
            </p>
          </div>
        </header>
      )}

      <div className="jm-chips" role="group" aria-label={t('speed')} style={{ marginBottom: 14 }}>
        <span className="jm-section-count" style={{ alignSelf: 'center' }}>{t('speed')}</span>
        {SPEEDS.map((rate) => (
          <button key={rate} type="button" className="jm-chip" aria-pressed={speed === rate} onClick={() => setSpeed(rate)}>
            {rate}×
          </button>
        ))}
      </div>

      {msg && <p style={{ ...muted, color: 'var(--accent)' }}>{msg}</p>}

      {episodes.length > 0 && (
        <div className="jm-section-head">
          <h2>قسمت‌ها</h2>
          <span className="jm-section-count">{num(episodes.length)} قسمت</span>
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
                {clock(episode.duration)}
                {episode.description ? ` · ${episode.description}` : ''}
              </span>
            </div>
          </li>
        ))}
      </ul>

      {!loading && episodes.length === 0 && (
        <div className="jm-empty">
          <strong>{t('podNoEpisodes')}</strong>
          <p>وقتی قسمتی منتشر شود، همین‌جا با دکمهٔ پخش می‌آید.</p>
        </div>
      )}
    </main>
  );
}
