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
const card: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  padding: 12,
  borderRadius: 14,
  border: '1px solid var(--border)',
  background: 'var(--card)',
  marginBottom: 8,
};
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
        <header style={{ display: 'flex', gap: 16, alignItems: 'center', margin: '18px 0 16px' }}>
          {show.coverUrl ? (
            <Image
              src={show.coverUrl.startsWith('/api/') ? `${process.env.NEXT_PUBLIC_API_URL ?? ''}${show.coverUrl}` : show.coverUrl}
              alt={show.title}
              width={96}
              height={96}
              unoptimized
              style={{ borderRadius: 16, objectFit: 'cover' }}
            />
          ) : (
            <div style={{ width: 96, height: 96, borderRadius: 16, background: 'var(--card)', border: '1px solid var(--border)' }} />
          )}
          <div style={{ minWidth: 0 }}>
            <h1 style={{ fontSize: 24, margin: '0 0 6px' }}>{show.title}</h1>
            {show.description && <p style={{ ...muted, margin: 0 }}>{show.description}</p>}
            <p style={{ ...muted, marginTop: 6 }}>{num(episodes.length)}</p>
          </div>
        </header>
      )}

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14 }}>
        <span style={{ ...muted }}>{t('speed')}</span>
        {SPEEDS.map((rate) => (
          <button
            key={rate}
            onClick={() => setSpeed(rate)}
            style={{
              padding: '4px 10px',
              borderRadius: 999,
              border: '1px solid var(--border)',
              background: speed === rate ? 'var(--accent)' : 'transparent',
              color: speed === rate ? 'var(--on-accent)' : 'inherit',
              cursor: 'pointer',
            }}
          >
            {rate}×
          </button>
        ))}
      </div>

      {msg && <p style={{ ...muted, color: 'var(--accent)' }}>{msg}</p>}

      {episodes.map((episode) => (
        <div key={episode.id} style={card}>
          <button
            onClick={() => void play(episode)}
            disabled={!playable(episode) || busy === episode.id}
            title={playable(episode) ? t('podLinkedTrack') : t('podNoLinkedTrack')}
            style={{
              width: 40,
              height: 40,
              borderRadius: 999,
              border: 'none',
              cursor: playable(episode) ? 'pointer' : 'not-allowed',
              background: playable(episode) ? 'var(--accent)' : 'var(--border)',
              color: playable(episode) ? 'var(--on-accent)' : 'var(--muted)',
              fontWeight: 700,
            }}
          >
            ▶
          </button>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{episode.title}</div>
            <div style={muted}>
              {clock(episode.duration)}
              {episode.description ? ` · ${episode.description}` : ''}
            </div>
          </div>
        </div>
      ))}

      {!loading && episodes.length === 0 && <p style={muted}>{t('podNoEpisodes')}</p>}
    </main>
  );
}
