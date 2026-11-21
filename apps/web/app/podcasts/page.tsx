'use client';

/**
 * Podcasts — the listener-facing catalogue. Shows, subscriptions and episodes
 * all come from real API tables. An episode is playable only when the API can
 * return a real Track attached to it; this page never fabricates a stream and
 * never calls playTrack on a guessed URL. Playback speed is owned by the shared
 * player, so the speed control writes straight to `player.setRate(rate)`.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { api } from '../api';
import { usePlayer, type PlayerTrack } from '../player';
import { storageGet } from '../storage';
import { LocaleToggle, useLocale } from '../i18n';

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

/** Feature-specific copy not yet represented in the shared message catalog. */
const text = {
  fa: {
    intro: 'تنها قسمتهایی قابل پخشاند که آهنگ واقعی به آنها متصل شده باشد.',
    unfollowed: 'اشتراک لغو شد.',
    followed: 'پادکست دنبال شد.',
    unplayable: 'این قسمت آهنگ قابل پخش ندارد.',
    confirmedSpeed: 'سرعت تأییدشده:',
    episodeUnit: 'قسمت',
    showing: 'در حال نمایش',
    episodes: 'قسمتها',
    episodesOf: (title: string) => `قسمتهای ${title}`,
    noEpisodes: 'قسمتی یافت نشد.',
    noDate: 'بدون تاریخ',
    linkedTrack: 'پخش با آهنگ متصلشده',
    noLinkedTrack: 'آهنگ قابل پخش متصل نشده است',
  },
  en: {
    intro: 'Only episodes with a real attached track can be played.',
    unfollowed: 'Subscription removed.',
    followed: 'Podcast followed.',
    unplayable: 'This episode has no playable track.',
    confirmedSpeed: 'Confirmed speed:',
    episodeUnit: 'episodes',
    showing: 'currently shown',
    episodes: 'Episodes',
    episodesOf: (title: string) => `Episodes of ${title}`,
    noEpisodes: 'No episodes found.',
    noDate: 'No date',
    linkedTrack: 'Play the attached track',
    noLinkedTrack: 'No playable track is attached',
  },
} as const;

export default function PodcastsPage() {
  const { playTrack, setRate } = usePlayer();
  const { locale, t: tr, num, date } = useLocale();
  const s = text[locale];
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
    setMsg(wasSubscribed ? s.unfollowed : s.followed);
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
      setMsg(res.error ?? s.unplayable);
      return;
    }
    setEcho(res.data.playbackRate);
    playTrack(res.data.track);
  };

  return (
    <main id="main" style={wrap}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        <LocaleToggle />
      </div>
      <h1 style={{ fontSize: 26, margin: '18px 0 6px' }}>{tr('navPodcasts')}</h1>
      <p style={{ ...muted, margin: '0 0 16px' }}>{s.intro}</p>

      <div style={speedBar} role="group" aria-label={tr('speed')}>
        <span style={{ ...muted, fontSize: 13 }}>{tr('speed')}:</span>
        {SPEEDS.map((rate) => (
          <button
            key={rate}
            type="button"
            onClick={() => setSpeed(rate)}
            aria-pressed={speed === rate}
            style={{ ...speedBtn, ...(speed === rate ? speedBtnOn : null) }}
            data-jm-action="podcast-speed"
          >
            {num(rate)}×
          </button>
        ))}
        {echo !== null && <span style={{ ...muted, fontSize: 12 }}>{s.confirmedSpeed} {num(echo)}×</span>}
      </div>

      {msg && <p style={note} role="status">{msg}</p>}
      {!token && <p style={{ ...muted, fontSize: 13 }}>{tr('followNeedsLogin')}</p>}
      {loading && <p style={muted}>{tr('loading')}</p>}
      {!loading && shows.length === 0 && <p style={muted}>{tr('noResults')}</p>}

      <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 24px', display: 'grid', gap: 10 }}>
        {shows.map((show) => {
          const isSubscribed = subscribed.has(show.id);
          return (
            <li key={show.id} style={card}>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={show.coverUrl ?? '/icon.svg'} alt="" width={56} height={56} style={cover} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{show.title}</div>
                  {show.description && <div style={{ ...muted, fontSize: 13, marginTop: 2 }}>{show.description}</div>}
                  <div style={{ ...muted, fontSize: 12, marginTop: 4 }}>
                    {num(show.episodeCount)} {s.episodeUnit} · {show.source}
                    {selected?.id === show.id ? ` · ${s.showing}` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <button type="button" onClick={() => void loadEpisodes(show)} style={ghostBtn}>{s.episodes}</button>
                  <Link href={`/podcasts/offline?id=${encodeURIComponent(show.id)}`} style={ghostBtn}>{tr('offlineAction')}</Link>
                  <button
                    type="button"
                    onClick={() => void toggleSubscribe(show)}
                    disabled={busy === show.id}
                    aria-pressed={isSubscribed}
                    style={{ ...ghostBtn, color: isSubscribed ? 'var(--accent)' : 'var(--fg)' }}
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
        <section aria-label={s.episodesOf(selected.title)}>
          <h2 style={{ fontSize: 18, margin: '0 0 10px' }}>{s.episodesOf(selected.title)}</h2>
          {episodes.length === 0 && <p style={muted}>{s.noEpisodes}</p>}
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
            {episodes.map((episode) => (
              <li key={episode.id} style={{ ...card, display: 'flex', gap: 12, alignItems: 'center' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{episode.title}</div>
                  {episode.description && <div style={{ ...muted, fontSize: 13, marginTop: 2 }}>{episode.description}</div>}
                  <div style={{ ...muted, fontSize: 12, marginTop: 4 }}>
                    {episode.publishedAt ? date(episode.publishedAt) : s.noDate}
                    {episode.duration ? ` · ${tr('minutesShort', { n: num(Math.round(episode.duration / 60)) })}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void play(episode)}
                  disabled={!episode.trackId || busy === episode.id}
                  title={episode.trackId ? s.linkedTrack : s.noLinkedTrack}
                  style={playBtn}
                  data-jm-action="podcast-play"
                >
                  {busy === episode.id ? '…' : tr('play')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

const wrap: CSSProperties = { maxWidth: 860, marginInline: 'auto', padding: '36px 20px 140px' };
const card: CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px' };
const cover: CSSProperties = { borderRadius: 8, objectFit: 'cover', flexShrink: 0 };
const muted: CSSProperties = { color: 'var(--muted)' };
const note: CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', fontSize: 13, margin: '0 0 14px' };
const speedBar: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 18 };
const speedBtn: CSSProperties = { background: 'transparent', border: '1px solid var(--border)', borderRadius: 999, color: 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, padding: '5px 12px' };
const speedBtnOn: CSSProperties = { background: 'var(--accent)', color: '#fff', borderColor: 'var(--accent)' };
const ghostBtn: CSSProperties = { background: 'transparent', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, padding: '6px 10px' };
const playBtn: CSSProperties = { background: 'var(--accent)', border: 'none', borderRadius: 8, color: '#fff', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, padding: '8px 18px' };
