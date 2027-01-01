'use client';

/**
 * Podcasts — the listener-facing catalogue. Shows, subscriptions and episodes
 * all come from real API tables. An episode is playable only when the API can
 * return a real Track attached to it; this page never fabricates a stream and
 * never calls playTrack on a guessed URL. Playback speed is owned by the shared
 * player, so the speed control writes straight to `player.setRate(rate)`.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { api } from '../api';
import { usePlayer, type PlayerTrack } from '../player';
import { storageGet } from '../storage';
import { LocaleToggle, useLocale } from '../i18n';
import { IconPlay } from '../components/Icons';
import { ResourceMessage } from '../resource-state';
import { resourceStatusOf, type ResourceStatus } from '../use-resource';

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
  playable: boolean;
}

interface PlayData {
  episode: { id: string; showId: string; title: string };
  track: PlayerTrack;
  playbackRate: number;
}

/** The four speeds the UI offers; all inside the API's 0.75–2 validator range. */
const SPEEDS = [1, 1.25, 1.5, 2] as const;

/** Raw feed identifiers are machine values; show a readable label instead. */
const SOURCE_LABELS: Record<string, { fa: string; en: string }> = {
  rss: { fa: 'خوراک RSS', en: 'RSS feed' },
  itunes: { fa: 'اپل پادکست', en: 'Apple Podcasts' },
  spotify: { fa: 'اسپاتیفای', en: 'Spotify' },
  soundcloud: { fa: 'ساندکلود', en: 'SoundCloud' },
  youtube: { fa: 'یوتیوب', en: 'YouTube' },
  manual: { fa: 'دستی', en: 'Manual' },
};
function sourceLabel(source: string, locale: 'fa' | 'en'): string {
  const entry = SOURCE_LABELS[source.trim().toLowerCase()];
  return entry ? entry[locale] : source;
}

