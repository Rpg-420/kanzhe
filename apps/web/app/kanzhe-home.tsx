'use client';

/**
 * Kanzhe Pro home. Same structure and classes as ui-concepts-v4/kanzhe-pro.html
 * (greeting, live strip, quick picks, hero spotlight, mood mixer, mix grid,
 * weekly chart, rails, live radio, artists) but every row comes from the live
 * API. Sections with no honest data source are omitted rather than mocked.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { formatJalali } from '@kanzhe/core';
import { api } from './api';
import { openAuthModal, storageGet } from './storage';
import { usePlayer, toPlayerTrack, type PlayerTrack } from './player';
import { offlineQueue, reconcileAudio, savedAudio, type SavedAudio } from './offline-audio';
import { useLiveRadio } from './components/use-live-radio';
import { Cover } from './components/kanzhe-cover';
import { GenreTiles } from './components/GenreTiles';
import { faDigits, fmtTime, durFa, showToast, totalMinutes } from './components/kanzhe-ui';

interface ApiTrack {
  id: string;
  title: string;
  artistName?: string;
  artistId?: string;
  coverUrl?: string | null;
  duration?: number;
  streamUrl?: string;
  albumTitle?: string | null;
  qualityBitrate?: number;
  genre?: string | null;
}

interface DiscoverPlaylist {
  id: string;
  title: string;
  description?: string | null;
  coverUrl?: string | null;
  autoKind?: string | null;
  _count?: { items?: number };
  trackCount?: number;
  items?: Array<{ track?: ApiTrack | null }>;
}

interface ApiArtist {
  id: string;
  name: string;
  slug: string;
  avatarUrl?: string | null;
  _count?: { tracks?: number; follows?: number };
}

const MOODS = ['آرام', 'پیاده‌روی', 'شبانه', 'جاده'];
const ACTS = ['تنها', 'در راه', 'در خانه', 'کار'];
const SUGGESTIONS = ['محسن چاوشی', 'سیروان خسروی', 'علیرضا قربانی', 'شادمهر', 'آهنگ قدیمی'];

function uniqTracks(...lists: ApiTrack[][]): ApiTrack[] {
  const seen = new Set<string>();
  const out: ApiTrack[] = [];
  for (const list of lists) {
    for (const t of list) {
      if (!t || !t.id || seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t);
    }
  }
  return out;
}

const playable = (t: ApiTrack): PlayerTrack => toPlayerTrack(t);

function greetingForHour(hour: number): string {
  if (hour >= 5 && hour < 12) return 'صبح بخیر';
  if (hour >= 12 && hour < 17) return 'وقت بخیر';
  if (hour >= 17 && hour < 20) return 'عصر بخیر';
  return 'شب بخیر';
}

function PlayGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7 4v16l13-8z" />
    </svg>
  );
}
function PauseGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" />
    </svg>
  );
}
function HeartGlyph({ filled, size = 18 }: { filled: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.85" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20.5C6.8 16.9 3.5 13.5 3.5 9.6 3.5 6.8 5.6 4.8 8.1 4.8c1.6 0 3.1.8 3.9 2.1.8-1.3 2.3-2.1 3.9-2.1 2.5 0 4.6 2 4.6 4.8 0 3.9-3.3 7.3-8.5 10.9Z" />
    </svg>
  );
}
function EqBars() {
  return (
    <span className="eq" aria-hidden="true"><i /><i /><i /></span>
  );
}

export default function KanzheHome() {
  const player = usePlayer();
  const { current, state } = player;
  const playing = state.playing;

  const [loading, setLoading] = useState(true);
  const [featured, setFeatured] = useState<ApiTrack[]>([]);
  const [weekly, setWeekly] = useState<ApiTrack[]>([]);
  const [dailyMix, setDailyMix] = useState<ApiTrack[]>([]);
  const [recent, setRecent] = useState<ApiTrack[]>([]);
  const [playlists, setPlaylists] = useState<DiscoverPlaylist[]>([]);
  const [topGenres, setTopGenres] = useState<Array<{ genre: string; count: number }>>([]);
  const [artists, setArtists] = useState<ApiArtist[]>([]);
  const [meName, setMeName] = useState('');
  const [likedIds, setLikedIds] = useState<Set<string>>(new Set());
  /** Tracks pinned on this device (`jm_pins`), shown as a shelf so saved audio stays reachable offline. */
  const [offlinePins, setOfflinePins] = useState<SavedAudio[]>([]);
  const [homeReload, setHomeReload] = useState(0);

  const [filter, setFilter] = useState<'all' | 'music' | 'radio' | 'playlist'>('all');
  const [mood, setMood] = useState(0);
  const [act, setAct] = useState(0);
  const [todayLabel, setTodayLabel] = useState('');
  const [greeting, setGreeting] = useState('درود');

  const [query, setQuery] = useState('');
  const [searchTracks, setSearchTracks] = useState<ApiTrack[]>([]);
  const [searchArtists, setSearchArtists] = useState<ApiArtist[]>([]);
  const [searching, setSearching] = useState(false);
  const searchDebounce = useRef<number | null>(null);

  // Live stations come from the shared radio hook: it keeps the light list
  // fresh and can start or pause a station straight from the strip / tiles.
  const radio = useLiveRadio();
  const stations = radio.stations;

  // ── home data ────────────────────────────────────────────────────────────
  useEffect(() => {
    setTodayLabel(formatJalali(new Date(), { weekday: true }));
    setGreeting(greetingForHour(new Date().getHours()));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const safe = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
    const load = async () => {
      // The genre shelf is secondary: it starts in parallel but never holds up
      // the first usable paint (the endpoint runs several catalogue aggregates).
      void safe(api.get<{ topGenres?: Array<{ genre: string; count: number }> }>('/discover/home')).then((genresRes) => {
        if (cancelled) return;
        if (genresRes?.ok) setTopGenres(genresRes.data?.topGenres ?? []);
      });
      // Reveal the shell as soon as the first shelf lands; the other shelves fill
      // in as they arrive instead of holding the whole page on the slowest call.
      const settle = () => { if (!cancelled) setLoading(false); };
      await Promise.all([
        safe(api.get<{ weeklyTop?: ApiTrack[]; dailyMix?: ApiTrack[]; featured?: ApiTrack[] }>('/rails'))
          .then((railsRes) => {
            if (cancelled || !railsRes?.ok || !railsRes.data) return;
            setWeekly(railsRes.data.weeklyTop ?? []);
            setDailyMix(railsRes.data.dailyMix ?? []);
            setFeatured(railsRes.data.featured ?? []);
          })
          .finally(settle),
        safe(api.get<{ tracks?: ApiTrack[] }>('/tracks?limit=18'))
          .then((tracksRes) => {
            if (cancelled) return;
            setRecent(tracksRes?.ok ? (tracksRes.data?.tracks ?? []) : []);
          })
          .finally(settle),
        safe(api.get<{ playlists?: DiscoverPlaylist[] }>('/playlists/discover'))
          .then((plRes) => {
            if (cancelled) return;
            setPlaylists(plRes?.ok ? (plRes.data?.playlists ?? []) : []);
          })
          .finally(settle),
      ]);
      if (cancelled) return;
      // The first usable screen must not wait on the popular-artists sort: it can
      // take several seconds on the live catalogue, so it fills the shelf after.
      const artistsRes = await safe(api.get<{ artists?: ApiArtist[] }>('/artists?sort=popular&limit=12'));
      if (cancelled) return;
      if (artistsRes?.ok) setArtists(artistsRes.data?.artists ?? []);
    };
    void load();
    return () => { cancelled = true; };
  }, [homeReload]);

  // On-device pins. The shelf is rendered whenever `jm_pins` has rows (not only
  // when a fetch failed: a service-worker cache hit still succeeds offline), so
  // a cold offline start always reaches the cached audio.
  useEffect(() => {
    const readPins = () => setOfflinePins(savedAudio());
    const onOnline = () => setHomeReload((n) => n + 1);
    readPins();
    void reconcileAudio().catch(() => {});
    window.addEventListener('jm-pins-changed', readPins);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('jm-pins-changed', readPins);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  // ── account + likes ──────────────────────────────────────────────────────
  const loadLikes = useCallback(() => {
    const token = storageGet('jm_token');
    if (!token) {
      setLikedIds(new Set());
      return;
    }
    const pid = storageGet('jm_profile');
    const path = pid ? `/profiles/${pid}/likes` : '/likes';
    void api.get<{ tracks?: Array<{ id: string }> }>(path).then((res) => {
      setLikedIds(new Set(res.ok ? (res.data?.tracks ?? []).map((t) => t.id) : []));
    });
  }, []);

  const loadAccount = useCallback(() => {
    const token = storageGet('jm_token');
    if (!token) {
      setMeName('');
      setLikedIds(new Set());
      return;
    }
    void api.get<{ user?: { displayName?: string } }>('/auth/me').then((res) => {
      setMeName(res.ok && res.data?.user?.displayName ? res.data.user.displayName : '');
    });
    loadLikes();
  }, [loadLikes]);

  useEffect(() => {
    loadAccount();
    const onAuth = () => loadAccount();
    const onLikes = () => loadLikes();
    window.addEventListener('jm-auth-changed', onAuth);
    window.addEventListener('jm-likes-changed', onLikes);
    return () => {
      window.removeEventListener('jm-auth-changed', onAuth);
      window.removeEventListener('jm-likes-changed', onLikes);
    };
  }, [loadAccount, loadLikes]);

  // ── search (from ?q= and the shell's jm-search event) ────────────────────
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('q');
      if (q) setQuery(q);
    } catch { /* ignore */ }
    const onSearch = (ev: Event) => {
      const detail = (ev as CustomEvent<string>).detail;
      setQuery(typeof detail === 'string' ? detail : '');
    };
    window.addEventListener('jm-search', onSearch);
    return () => window.removeEventListener('jm-search', onSearch);
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (searchDebounce.current) window.clearTimeout(searchDebounce.current);
    if (!q) {
      setSearchTracks([]);
      setSearchArtists([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    let cancelled = false;
    searchDebounce.current = window.setTimeout(() => {
      // Tracks drive the visible results; the artist lookup can be slow on the
      // live catalogue so it renders in its own group once it lands.
      void api
        .get<{ tracks?: ApiTrack[] }>(`/tracks?q=${encodeURIComponent(q)}&limit=40`)
        .catch(() => null)
        .then((tracksRes) => {
          if (cancelled) return;
          setSearchTracks(tracksRes?.ok ? (tracksRes.data?.tracks ?? []) : []);
          setSearching(false);
        });
      void api
        .get<{ artists?: ApiArtist[] }>(`/artists?q=${encodeURIComponent(q)}&limit=8&sort=popular`)
        .catch(() => null)
        .then((artistsRes) => {
          if (cancelled) return;
          setSearchArtists(artistsRes?.ok ? (artistsRes.data?.artists ?? []) : []);
        });
    }, 240);
    return () => {
      cancelled = true;
      if (searchDebounce.current) window.clearTimeout(searchDebounce.current);
    };
  }, [query]);

  const applyQuickSearch = (value: string) => {
    setFilter('all');
    setQuery(value);
    try {
      const url = `/?q=${encodeURIComponent(value)}`;
      window.history.replaceState({}, '', url);
    } catch { /* ignore */ }
  };

  // ── play helpers ─────────────────────────────────────────────────────────
  const playTrack = useCallback((track: ApiTrack, list?: ApiTrack[]) => {
    if (current?.id === track.id) {
      player.toggle();
      return;
    }
    if (list && list.length > 0) {
      const idx = Math.max(0, list.findIndex((t) => t.id === track.id));
      player.playQueue(list.map(playable), idx);
    } else {
      player.playTrack(playable(track));
    }
  }, [current?.id, player]);

  const toggleLike = useCallback(async (trackId: string) => {
    if (!storageGet('jm_token')) {
      openAuthModal();
      return;
    }
    const was = likedIds.has(trackId);
    setLikedIds((prev) => {
      const next = new Set(prev);
      if (was) next.delete(trackId); else next.add(trackId);
      return next;
    });
    const pid = storageGet('jm_profile');
    const res = pid
      ? was
        ? await api.del(`/profiles/${pid}/likes/${trackId}`)
        : await api.put(`/profiles/${pid}/likes/${trackId}`)
      : was
        ? await api.del(`/tracks/${trackId}/like`)
        : await api.post(`/tracks/${trackId}/like`);
    if (!res.ok) {
      setLikedIds((prev) => {
        const next = new Set(prev);
        if (was) next.add(trackId); else next.delete(trackId);
        return next;
      });
      showToast(res.error || 'ثبت پسندیده انجام نشد');
      return;
    }
    window.dispatchEvent(new Event('jm-likes-changed'));
    showToast(was ? 'از آهنگ‌های پسندیده حذف شد' : 'به آهنگ‌های پسندیده اضافه شد');
  }, [likedIds]);

  // ── derived lists ────────────────────────────────────────────────────────
  const quickList = useMemo(
    () => uniqTracks(featured, dailyMix, recent).slice(0, 6),
    [featured, dailyMix, recent],
  );
  const pool = useMemo(
    () => uniqTracks(featured, weekly, dailyMix, recent),
    [featured, weekly, dailyMix, recent],
  );
  const mixerIdx = pool.length > 0 ? (mood * 2 + act * 3 + 1) % pool.length : -1;
  const mixerTrack = mixerIdx >= 0 ? pool[mixerIdx] : null;
  const mixerSample = useMemo(() => pool.slice(0, Math.min(6, pool.length)), [pool]);

  const heroFallback = featured[0] ?? weekly[0] ?? recent[0] ?? null;
  const heroId = current?.id ?? heroFallback?.id ?? null;
  const heroApi = heroFallback && heroFallback.id === heroId
    ? heroFallback
    : (heroFallback && current?.id === heroFallback.id ? heroFallback : null);
  const hero = current ?? (heroFallback
    ? {
        id: heroFallback.id,
        title: heroFallback.title,
        artistName: heroFallback.artistName ?? '',
        coverUrl: heroFallback.coverUrl,
        albumTitle: heroFallback.albumTitle ?? '',
        duration: heroFallback.duration ?? 0,
      }
    : null);
  const heroPlaying = !!hero && current?.id === hero.id && playing;

  const mixList = useMemo(() => playlists.slice(0, 8), [playlists]);
  const chartList = useMemo(() => weekly.slice(0, 10), [weekly]);
  const railList = useMemo(() => recent.slice(0, 18), [recent]);

  const heroPlay = () => {
    if (!hero) return;
    if (current?.id === hero.id) {
      player.toggle();
      return;
    }
    if (heroApi) {
      const list = featured.length > 0 ? featured : recent;
      const idx = Math.max(0, list.findIndex((t) => t.id === heroApi.id));
      player.playQueue(list.map(playable), idx);
    }
  };

  const q = query.trim();
  const totalSearch = searchTracks.length + searchArtists.length;

  if (loading) {
    return (
      <div aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div className="kz-skel" style={{ width: 240, height: 30 }} />
          <div className="kz-skel" style={{ width: 200, height: 38, borderRadius: 999 }} />
        </div>
        <div className="kz-skel" style={{ height: 38 }} />
        <div className="quick-grid">
          {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="kz-skel" style={{ height: 58 }} />)}
        </div>
        <div className="kz-skel" style={{ height: 236 }} />
        <div style={{ display: 'flex', gap: 12 }}>
          {[0, 1, 2, 3].map((i) => <div key={i} className="kz-skel" style={{ width: 176, height: 210, flex: 'none' }} />)}
        </div>
        <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>در حال بارگذاری</span>
      </div>
    );
  }

  // ── search results view ──────────────────────────────────────────────────
  if (q) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="greet-row rise" style={{ ['--i' as string]: 0 }}>
          <h1>نتایج جست‌وجو «{q}»</h1>
          <span style={{ fontSize: 12, color: 'var(--muted)' }} className="tnum">
            {searching ? 'در حال جست‌وجو…' : `${faDigits(totalSearch)} نتیجه`}
          </span>
        </div>

        <div className="search-suggest rise" style={{ ['--i' as string]: 1 }}>
          <span>جست‌وجوهای پیشنهادی:</span>
          <div className="search-chips">
            {SUGGESTIONS.map((s) => (
              <button key={s} type="button" className="search-chip" onClick={() => applyQuickSearch(s)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                  <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
                </svg>
                {s}
              </button>
            ))}
          </div>
        </div>

        {!searching && totalSearch === 0 && (
          <div className="empty-state rise" style={{ ['--i' as string]: 2 }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5M8.5 11h5" />
            </svg>
            <b>نتیجه‌ای برای «{q}» پیدا نشد.</b>
            <span>املای عبارت را بررسی کن یا یکی از پیشنهادهای بالا را امتحان کن.</span>
          </div>
        )}

        {searchArtists.length > 0 && (
          <section className="rise" style={{ ['--i' as string]: 2 }}>
            <div className="search-group-head">هنرمندان</div>
            <div className="rail">
              {searchArtists.map((a) => (
                <Link key={a.id} href={`/artist/${encodeURIComponent(a.slug || a.id)}`} className="acard">
                  <span className="acard-pic"><Cover src={a.avatarUrl} alt="" seed={a.name} /></span>
                  <b dir="auto">{a.name}</b>
                  <small className="tnum">{faDigits(a._count?.tracks ?? 0)} آهنگ</small>
                </Link>
              ))}
            </div>
          </section>
        )}

        {searchTracks.length > 0 && (
          <section className="rise" style={{ ['--i' as string]: 3 }}>
            <div className="search-group-head">آهنگ‌ها</div>
            <div className="track-table">
              <div className="trow-head">
                <span style={{ textAlign: 'center' }}>#</span>
                <span>آهنگ</span>
                <span>آلبوم</span>
                <span style={{ textAlign: 'end' }}>مدت</span>
                <span />
              </div>
              {searchTracks.map((t, idx) => {
                const isCurrent = current?.id === t.id;
                const liked = likedIds.has(t.id);
                return (
                  <div key={t.id} className={`trow${isCurrent ? ' playing' : ''}`} role="row">
                    <button
                      type="button"
                      className="trow-idx tnum"
                      onClick={() => playTrack(t, searchTracks)}
                      aria-label={`پخش ${t.title}`}
                    >
                      {isCurrent && playing ? <EqBars /> : faDigits(idx + 1)}
                    </button>
                    <button type="button" className="trow-main" onClick={() => playTrack(t, searchTracks)}>
                      <span className="trow-art"><Cover src={t.coverUrl} alt="" seed={t.title} /></span>
                      <span className="trow-title">
                        <b dir="auto">{t.title}</b>
                        <small dir="auto">{t.artistName}</small>
                      </span>
                    </button>
                    <span className="trow-album" dir="auto">{t.albumTitle || ''}</span>
                    <span className="trow-dur tnum">{fmtTime(t.duration ?? 0)}</span>
                    <button
                      type="button"
                      className={`trow-like${liked ? ' liked' : ''}`}
                      onClick={() => void toggleLike(t.id)}
                      aria-label={liked ? 'حذف از پسندیده‌ها' : 'پسندیدن'}
                      aria-pressed={liked}
                    >
                      <HeartGlyph filled={liked} />
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {(searchTracks.length > 0 || searchArtists.length > 0) && (
          <div className="rise" style={{ ['--i' as string]: 4, display: 'flex', justifyContent: 'flex-end' }}>
            <Link href={`/archive?search=${encodeURIComponent(q)}`} className="see-all">
              {searchTracks.length >= 40 ? 'نمایش همهٔ نتیجه‌ها در آرشیو' : 'جست‌وجو در آرشیو'}
            </Link>
          </div>
        )}
      </div>
    );
  }

  // ── home view ────────────────────────────────────────────────────────────
  const showMusic = filter === 'all' || filter === 'music';
  const showRadio = filter === 'all' || filter === 'radio';
  const showPlaylists = filter === 'all' || filter === 'playlist';
  const liveStations = stations.filter((s) => s.currentTrack);
  const offlineTracks = offlineQueue(offlinePins);
  const showOfflineLibrary = offlineTracks.length > 0;
  const offlinePreview = offlineTracks.slice(0, 8);
  const playOffline = (track: PlayerTrack) => {
    if (current?.id === track.id) {
      player.toggle();
      return;
    }
    const idx = Math.max(0, offlineTracks.findIndex((t) => t.id === track.id));
    player.playQueue(offlineTracks, idx);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Greeting + filters */}
      <div className="greet-row rise" style={{ ['--i' as string]: 0 }}>
        <div>
          <h1>{greeting}، {meName || 'شنونده تازه'}</h1>
          <div className="greet-meta" style={{ marginTop: 6 }}>
            <span className="greet-date">{todayLabel}</span>
          </div>
        </div>
        <div className="chips" role="tablist" aria-label="فیلتر محتوای خانه">
          {([
            ['all', 'همه'],
            ['music', 'موسیقی'],
            ['playlist', 'پلی‌لیست'],
            ['radio', 'رادیو'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              className={`chip${filter === key ? ' active' : ''}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Offline library: saved on this device, reachable without the network */}
      {showOfflineLibrary && (
        <section className="rise" style={{ ['--i' as string]: 1 }} aria-label="ذخیره‌شده‌های آفلاین">
          <div className="section-head">
            <h2>
              آفلاین روی این دستگاه
              <span className="sub tnum">{faDigits(offlineTracks.length)} آهنگ</span>
            </h2>
            <Link href="/profile#jm-lib-pins" className="see-all">مدیریت دانلودها</Link>
          </div>
          <div className="track-table">
            <div className="trow-head">
              <span style={{ textAlign: 'center' }}>#</span>
              <span>آهنگ</span>
              <span>آلبوم</span>
              <span style={{ textAlign: 'end' }}>مدت</span>
              <span />
            </div>
            {offlinePreview.map((t, idx) => {
              const isCurrent = current?.id === t.id;
              return (
                <div key={t.id} className={`trow${isCurrent ? ' playing' : ''}`} role="row">
                  <button
                    type="button"
                    className="trow-idx tnum"
                    onClick={() => playOffline(t)}
                    aria-label={`پخش ${t.title}`}
                  >
                    {isCurrent && playing ? <EqBars /> : faDigits(idx + 1)}
                  </button>
                  <button type="button" className="trow-main" onClick={() => playOffline(t)}>
                    <span className="trow-art"><Cover src={t.coverUrl} alt="" seed={t.title} /></span>
                    <span className="trow-title">
                      <b dir="auto">{t.title}</b>
                      <small dir="auto">{t.artistName}</small>
                    </span>
                  </button>
                  <span className="trow-album" dir="auto">{t.albumTitle || ''}</span>
                  <span className="trow-dur tnum">{fmtTime(t.duration ?? 0)}</span>
                  <span />
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Live strip */}
      {liveStations.length > 0 && (filter === 'all' || filter === 'radio') && (
        <div className="live-strip rise" style={{ ['--i' as string]: 0 }} aria-label="در حال پخش رادیوهای زنده">
          <span className="live-strip-label"><i /> زنده روی آنتن</span>
          <div className="live-strip-body">
            {liveStations.map((s) => {
              const playing = radio.isStationPlaying(s.slug);
              const tuned = radio.isStationTuned(s.slug);
              const busy = radio.busySlug === s.slug;
              return (
                <button
                  key={s.slug}
                  type="button"
                  className={`live-strip-item${tuned ? ' is-active' : ''}`}
                  title={playing ? `توقف پخش ${s.nameFa}` : `پخش زندهٔ ${s.nameFa}`}
                  aria-label={playing ? `توقف پخش ${s.nameFa}` : `پخش زندهٔ ${s.nameFa}`}
                  aria-pressed={playing}
                  disabled={busy}
                  onClick={() => void radio.toggleStation(s.slug)}
                >
                  <b dir="auto">{s.nameFa}</b>
                  <span dir="auto">«<bdi>{s.currentTrack?.title}</bdi>» از <bdi>{s.currentTrack?.artistName}</bdi></span>
                  {busy ? <span className="kr-busy" aria-hidden="true" /> : playing ? <EqBars /> : null}
                </button>
              );
            })}
          </div>
          <Link href="/radio" className="live-strip-more">همه ایستگاه‌ها</Link>
        </div>
      )}

      {/* Quick picks */}
      {showMusic && quickList.length > 0 && (
        <section className="quick-grid rise" style={{ ['--i' as string]: 1 }} aria-label="دسترسی سریع">
          {quickList.map((t) => {
            const active = current?.id === t.id;
            return (
              <button
                key={t.id}
                type="button"
                className={`quick-card${active ? ' active' : ''}`}
                onClick={() => playTrack(t, quickList)}
              >
                <span className="quick-art"><Cover src={t.coverUrl} alt="" seed={t.title} /></span>
                <span className="quick-meta">
                  <b dir="auto">{t.title}</b>
                  <span dir="auto">{t.artistName}</span>
                </span>
                <span className="quick-play" aria-hidden="true">
                  {active && playing ? <PauseGlyph /> : <PlayGlyph />}
                </span>
              </button>
            );
          })}
        </section>
      )}

      {/* Hero spotlight */}
      {showMusic && hero && (
        <section className="hero rise" style={{ ['--i' as string]: 2 }} aria-label="پیشنهاد ویژه">
          <div className="hero-media">
            <div className="vinyl" aria-hidden="true" />
            <div className="hero-cover"><Cover src={hero.coverUrl} alt="" seed={hero.title} /></div>
          </div>
          <div className="hero-body">
            <span className="hero-kicker">{current?.id === hero.id ? 'در حال پخش' : 'پیشنهاد ویژه کانژه'}</span>
            <h2 dir="auto">{hero.title}</h2>
            <p className="hero-meta" dir="auto">
              «<bdi>{hero.title}</bdi>» از <bdi>{hero.artistName || 'هنرمند کانژه'}</bdi>{hero.albumTitle ? <> از آلبوم «<bdi>{hero.albumTitle}</bdi>»</> : ''}
            </p>
            <div className="hero-actions">
              <button type="button" className="btn-primary" onClick={heroPlay}>
                {heroPlaying ? <PauseGlyph /> : <PlayGlyph />}
                {heroPlaying ? 'توقف' : 'پخش'}
              </button>
              <button
                type="button"
                className={`btn-ghost${likedIds.has(hero.id) ? ' liked' : ''}`}
                onClick={() => void toggleLike(hero.id)}
              >
                <HeartGlyph filled={likedIds.has(hero.id)} />
                {likedIds.has(hero.id) ? 'پسندیده شد' : 'پسندیدن'}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Mood mixer */}
      {showMusic && mixerTrack && (
        <section className="mood-mixer rise" style={{ ['--i' as string]: 2 }} aria-label="حال‌وهوای امروز">
          <div className="mm-head">
            <div className="mm-title-row">
              <h3>
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                  <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
                  <circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" />
                </svg>
                حال‌وهوای امروز
              </h3>
              <small>حال و فعالیتت را انتخاب کن</small>
            </div>
            <div className="mm-group">
              <span className="mm-label">دنبال چه حالی هستی</span>
              <div className="mm-chips">
                {MOODS.map((m, i) => (
                  <button
                    key={m}
                    type="button"
                    className={`mm-chip${mood === i ? ' active' : ''}`}
                    onClick={() => setMood(i)}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div className="mm-group">
              <span className="mm-label">فعالیت</span>
              <div className="mm-chips">
                {ACTS.map((a, i) => (
                  <button
                    key={a}
                    type="button"
                    className={`mm-chip${act === i ? ' active' : ''}`}
                    onClick={() => setAct(i)}
                  >
                    {a}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="mm-result">
            <div className="mm-result-art"><Cover src={mixerTrack.coverUrl} alt="" seed={mixerTrack.title} /></div>
            <div className="mm-result-body">
              <b>پیشنهاد «{MOODS[mood]}» برای «{ACTS[act]}»</b>
              <small dir="auto">از «<bdi>{mixerTrack.title}</bdi>» از <bdi>{mixerTrack.artistName}</bdi> الهام بگیر</small>
              <div className="mm-tags">
                <span className="mm-tag">{faDigits(mixerSample.length)} آهنگ</span>
                <span className="mm-tag">{durFa(totalMinutes(mixerSample))}</span>
              </div>
              <button type="button" className="mm-play" onClick={() => playTrack(mixerTrack, pool)}>
                {current?.id === mixerTrack.id && playing ? <PauseGlyph /> : <PlayGlyph />}
                {current?.id === mixerTrack.id && playing ? 'توقف پخش' : 'شروع پخش'}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Genre shelf: real catalogue counts from /discover/home */}
      {showMusic && topGenres.length > 0 && (
        <section className="rise" style={{ ['--i' as string]: 3 }} aria-label="مرور بر اساس سبک">
          <div className="section-head">
            <div><h2>مرور بر اساس سبک <span className="sub">از هر حال‌وهوا یک گوشه</span></h2></div>
            <Link href="/archive" className="see-all">همه‌ی سبک‌ها</Link>
          </div>
          <GenreTiles
            items={topGenres.map((g) => ({ name: g.genre, count: g.count }))}
            hrefFor={(name) => `/archive?genre=${encodeURIComponent(name)}`}
            ariaLabel="مرور بر اساس سبک"
            max={10}
          />
        </section>
      )}

      {/* Mix grid: discover playlists */}
      {showPlaylists && mixList.length > 0 && (
        <section className="rise" style={{ ['--i' as string]: 4 }}>
          <div className="section-head">
            <div><h2>گلچین‌های کشف‌شده <span className="sub">پلی‌لیست‌های کانژه</span></h2></div>
            <Link href="/profile" className="see-all">کتابخانه من</Link>
          </div>
          <div className="mix-grid">
            {mixList.map((p) => {
              const count = p._count?.items ?? p.trackCount ?? p.items?.length ?? 0;
              const badge = p.autoKind ? 'پلی‌لیست هوشمند' : 'پلی‌لیست';
              return (
                <Link key={p.id} href={`/playlist/${encodeURIComponent(p.id)}`} className="mix-card">
                  <div className="mix-cover-wrap">
                    <div className="mix-cover" style={{ display: 'block' }}>
                      <Cover src={p.coverUrl} alt="" seed={p.title} />
                    </div>
                    <span className="mix-badge">{badge}</span>
                    <span className="mix-play" aria-hidden="true"><PlayGlyph size={18} /></span>
                  </div>
                  <b dir="auto">{p.title}</b>
                  <small dir="auto">{p.description ? p.description : `${faDigits(count)} آهنگ`}</small>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* Weekly chart */}
      {showMusic && chartList.length > 0 && (
        <section className="rise" style={{ ['--i' as string]: 5 }}>
          <div className="section-head">
            <div><h2>پرشنیده‌های هفته <span className="sub">بر اساس پخش واقعی</span></h2></div>
          </div>
          <div className="chart">
            {chartList.map((t, i) => {
              const on = current?.id === t.id;
              return (
                <button key={t.id} type="button" className={`chart-row${on ? ' playing' : ''}`} onClick={() => playTrack(t, chartList)}>
                  <span className="chart-rank tnum">{faDigits(i + 1)}</span>
                  <span className="chart-art">
                    <Cover src={t.coverUrl} alt="" seed={t.title} />
                    <span className="chart-play" aria-hidden="true">
                      {on && playing ? <PauseGlyph /> : <PlayGlyph />}
                    </span>
                  </span>
                  <span className="chart-title">
                    <b dir="auto">{t.title}</b>
                    <small dir="auto">{t.artistName}</small>
                  </span>
                  <span className="chart-album" dir="auto">{t.albumTitle || ''}</span>
                  <span className="chart-trend" aria-hidden="true" />
                  <span className="trow-like" aria-hidden="true">{on && playing ? <EqBars /> : null}</span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Daily mix rail */}
      {showMusic && dailyMix.length > 0 && (
        <section className="rise" style={{ ['--i' as string]: 6 }}>
          <div className="section-head">
            <div><h2>منتخب روز تو <span className="sub">بر اساس شنیدن‌های اخیرت</span></h2></div>
            <Link href="/profile" className="see-all">کتابخانه من</Link>
          </div>
          <div className="rail">
            {dailyMix.slice(0, 12).map((t) => {
              const on = current?.id === t.id;
              return (
                <div key={t.id} className={`mcard${on ? ' playing' : ''}`} role="group" aria-label={t.title}>
                  <div className="mcard-art">
                    <Cover src={t.coverUrl} alt="" seed={t.title} />
                    <button
                      type="button"
                      className="mcard-play"
                      onClick={() => playTrack(t, dailyMix)}
                      aria-label={`پخش ${t.title}`}
                    >
                      {on && playing ? <PauseGlyph /> : <PlayGlyph />}
                    </button>
                  </div>
                  <b dir="auto">{t.title}</b>
                  <small className="tnum" dir="auto">{t.artistName} · {fmtTime(t.duration ?? 0)}</small>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Fresh rail */}
      {showMusic && railList.length > 0 && (
        <section className="rise" style={{ ['--i' as string]: 7 }}>
          <div className="section-head">
            <div><h2>تازه‌ها در کانژه <span className="sub">تازه‌ترین ترک‌های کاتالوگ</span></h2></div>
            <Link href="/profile" className="see-all">کتابخانه من</Link>
          </div>
          <div className="rail">
            {railList.map((t) => {
              const on = current?.id === t.id;
              return (
                <div key={t.id} className={`mcard${on ? ' playing' : ''}`} role="group" aria-label={t.title}>
                  <div className="mcard-art">
                    <Cover src={t.coverUrl} alt="" seed={t.title} />
                    <button
                      type="button"
                      className="mcard-play"
                      onClick={() => playTrack(t, railList)}
                      aria-label={`پخش ${t.title}`}
                    >
                      {on && playing ? <PauseGlyph /> : <PlayGlyph />}
                    </button>
                  </div>
                  <b dir="auto">{t.title}</b>
                  <small className="tnum" dir="auto">{t.artistName} · {fmtTime(t.duration ?? 0)}</small>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Live radio */}
      {showRadio && stations.length > 0 && (
        <section className="rise" style={{ ['--i' as string]: 8 }}>
          <div className="section-head">
            <div><h2>ایستگاه‌های زنده</h2></div>
            <Link href="/radio" className="see-all">همه ایستگاه‌ها</Link>
          </div>
          <div className="radio-grid">
            {stations.map((s) => {
              const playing = radio.isStationPlaying(s.slug);
              const tuned = radio.isStationTuned(s.slug);
              const busy = radio.busySlug === s.slug;
              return (
                <button
                  key={s.slug}
                  type="button"
                  className={`radio-tile${tuned ? ' is-active' : ''}`}
                  title={playing ? `توقف پخش ${s.nameFa}` : `پخش زندهٔ ${s.nameFa}`}
                  aria-label={playing ? `توقف پخش ${s.nameFa}` : `پخش زندهٔ ${s.nameFa}`}
                  aria-pressed={playing}
                  disabled={busy || !s.currentTrack}
                  onClick={() => void radio.toggleStation(s.slug)}
                >
                  <div className="radio-top">
                    <span className="radio-badge">
                      <i className="radio-dot" aria-hidden="true" />
                      {busy ? 'در حال اتصال…' : playing ? 'در حال پخش' : 'زنده روی آنتن'}
                      {playing && !busy ? <EqBars /> : null}
                    </span>
                    <span className="radio-tile-play" aria-hidden="true">
                      {busy
                        ? <span className="kr-busy" />
                        : playing
                          ? <PauseGlyph size={14} />
                          : <PlayGlyph size={14} />}
                    </span>
                  </div>
                  <div>
                    <b dir="auto">{s.nameFa}</b>
                    <small dir="auto">
                      {s.currentTrack ? <>«<bdi>{s.currentTrack.title}</bdi>» از <bdi>{s.currentTrack.artistName}</bdi></> : s.subtitleFa}
                    </small>
                  </div>
                  <span className="radio-bar" style={{ background: s.color }} aria-hidden="true" />
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Artists */}
      {artists.length > 0 && (filter === 'all' || filter === 'music') && (
        <section className="rise" style={{ ['--i' as string]: 9 }}>
          <div className="section-head">
            <div><h2>هنرمندان محبوب <span className="sub">پرمخاطب‌ترین هنرمندان کانژه</span></h2></div>
          </div>
          <div className="rail">
            {artists.map((a) => (
              <Link key={a.id} href={`/artist/${encodeURIComponent(a.slug || a.id)}`} className="acard">
                <span className="acard-pic"><Cover src={a.avatarUrl} alt="" seed={a.name} /></span>
                <b dir="auto">{a.name}</b>
                <small className="tnum">{faDigits(a._count?.tracks ?? 0)} آهنگ</small>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
