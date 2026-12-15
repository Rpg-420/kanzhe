'use client';

/**
 * Podcasts — the listener-facing catalogue. Shows, subscriptions and episodes
 * all come from real API tables. An episode is playable only when the API can
 * return a real Track attached to it; this page never fabricates a stream and
 * never calls playTrack on a guessed URL. Playback speed is owned by the shared
 * player, so the speed control writes straight to `player.setRate(rate)`.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { api } from '../api';
import { usePlayer, type PlayerTrack } from '../player';
import { storageGet } from '../storage';
import { LocaleToggle, useLocale } from '../i18n';
import { IconPlay } from '../components/Icons';

interface Show {
  id: string;
  title: string;
  description: string | null;
  coverUrl: string | null;
  source: string;
  externalId: string | null;
  createdAt: string;
  episodeCount: number;
  subscribedAt?: string;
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
  episode: { id: string; showId: string; title: string };
  track: PlayerTrack;
  playbackRate: number;
}

/** The four speeds the UI offers; all inside the API's 0.75–2 validator range. */
const SPEEDS = [1, 1.25, 1.5, 2] as const;

export default function PodcastsPage() {
  const { playTrack, setRate } = usePlayer();
  const { t: tr, num, date } = useLocale();
  const [token, setToken] = useState<string | null>(null);
  const [shows, setShows] = useState<Show[]>([]);
  const [subscribed, setSubscribed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Show | null>(null);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [speed, setSpeed] = useState<number>(1);
  const [echo, setEcho] = useState<number | null>(null);
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => { setToken(storageGet('jm_token')); }, []);

  // The shared player owns the actual audio rate; this page only chooses it.
  useEffect(() => { setRate(speed); }, [setRate, speed]);

  useEffect(() => {
    let cancelled = false;
    void api.get<{ shows: Show[] }>('/podcasts').then((res) => {
      if (cancelled) return;
      if (res.ok && res.data) setShows(res.data.shows ?? []);
      else setMsg(res.error ?? tr('errLoad'));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [tr]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void api.get<{ shows: Show[] }>('/podcasts/subscriptions').then((res) => {
      if (cancelled || !res.ok || !res.data) return;
      setSubscribed(new Set((res.data.shows ?? []).map((show) => show.id)));
    });
    return () => { cancelled = true; };
  }, [token]);

  const loadEpisodes = async (show: Show) => {
    setSelected(show);
    setEpisodes([]);
    setMsg('');
    const res = await api.get<{ show: Show; episodes: Episode[] }>(`/podcasts/${encodeURIComponent(show.id)}`);
    if (!res.ok || !res.data) {
      setMsg(res.error ?? tr('errLoad'));
      return;
    }
    setEpisodes(res.data.episodes ?? []);
  };

  const toggleSubscribe = async (show: Show) => {
    if (!token) { setMsg(tr('followNeedsLogin')); return; }
    const wasSubscribed = subscribed.has(show.id);
    setBusy(show.id);
    const res = wasSubscribed
      ? await api.del<{ subscribed: boolean }>(`/podcasts/${encodeURIComponent(show.id)}/subscribe`)
      : await api.post<{ subscribed: boolean }>(`/podcasts/${encodeURIComponent(show.id)}/subscribe`);
    setBusy(null);
    if (!res.ok) { setMsg(res.error ?? tr('msgGenericError')); return; }
    setSubscribed((prev) => {
      const next = new Set(prev);
      if (wasSubscribed) next.delete(show.id);
      else next.add(show.id);
      return next;
    });
    setMsg(wasSubscribed ? tr('podUnfollowed') : tr('podFollowed'));
  };

  const play = async (episode: Episode) => {
    setBusy(episode.id);
    setMsg('');
    // The API is the authority: it answers 409 unless a real Track is attached.
    const res = await api.get<PlayData>(
      `/podcasts/${encodeURIComponent(episode.showId)}/episodes/${encodeURIComponent(episode.id)}/play`,
      { playbackRate: speed },
    );
    setBusy(null);
    if (!res.ok || !res.data) {
      setMsg(res.error ?? tr('podUnplayable'));
      return;
    }
    setEcho(res.data.playbackRate);
    playTrack(res.data.track);
  };

  return (
    <main id="main" className="jm-page">
      <header className="jm-page-head">
        <div>
          <h1 className="jm-page-title">{tr('navPodcasts')}</h1>
          <p className="jm-page-sub">{tr('podIntro')}</p>
        </div>
        <span className="jm-page-actions">
          <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
          <LocaleToggle />
        </span>
      </header>

      <div className="jm-tbar" role="group" aria-label={tr('speed')}>
        <span style={{ ...muted, fontSize: 13 }}>{tr('speed')}:</span>
        {SPEEDS.map((rate) => (
          <button
            key={rate}
            type="button"
            onClick={() => setSpeed(rate)}
            aria-pressed={speed === rate}
            className="jm-ctl"
            data-jm-action="podcast-speed"
          >
            {num(rate)}×
          </button>
        ))}
        {echo !== null && <span style={{ ...muted, fontSize: 12 }}>{tr('podConfirmedSpeed')} {num(echo)}×</span>}
        <span className="jm-tbar-spacer" />
        <Link href="/podcasts/offline" className="jm-ctl">{tr('offlineAction')}</Link>
      </div>

      {msg && <p style={note} role="status">{msg}</p>}
      {!token && <p style={{ ...muted, fontSize: 13 }}>{tr('followNeedsLogin')}</p>}
      {loading && <p style={muted}>{tr('loading')}</p>}
      {!loading && shows.length === 0 && <p style={muted}>{tr('noResults')}</p>}

      <ul className="jm-list" style={{ marginBlockEnd: 24 }}>
        {shows.map((show) => {
          const isSubscribed = subscribed.has(show.id);
          return (
            <li key={show.id} className="jm-row" style={{ alignItems: 'flex-start', paddingBlock: 10 }}>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', flex: 1, minWidth: 0 }}>
                {/* Arbitrary cover hosts; `unoptimized` keeps the original URL. */}
                <Image src={show.coverUrl ?? '/icon.svg'} alt="" width={48} height={48} unoptimized loading="lazy" style={cover} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Link href={`/podcasts/${encodeURIComponent(show.id)}`} style={{ fontWeight: 600, color: 'inherit' }}>
                    {show.title}
                  </Link>
                  {show.description && <div style={{ ...muted, fontSize: 13, marginTop: 2 }}>{show.description}</div>}
                  <div style={{ ...muted, fontSize: 12, marginTop: 4 }}>
                    {num(show.episodeCount)} {tr('podEpisodeUnit')} · {show.source}
                    {selected?.id === show.id ? ` · ${tr('podShowing')}` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <button type="button" onClick={() => void loadEpisodes(show)} className="jm-ctl">{tr('podEpisodes')}</button>
                  <Link href={`/podcasts/offline?id=${encodeURIComponent(show.id)}`} className="jm-ctl jm-desktop-only">{tr('offlineAction')}</Link>
                  <button
                    type="button"
                    onClick={() => void toggleSubscribe(show)}
                    disabled={busy === show.id}
                    aria-pressed={isSubscribed}
                    className="jm-ctl"
                    style={isSubscribed ? { color: 'var(--accent-text)', borderColor: 'var(--accent-text)' } : undefined}
                  >
                    {busy === show.id ? '…' : isSubscribed ? tr('unfollow') : tr('follow')}
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {selected && (
        <section aria-label={tr('podEpisodesOf', { title: selected.title })}>
          <div className="jm-section-head">
            <h2>{tr('podEpisodesOf', { title: selected.title })}</h2>
            <span className="jm-section-count">{num(episodes.length)} قسمت</span>
          </div>
          {episodes.length === 0 && <p style={muted}>{tr('podNoEpisodes')}</p>}
          <ul className="jm-list">
            {episodes.map((episode) => (
              <li key={episode.id} className="jm-row" style={{ paddingBlock: 10 }}>
                <Image src={episode.coverUrl ?? selected?.coverUrl ?? '/icon.svg'} alt="" width={44} height={44} unoptimized loading="lazy" className="jm-row-art" />
                <div className="jm-row-main">
                  <span className="jm-row-title">{episode.title}</span>
                  {episode.description && <span className="jm-row-sub">{episode.description}</span>}
                  <span className="jm-row-sub">
                    {episode.publishedAt ? date(episode.publishedAt) : tr('podNoDate')}
                    {episode.duration ? ` · ${tr('minutesShort', { n: num(Math.round(episode.duration / 60)) })}` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void play(episode)}
                  // A probed source stream is playable on its own; the API stamps
                  // streamCheckedAt for exactly that case.
                  disabled={(!episode.trackId && !episode.streamUrl) || busy === episode.id}
                  title={episode.trackId || episode.streamUrl ? tr('podLinkedTrack') : tr('podNoLinkedTrack')}
                  aria-label={`${tr('play')}: ${episode.title}`}
                  className="jm-ctl jm-ctl-icon"
                  style={busy === episode.id ? undefined : { background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--on-accent)' }}
                  data-jm-action="podcast-play"
                >
                  {busy === episode.id ? '…' : <IconPlay size={16} />}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

const cover: CSSProperties = { borderRadius: 8, objectFit: 'cover', flexShrink: 0 };
const muted: CSSProperties = { color: 'var(--muted)' };
const note: CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', fontSize: 13, margin: '0 0 14px' };