export default function PodcastsPage() {
  const { playTrack, setRate } = usePlayer();
  const { locale, t: tr, num, date } = useLocale();
  const [token, setToken] = useState<string | null>(null);
  const [tokenReady, setTokenReady] = useState(false);
  const [query, setQuery] = useState('');
  const [following, setFollowing] = useState(false);
  const [shows, setShows] = useState<Show[]>([]);
  const [showsStatus, setShowsStatus] = useState<ResourceStatus>('loading');
  const [showsError, setShowsError] = useState<string | null>(null);
  const [showsNonce, setShowsNonce] = useState(0);
  const [subscribed, setSubscribed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Show | null>(null);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [speed, setSpeed] = useState<number>(1);
  const [echo, setEcho] = useState<number | null>(null);
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [episodesStatus, setEpisodesStatus] = useState<ResourceStatus>('idle');
  const [episodesError, setEpisodesError] = useState<string | null>(null);
  const episodesSeq = useRef(0);

  useEffect(() => {
    const sync = () => {
      setToken(storageGet('jm_token'));
      setTokenReady(true);
    };
    sync();
    window.addEventListener('jm-auth-changed', sync);
    return () => window.removeEventListener('jm-auth-changed', sync);
  }, []);

  // The shared player owns the actual audio rate; this page only chooses it.
  // Reset on leave so a 1.5× podcast session never leaks into music playback.
  // Keep the setter in a ref: its identity may change per provider render and
  // must not tear down/re-run this effect (which would reset the rate mid-show).
  const setRateRef = useRef(setRate);
  setRateRef.current = setRate;
  useEffect(() => { setRateRef.current(speed); }, [speed]);
  useEffect(() => () => { setRateRef.current(1); }, []);

  useEffect(() => {
    let cancelled = false;
    setShowsStatus('loading');
    setShowsError(null);
    void api.get<{ shows: Show[] }>('/podcasts').then((res) => {
      if (cancelled) return;
      if (res.ok && res.data) {
        setShows(res.data.shows ?? []);
        setShowsStatus('ok');
        setShowsError(null);
      } else {
        setShows([]);
        setShowsStatus(resourceStatusOf(res.status));
        setShowsError(res.error ?? tr('errLoad'));
      }
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [tr, showsNonce]);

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
    const seq = episodesSeq.current + 1;
    episodesSeq.current = seq;
    setSelected(show);
    setEpisodes([]);
    setEpisodesError(null);
    setEpisodesStatus('loading');
    setMsg('');
    const res = await api.get<{ show: Show; episodes: Episode[] }>(`/podcasts/${encodeURIComponent(show.id)}`);
    // Ignore a slow response for a show the listener already moved past.
    if (episodesSeq.current !== seq) return;
    if (!res.ok || !res.data) {
      setEpisodesStatus(resourceStatusOf(res.status));
      setEpisodesError(res.error ?? tr('errLoad'));
      return;
    }
    setEpisodes(res.data.episodes ?? []);
    setEpisodesStatus('ok');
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

  const matches = shows.filter((show) => (!following || subscribed.has(show.id)) &&
    show.title.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div id="main" className="jm-page">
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
      {tokenReady && !token && <p style={{ ...muted, fontSize: 13 }}>{tr('followNeedsLogin')}</p>}
      {(loading || showsStatus === 'loading') && (
        <div style={{ display: 'grid', gap: 8 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 56 }} />
          <div className="jm-skeleton" style={{ height: 56 }} />
        </div>
      )}
      {showsStatus !== 'ok' && showsStatus !== 'loading' && showsStatus !== 'idle' && (
        <ResourceMessage status={showsStatus} error={showsError} retry={() => setShowsNonce((n) => n + 1)} />
      )}
      {showsStatus === 'ok' && shows.length === 0 && <p style={muted}>{tr('noResults')}</p>}

      <div className="studio-filters">
        <input type="search" placeholder={locale === 'fa' ? 'نام پادکست' : 'Podcast name'}
          aria-label={locale === 'fa' ? 'جست‌وجوی پادکست' : 'Search podcasts'} value={query} onChange={e => setQuery(e.target.value)} />
        {subscribed.size > 0 || following ? <button type="button" aria-pressed={following} onClick={() => setFollowing(!following)}>
          {locale === 'fa' ? 'دنبال‌شده‌ها' : 'Following'}
        </button> : null}
        <span aria-live="polite">{num(matches.length)} {tr('navPodcasts')}</span>
      </div>
      {shows.length > 0 && !matches.length && <p>{tr('noResults')}</p>}
      {selected && (
        <section aria-label={tr('podEpisodesOf', { title: selected.title })}>
          <div className="jm-section-head">
            <h2>{tr('podEpisodesOf', { title: selected.title })}</h2>
            <span className="jm-section-count">
              {episodesStatus === 'ok' ? `${num(episodes.length)} ${tr('podEpisodeUnit')}` : tr('loading')}
            </span>
          </div>
          {episodesStatus === 'loading' && (
            <div style={{ display: 'grid', gap: 8 }} role="status" aria-live="polite" aria-label={tr('loading')}>
              <div className="jm-skeleton" style={{ height: 52 }} />
              <div className="jm-skeleton" style={{ height: 52 }} />
            </div>
          )}
          {episodesStatus !== 'ok' && episodesStatus !== 'loading' && episodesStatus !== 'idle' && (
            <ResourceMessage
              status={episodesStatus}
              error={episodesError}
              retry={() => void loadEpisodes(selected)}
              messages={{ notfound: 'notFoundTitle' }}
            />
          )}
          {episodesStatus === 'ok' && episodes.length === 0 && <p style={muted}>{tr('podNoEpisodes')}</p>}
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
                  disabled={!episode.playable || busy === episode.id}
                  title={episode.playable ? tr('podLinkedTrack') : tr('podNoLinkedTrack')}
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
      <ul className="studio-podcasts" style={{ marginBlockEnd: 24 }}>
        {matches.map((show) => {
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
                    {num(show.episodeCount)} {tr('podEpisodeUnit')} · {sourceLabel(show.source, locale)}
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

    </div>
  );
}

const cover: CSSProperties = { borderRadius: 8, objectFit: 'cover', flexShrink: 0 };
const muted: CSSProperties = { color: 'var(--muted)' };
const note: CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', fontSize: 13, margin: '0 0 14px' };
