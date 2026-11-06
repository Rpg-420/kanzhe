'use client';

/**
 * Jamio Music player — Phase-1 single-surface client.
 * Real login → real catalogue → real playback (queue, next/prev, likes,
 * playlists, play-events). Everything hits the live API; nothing is mocked.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { formatDuration, streamProxyUrl, type Track } from '@jamiomusic/core';
import { LocaleToggle, useLocale } from './i18n';
import { usePlayer } from './player';
import { SoundPanel } from './sound-panel';
import { SearchBox } from './search-box';
import { API, api } from './api';

interface OfflinePin {
  id: string;
  title: string;
  /** Absolute URL — the exact key the service worker caches and <audio> requests. */
  url: string;
}

interface Rails {
  weeklyTop: Track[];
  dailyMix: Track[];
  featured: Track[];
}

interface CuratedPlaylist {
  id: string;
  title: string;
  description: string | null;
  coverUrl: string | null;
  isAuto: boolean;
  items: Array<{ track: Track }>;
}

interface FamilyProfile {
  id: string;
  name: string;
  isDefault: boolean;
  kidMode: boolean;
}

interface StreamVariant {
  id: string;
  url: string;
  bitrate: number;
  isDefault: boolean;
}

export default function PlayerPage() {
  const { locale, t: tr, num } = useLocale();
  const player = usePlayer();
  /** Stable handle for effects that must not re-subscribe on every position tick. */
  const playerRef = useRef(player);
  playerRef.current = player;
  /** Long-lived timers read the latest translator. */
  const trRef = useRef(tr);
  trRef.current = tr;
  const { current, queue, state: playerState } = player;
  const { playing, position, shuffle, repeat } = playerState;

  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<{ displayName: string; role: string } | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [query, setQuery] = useState('');
  const [pins, setPins] = useState<OfflinePin[]>([]);
  const [showPins, setShowPins] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [playlists, setPlaylists] = useState<Array<{ id: string; title: string }>>([]);
  const [msg, setMsg] = useState('');
  const [lyrics, setLyrics] = useState<string | null>(null);
  const [showLyrics, setShowLyrics] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [soundOpen, setSoundOpen] = useState(false);
  const [rails, setRails] = useState<Rails | null>(null);
  const [curated, setCurated] = useState<CuratedPlaylist[]>([]);
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepLeft, setSleepLeft] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [showNowPlaying, setShowNowPlaying] = useState(false);
  const [variants, setVariants] = useState<StreamVariant[]>([]);
  const [chosenTier, setChosenTier] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<FamilyProfile[]>([]);
  const [activeProfile, setActiveProfile] = useState<string | null>(null);
  /** Real like/follow state — the old buttons fired a POST and always said "done". */
  const [likedIds, setLikedIds] = useState<Set<string>>(new Set());
  const [followedArtists, setFollowedArtists] = useState<Set<string>>(new Set());
  const dragItemRef = useRef<string | null>(null);
  /** The family profile a like is attributed to (survives re-renders). */
  const activeProfileRef = useRef<string | null>(null);

  const loadTracks = useCallback(async (q = '') => {
    const res = await api.get<{ tracks: Track[] }>('/tracks', q ? { q } : undefined);
    setTracks(res.data?.tracks ?? []);
  }, []);

  const loadPlaylists = useCallback(async () => {
    if (!token) return;
    const res = await api.get<{ playlists: Array<{ id: string; title: string }> }>('/playlists');
    if (res.ok) setPlaylists(res.data?.playlists ?? []);
  }, [token]);

  useEffect(() => {
    const saved = localStorage.getItem('jm_token');
    if (saved) setToken(saved);
    // A pin is keyed by the exact URL <audio> requests and the worker caches —
    // the proxy path for that track. Entries from before the proxy have no track
    // id to rebuild it from, so they are dropped rather than left unclosable.
    let stored: unknown = [];
    try { stored = JSON.parse(localStorage.getItem('jm_pins') ?? '[]'); } catch { /* corrupt pins */ }
    const migrated: OfflinePin[] = (Array.isArray(stored) ? stored : []).flatMap((raw): OfflinePin[] => {
      const pin = raw as Partial<OfflinePin> | null;
      if (!pin?.id) return [];
      return [{ id: String(pin.id), title: String(pin.title ?? ''), url: streamProxyUrl(String(pin.id), API) }];
    });
    setPins(migrated);
    try { localStorage.setItem('jm_pins', JSON.stringify(migrated)); } catch { /* storage blocked */ }
    loadTracks();
    void api.get<Rails>('/rails').then((r) => { if (r.data) setRails(r.data); });
    void api.get<{ playlists: CuratedPlaylist[] }>('/playlists/discover').then((r) => setCurated(r.data?.playlists ?? []));
  }, [loadTracks]);

  useEffect(() => {
    if (pins.length === 0) return;
    // Repair the cache after a deploy/eviction: the worker skips files it has.
    navigator.serviceWorker?.ready
      .then((reg) => { for (const p of pins) reg.active?.postMessage({ type: 'jm-pin', url: p.url }); })
      .catch(() => {});
  }, [pins]);

  useEffect(() => {
    if (!token) { setProfiles([]); return; }
    void (async () => {
      const meR = await api.get<{ user: { displayName: string; role: string } }>('/auth/me');
      if (meR.ok && meR.data) setMe(meR.data.user);
      // Only the server saying "no" signs us out — a dead network must not.
      else if (meR.status === 401 || meR.status === 403) { setToken(null); localStorage.removeItem('jm_token'); }
    })();
    loadPlaylists();
    // Family profiles: keep the saved pick if it still exists, else the default.
    void api.get<{ profiles: FamilyProfile[] }>('/profiles').then((res) => {
      const list = res.data?.profiles ?? [];
      setProfiles(list);
      let saved: string | null = null;
      try { saved = localStorage.getItem('jm_profile'); } catch {}
      const pick = list.find((p) => p.id === saved)?.id ?? list.find((p) => p.isDefault)?.id ?? list[0]?.id ?? null;
      setActiveProfile(pick);
      activeProfileRef.current = pick;
      if (pick) { try { localStorage.setItem('jm_profile', pick); } catch {} }
    });
    void api.get<{ artists: Array<{ id: string }> }>('/follows').then((res) => {
      setFollowedArtists(new Set((res.data?.artists ?? []).map((a) => a.id)));
    });
  }, [token, loadPlaylists]);

  // Likes are profile-scoped when a family profile is active; reload when the
  // active profile changes so the hearts show the right member's taste.
  useEffect(() => {
    if (!token) { setLikedIds(new Set()); return; }
    let cancelled = false;
    // Fall back to the account-level likes when profiles are unavailable.
    const path = activeProfile ? `/profiles/${activeProfile}/likes` : '/likes';
    void api.get<{ tracks: Track[] }>(path).then((res) => {
      if (!cancelled) setLikedIds(new Set((res.data?.tracks ?? []).map((t) => t.id)));
    });
    return () => { cancelled = true; };
  }, [token, activeProfile]);

  const toggleLike = useCallback(async (track: Track) => {
    if (!token) { setMsg(trRef.current('likeNeedsLogin')); return; }
    const liked = likedIds.has(track.id);
    // Optimistic flip; a failed call restores the previous state and says why.
    setLikedIds((prev) => {
      const next = new Set(prev);
      if (liked) next.delete(track.id); else next.add(track.id);
      return next;
    });
    const res = activeProfile
      ? liked
        ? await api.del(`/profiles/${activeProfile}/likes/${track.id}`)
        : await api.put(`/profiles/${activeProfile}/likes/${track.id}`)
      : liked
        ? await api.del(`/tracks/${track.id}/like`)
        : await api.post(`/tracks/${track.id}/like`);
    if (!res.ok) {
      setLikedIds((prev) => {
        const next = new Set(prev);
        if (liked) next.add(track.id); else next.delete(track.id);
        return next;
      });
      setMsg(res.error ?? trRef.current('msgGenericError'));
      return;
    }
    setMsg(liked ? trRef.current('unlikedToast') : trRef.current('likedToast'));
  }, [token, activeProfile, likedIds]);

  const toggleFollow = useCallback(async (artistId: string | undefined, artistName: string) => {
    if (!me || !artistId) { setMsg(trRef.current('followNeedsLogin')); return; }
    const followed = followedArtists.has(artistId);
    setFollowedArtists((prev) => {
      const next = new Set(prev);
      if (followed) next.delete(artistId); else next.add(artistId);
      return next;
    });
    const res = followed
      ? await api.del(`/artists/${artistId}/follow`)
      : await api.post(`/artists/${artistId}/follow`);
    if (!res.ok) {
      setFollowedArtists((prev) => {
        const next = new Set(prev);
        if (followed) next.add(artistId); else next.delete(artistId);
        return next;
      });
      setMsg(res.error ?? trRef.current('msgGenericError'));
      return;
    }
    setMsg(followed
      ? trRef.current('unfollowedArtist', { artist: artistName })
      : trRef.current('followedArtist', { artist: artistName }));
  }, [me, followedArtists]);

  /** Start a track in the context of the list it was clicked in. */
  const playFrom = useCallback((list: Track[], track: Track) => {
    setLyrics(null);
    setMsg('');
    playerRef.current.playTrack(track, list);
  }, []);

  const play = useCallback((track: Track) => playFrom(tracks, track), [playFrom, tracks]);

  // Lyrics follow whatever the shared player is playing, wherever it was started.
  const currentId = current?.id;
  useEffect(() => {
    if (!currentId) { setLyrics(null); return; }
    let cancelled = false;
    setLyrics(null);
    void api.get<{ syncedLyrics: string | null }>(`/tracks/${currentId}/lyrics`)
      .then((res) => { if (!cancelled) setLyrics(res.data?.syncedLyrics ?? null); });
    return () => { cancelled = true; };
  }, [currentId]);

  /** Switch the active family profile and remember it for the next visit. */
  const pickProfile = useCallback((id: string) => {
    setActiveProfile(id);
    activeProfileRef.current = id;
    try { localStorage.setItem('jm_profile', id); } catch {}
    setMsg(trRef.current('profileSwitched', { name: profiles.find((p) => p.id === id)?.name ?? '' }));
  }, [profiles]);

  // LRC parse: [{time,text}] with the timestamps stripped from display
  const parsedLyrics: Array<{ at: number; text: string }> = (() => {
    if (!lyrics || !/\[\d+:\d+/.test(lyrics)) return [];
    const out: Array<{ at: number; text: string }> = [];
    for (const line of lyrics.split(/\r?\n/)) {
      const times = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      const text = line.replace(/\[[^\]]*\]/g, '').trim();
      for (const match of times) out.push({ at: Number(match[1]) * 60 + Number(match[2]), text });
    }
    return out.sort((a, b) => a.at - b.at);
  })();

  const activeLine = (() => {
    if (parsedLyrics.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < parsedLyrics.length; i++) {
      if (parsedLyrics[i].at <= position + 0.25) idx = i;
      else break;
    }
    return idx;
  })();

  const lyricsBoxRef = useRef<HTMLDivElement>(null);
  const activeLineRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (showLyrics && activeLineRef.current && lyricsBoxRef.current) {
      const box = lyricsBoxRef.current;
      const line = activeLineRef.current;
      box.scrollTo({ top: line.offsetTop - box.clientHeight / 2 + line.clientHeight / 2, behavior: 'smooth' });
    }
  }, [activeLine, showLyrics]);

  const step = useCallback((dir: 1 | -1) => {
    if (dir === 1) playerRef.current.next();
    else playerRef.current.prev();
  }, []);

  /** 15-second skip — the standard transport modifier (buttons, keys, headset). */
  const skipBy = useCallback((seconds: number) => playerRef.current.skipBy(seconds), []);

  // Quality ladder: load the available tiers for the current track.
  useEffect(() => {
    setChosenTier(null);
    playerRef.current.setQualityTier(null);
    if (!currentId) { setVariants([]); return; }
    void api.get<{ variants: StreamVariant[] }>(`/tracks/${currentId}/variants`)
      .then((res) => setVariants(res.data?.variants ?? []));
  }, [currentId]);

  const toggle = () => playerRef.current.toggle();

  // Sleep timer: pause playback when the countdown reaches zero.
  useEffect(() => {
    if (sleepMinutes <= 0) { setSleepLeft(0); return; }
    setSleepLeft(sleepMinutes * 60);
    const id = setInterval(() => {
      setSleepLeft((left) => {
        if (left <= 1) {
          clearInterval(id);
          playerRef.current.pause();
          setSleepMinutes(0);
          setMsg(trRef.current('sleepStopped'));
          return 0;
        }
        return left - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [sleepMinutes]);

  // Escape closes whichever overlay is open.
  useEffect(() => {
    if (!showLyrics && !showNowPlaying && !queueOpen && !pinsOpen && !soundOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setShowLyrics(false);
      setShowNowPlaying(false);
      setQueueOpen(false);
      setPinsOpen(false);
      setSoundOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showLyrics, showNowPlaying, queueOpen, pinsOpen, soundOpen]);

  // Keyboard transport (ignored while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (e.key === ' ') {
        e.preventDefault();
        playerRef.current.toggle();
      } else if (e.key === 'ArrowRight' || e.key === 'l' || e.key === 'L') playerRef.current.skipBy(15);
      else if (e.key === 'ArrowLeft' || e.key === 'j' || e.key === 'J') playerRef.current.skipBy(-15);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const moveInQueue = (id: string, dir: -1 | 1) => playerRef.current.nudgeInQueue(id, dir);
  const removeFromQueue = (id: string) => playerRef.current.removeFromQueue(id);

  /** Drag-to-reorder (the ↑/↓ buttons remain for keyboard users). */
  const reorderQueue = (fromId: string, toId: string) => playerRef.current.moveInQueue(fromId, toId);

  // Playback speed (0.75×–2×) with pitch preservation — safe on every source.
  useEffect(() => { playerRef.current.setRate(speed); }, [speed]);

  /** The absolute key the service worker caches and <audio> requests. */
  const pinUrl = useCallback((track: Pick<Track, 'id'>) => streamProxyUrl(track.id, API), []);
  const isPinned = useCallback((track: Pick<Track, 'id'>) => pins.some((p) => p.url === pinUrl(track)), [pins, pinUrl]);

  const pinOffline = (track: Pick<Track, 'id' | 'title'>) => {
    const url = pinUrl(track);
    navigator.serviceWorker?.controller?.postMessage({ type: 'jm-pin', url });
    setPins((prev) => {
      if (prev.some((p) => p.url === url)) return prev;
      const next: OfflinePin[] = [...prev, { id: track.id, title: track.title, url }];
      try { localStorage.setItem('jm_pins', JSON.stringify(next)); } catch { /* storage blocked */ }
      return next;
    });
    setMsg(trRef.current('pinnedOffline'));
  };

  const unpin = (url: string) => {
    setPins((prev) => {
      const next = prev.filter((p) => p.url !== url);
      try { localStorage.setItem('jm_pins', JSON.stringify(next)); } catch { /* storage blocked */ }
      return next;
    });
    navigator.serviceWorker?.controller?.postMessage({ type: 'jm-unpin', url });
  };

  async function auth(path: 'login' | 'register', form: FormData) {
    const res = await api.post<{ token: string; user: { displayName: string; role: string } }>(
      `/auth/${path}`,
      Object.fromEntries(form),
    );
    if (!res.ok || !res.data) { setMsg(res.error ?? trRef.current('msgGenericError')); return; }
    localStorage.setItem('jm_token', res.data.token);
    setToken(res.data.token);
    setMe(res.data.user);
    setMsg('');
    // The global player picks up the token and resumes the synced session.
    window.dispatchEvent(new Event('jm-auth-changed'));
  }

  const logout = () => {
    // The client adds the bearer token itself, so the call must be started
    // before the token leaves storage; the response is not worth waiting on.
    if (localStorage.getItem('jm_token')) void api.post('/auth/logout');
    localStorage.removeItem('jm_token');
    setToken(null); setMe(null); setPlaylists([]);
    window.dispatchEvent(new Event('jm-auth-changed'));
  };

  /* ── render ── */
  return (
    <main id="main" style={wrap}>
      <header style={header}>
        <h1 style={logo}>{tr('appName')}</h1>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            onClick={() => window.dispatchEvent(new Event('jm-command-open'))}
            style={btnGhost}
            aria-label={tr('commandPalette')}
            title={`${tr('commandPalette')} (${tr('commandHint')})`}
          >
            🔍 {tr('search')} <span style={{ color: 'var(--muted)', fontSize: 11 }}>{tr('commandHint')}</span>
          </button>
          <button onClick={() => setShowPins((v) => !v)} aria-expanded={showPins} style={{ ...btnGhost }}>📌 {tr('pins')}</button>
          {me && me.role && ['superadmin', 'editor'].includes(me.role) && (
            <Link href="/admin" style={btnGhost}>{tr('admin')}</Link>
          )}
          <Link href="/room" style={btnGhost}>{tr('room')}</Link>
          <Link href="/feed" style={btnGhost}>{tr('feedTitle')}</Link>
          <Link href="/profile" style={btnGhost}>{tr('profile')}</Link>
          <Link href="/wrapped" style={btnGhost}>{tr('wrapped')}</Link>
          {me && profiles.length > 0 && (
            <select
              value={activeProfile ?? ''}
              onChange={(e) => pickProfile(e.target.value)}
              aria-label={tr('activeProfile')}
              style={btnGhost}
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.isDefault ? ` ${tr('defaultTag')}` : ''}{p.kidMode ? ` · ${tr('kidTag')}` : ''}
                </option>
              ))}
            </select>
          )}
          <LocaleToggle style={btnGhost} />
          {me ? (
            <>
              <span style={{ color: 'var(--muted)' }}>{me.displayName}</span>
              <button onClick={logout} style={btnGhost}>{tr('logout')}</button>
            </>
          ) : (
            <span style={{ color: 'var(--muted)' }}>{tr('guest')}</span>
          )}
        </div>
      </header>

      {!me && (
        <section style={card} aria-labelledby="auth-heading">
          <h2 id="auth-heading" style={h2}>{tr('login')} / {tr('register')}</h2>
          <div style={twoCols}>
            <form onSubmit={(e) => { e.preventDefault(); auth('login', new FormData(e.currentTarget)); }} style={formGrid}>
              <b>{tr('login')}</b>
              <input name="email" type="email" autoComplete="email" placeholder={tr('email')} aria-label={tr('email')} required style={input} />
              <input name="password" type="password" autoComplete="current-password" placeholder={tr('password')} aria-label={tr('password')} required style={input} />
              <button style={btn}>{tr('login')}</button>
            </form>
            <form onSubmit={(e) => { e.preventDefault(); auth('register', new FormData(e.currentTarget)); }} style={formGrid}>
              <b>{tr('register')}</b>
              <input name="displayName" autoComplete="nickname" placeholder={tr('displayName')} aria-label={tr('displayName')} required style={input} />
              <input name="email" type="email" autoComplete="email" placeholder={tr('email')} aria-label={tr('email')} required style={input} />
              <input name="password" type="password" autoComplete="new-password" placeholder={tr('password')} aria-label={tr('password')} required style={input} />
              <button style={btn}>{tr('register')}</button>
            </form>
          </div>
        </section>
      )}

      {(msg || player.error || player.notice) && (
        <p style={msgStyle} role="status" aria-live="polite">{msg || player.error || player.notice}</p>
      )}

      {current && (
        <div style={nowPlaying} role="region" aria-label={tr('nowPlaying')}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={current.coverUrl ?? ''} alt="" width={56} height={56} style={{ borderRadius: 8, objectFit: 'cover', background: 'var(--border)' }} />
          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{current.title}</div>
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>{current.artistName}</div>
            <input type="range" min={0} max={current.duration || 100} value={Math.min(position, current.duration || 100)}
              onChange={(e) => player.seek(Number(e.target.value))}
              aria-label={tr('seekPosition')}
              style={{ width: '100%', marginTop: 6 }} />
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              title={tr('followArtist')}
              aria-label={tr('followArtist')}
              aria-pressed={Boolean(current?.artistId && followedArtists.has(current.artistId))}
              style={current?.artistId && followedArtists.has(current.artistId) ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}
              onClick={() => void toggleFollow(current?.artistId, current?.artistName ?? '')}
            >⭐ {current?.artistId && followedArtists.has(current.artistId) ? tr('followed') : tr('followCta')}</button>
            {variants.length > 1 && (
              <select
                aria-label={tr('qualityOf')}
                value={chosenTier ?? ''}
                onChange={(e) => { const id = e.target.value || null; setChosenTier(id); player.setQualityTier(id); }}
                style={{ ...btnGhost, cursor: 'pointer' }}
              >
                {variants.map((v) => (
                  <option key={v.id} value={v.isDefault ? '' : v.id}>
                    {num(v.bitrate)}k{v.isDefault ? ` ${tr('qualityDefault')}` : ''}
                  </option>
                ))}
              </select>
            )}
            <button onClick={() => player.setShuffle(!shuffle)} aria-pressed={shuffle} style={shuffle ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>{tr('shuffleAction')}</button>
            <button onClick={() => player.setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')} style={repeat !== 'off' ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>
              {repeat === 'one' ? tr('repeatOne') : repeat === 'all' ? tr('repeatAll') : tr('repeatAction')}
            </button>
            <button onClick={() => setQueueOpen((v) => !v)} aria-expanded={queueOpen} style={queueOpen ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}>{tr('queueAction')}</button>
            <button onClick={() => setPinsOpen((v) => !v)} aria-expanded={pinsOpen} style={pinsOpen ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}>{tr('pinsAction')}</button>
            <a href={streamProxyUrl(current.id, API, chosenTier)} download style={btnGhost}>{tr('download')}</a>
            <button onClick={() => current && pinOffline(current)} style={btnGhost}>{tr('offlineAction')}</button>
            <button onClick={() => setShowLyrics((v) => !v)} aria-expanded={showLyrics} style={showLyrics ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}>{tr('lyricsAction')}</button>
            <button onClick={() => setSoundOpen((v) => !v)} aria-expanded={soundOpen} style={soundOpen ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}>{tr('sound')}</button>
            <button onClick={() => step(-1)} style={btnGhost} title={tr('previousTrack')} aria-label={tr('previousTrack')}>⏮ {tr('previous')}</button>
            <button onClick={() => skipBy(-15)} style={btnGhost} title={tr('skipBack15')} aria-label={tr('skipBack15')}>↺ {num(15)}</button>
            <button onClick={toggle} style={btn}>{playing ? tr('pause') : tr('play')}</button>
            <button onClick={() => skipBy(15)} style={btnGhost} title={tr('skipForward15')} aria-label={tr('skipForward15')}>{num(15)} ↻</button>
            <button onClick={() => step(1)} style={btnGhost} title={tr('nextTrack')} aria-label={tr('nextTrack')}>{tr('next')} ⏭</button>
            <select
              aria-label={tr('sleep')}
              value={sleepMinutes}
              onChange={(e) => setSleepMinutes(Number(e.target.value))}
              style={{ ...btnGhost, padding: '6px 8px' }}
            >
              <option value={0}>{tr('sleepOff')}</option>
              {[15, 30, 45, 60].map((m) => (
                <option key={m} value={m}>{tr('minutesShort', { n: num(m) })}</option>
              ))}
            </select>
            <select
              aria-label={tr('speed')}
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
              style={{ ...btnGhost, padding: '6px 8px' }}
            >
              {[0.75, 1, 1.25, 1.5, 1.75, 2].map((s) => <option key={s} value={s}>{num(s)}×</option>)}
            </select>
            <button onClick={() => setShowNowPlaying(true)} style={btnGhost} title={tr('fullscreen')} aria-label={tr('fullscreen')}>⛶ {tr('fullscreen')}</button>
            {sleepMinutes > 0 && <span style={{ color: 'var(--muted)', fontSize: 12, alignSelf: 'center' }}>{formatDuration(sleepLeft, locale)}</span>}
          </div>
        </div>
      )}

      {soundOpen && <SoundPanel />}

      {current && showLyrics && (
        <div style={{ ...card, position: 'fixed', insetInline: 0, insetBlock: 0, zIndex: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(4,6,8,.92)', borderRadius: 0 }}
          role="dialog" aria-modal="true" aria-label={tr('lyricsAction')}
          onClick={() => setShowLyrics(false)}>
          <button onClick={() => setShowLyrics(false)} style={{ ...btnGhost, position: 'absolute', top: 16, insetInlineEnd: 16 }} autoFocus>
            ✕ {tr('close')}
          </button>
          <div
            ref={lyricsBoxRef}
            style={{ maxWidth: 640, maxHeight: '70vh', overflowY: 'auto', padding: '48px 24px', textAlign: 'center' }}
            onClick={(e) => e.stopPropagation()}
          >
            {parsedLyrics.length > 0
              ? parsedLyrics.map((line, i) => (
                  <div
                    key={i}
                    ref={i === activeLine ? activeLineRef : undefined}
                    style={{
                      fontSize: i === activeLine ? 24 : 17,
                      fontWeight: i === activeLine ? 800 : 400,
                      color: i === activeLine ? 'var(--accent)' : 'var(--muted)',
                      padding: '8px 0',
                      transition: 'all .25s ease',
                      direction: /[؀-ۿ]/.test(line.text) ? 'rtl' : 'ltr',
                    }}
                  >
                    {line.text || '♪'}
                  </div>
                ))
              : <p style={{ color: 'var(--muted)' }}>{lyrics ? lyrics.trim() : tr('lyricsMissing')}</p>}
          </div>
        </div>
      )}

      {current && showNowPlaying && (
        <div style={{ ...card, position: 'fixed', inset: 0, zIndex: 20, borderRadius: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24, background: 'linear-gradient(180deg, rgba(4,6,8,.98), rgba(10,12,16,.98))' }}
          role="dialog" aria-modal="true" aria-label={tr('nowPlaying')}>
          <button onClick={() => setShowNowPlaying(false)} style={{ ...btnGhost, position: 'absolute', top: 16, insetInlineEnd: 16 }} autoFocus>
            ✕ {tr('close')}
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={current.coverUrl ?? ''} alt="" width={240} height={240} style={{ borderRadius: 16, objectFit: 'cover', background: 'var(--border)', boxShadow: '0 20px 60px rgba(0,0,0,.5)' }} />
          <div style={{ textAlign: 'center', maxWidth: 640 }}>
            <div style={{ fontSize: 24, fontWeight: 800 }}>{current.title}</div>
            <div style={{ color: 'var(--muted)', fontSize: 15, marginTop: 4 }}>{current.artistName}</div>
          </div>
          <input type="range" min={0} max={current.duration || 100} value={Math.min(position, current.duration || 100)}
            onChange={(e) => player.seek(Number(e.target.value))}
            aria-label={tr('seekPosition')}
            style={{ width: 'min(640px, 90vw)' }} />
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
            <button onClick={() => player.setShuffle(!shuffle)} aria-pressed={shuffle} style={shuffle ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>{tr('shuffleAction')}</button>
            <button onClick={() => step(-1)} style={btnGhost} aria-label={tr('previousTrack')}>⏮</button>
            <button onClick={() => skipBy(-15)} style={btnGhost} aria-label={tr('skipBack15')}>↺ {num(15)}</button>
            <button onClick={toggle} style={{ ...btn, fontSize: 18, padding: '12px 28px' }}>{playing ? tr('pause') : tr('play')}</button>
            <button onClick={() => skipBy(15)} style={btnGhost} aria-label={tr('skipForward15')}>{num(15)} ↻</button>
            <button onClick={() => step(1)} style={btnGhost} aria-label={tr('nextTrack')}>⏭</button>
            <button onClick={() => player.setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')} style={repeat !== 'off' ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>
              {repeat === 'one' ? tr('repeatOne') : repeat === 'all' ? tr('repeatAll') : tr('repeatAction')}
            </button>
            <select aria-label={tr('speed')} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} style={{ ...btnGhost, padding: '6px 8px' }}>
              {[0.75, 1, 1.25, 1.5, 1.75, 2].map((s) => <option key={s} value={s}>{num(s)}×</option>)}
            </select>
          </div>
          {parsedLyrics.length > 0 && (
            <div style={{ maxHeight: 132, overflowY: 'auto', textAlign: 'center', width: 'min(640px, 90vw)' }}>
              {[activeLine - 1, activeLine, activeLine + 1].filter((i) => i >= 0 && i < parsedLyrics.length).map((i) => (
                <div key={i} style={{ color: i === activeLine ? 'var(--accent)' : 'var(--muted)', fontWeight: i === activeLine ? 700 : 400, fontSize: i === activeLine ? 17 : 14, padding: '3px 0', direction: /[؀-ۿ]/.test(parsedLyrics[i].text) ? 'rtl' : 'ltr' }}>
                  {parsedLyrics[i].text || '♪'}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {queueOpen && (
        <section aria-label={tr('queueTitle', { n: num(queue.length) })} style={{ ...card, position: 'fixed', insetInline: 16, bottom: current ? 150 : 16, zIndex: 9, maxHeight: '46vh', overflowY: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <b>{tr('queueTitle', { n: num(queue.length) })}</b>
            <button style={btnGhost} onClick={() => setQueueOpen(false)}>{tr('close')}</button>
          </div>
          {queue.slice(0, 30).map((track, i) => (
            <div
              key={track.id}
              draggable
              onDragStart={() => { dragItemRef.current = track.id }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); if (dragItemRef.current) reorderQueue(dragItemRef.current, track.id); dragItemRef.current = null }}
              onDragEnd={() => { dragItemRef.current = null }}
              style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '4px 0', borderBottom: '1px solid var(--border)' }}
            >
              <span aria-hidden title={tr('dragToReorder')} style={{ color: 'var(--muted)', cursor: 'grab', fontSize: 14 }}>⠿</span>
              <span style={{ color: 'var(--muted)', fontSize: 12, width: 20 }}>{num(i + 1)}</span>
              <button onClick={() => player.playAt(i)} style={{ flex: 1, minWidth: 0, textAlign: 'start', background: 'transparent', border: 'none', color: current?.id === track.id ? 'var(--accent)' : 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {track.title} — {track.artistName}
              </button>
              <button style={{ ...btnGhost, padding: '2px 8px' }} title={tr('moveUp')} aria-label={tr('moveUp')} disabled={i === 0} onClick={() => moveInQueue(track.id, -1)}>↑</button>
              <button style={{ ...btnGhost, padding: '2px 8px' }} title={tr('moveDown')} aria-label={tr('moveDown')} disabled={i === queue.length - 1} onClick={() => moveInQueue(track.id, 1)}>↓</button>
              <button style={{ ...btnGhost, padding: '2px 8px' }} title={tr('removeFromQueue')} aria-label={tr('removeFromQueue')} onClick={() => removeFromQueue(track.id)}>✕</button>
            </div>
          ))}
          {queue.length === 0 && <span style={{ color: 'var(--muted)' }}>{tr('queueEmpty')}</span>}
        </section>
      )}

      {rails && rails.featured.length > 0 && (
        <section style={card}>
          <h2 style={h2}>{tr('editorsPick')}</h2>
          <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
            {rails.featured.map((track) => (
              <button key={track.id} onClick={() => play(track)} style={{ minWidth: 120, background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', textAlign: 'start', fontFamily: 'inherit' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={track.coverUrl ?? ''} alt="" width={120} height={120} style={{ borderRadius: 10, objectFit: 'cover', background: 'var(--border)' }} />
                <div style={{ fontSize: 13, marginTop: 4, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 120 }}>{track.title}</div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>{track.artistName}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      {rails && rails.weeklyTop.length > 0 && (
        <section style={card}>
          <h2 style={h2}>{tr('weeklyTop')}</h2>
          <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
            {rails.weeklyTop.map((track) => (
              <button key={track.id} onClick={() => play(track)} style={{ minWidth: 120, background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', textAlign: 'start', fontFamily: 'inherit' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={track.coverUrl ?? ''} alt="" width={120} height={120} style={{ borderRadius: 10, objectFit: 'cover', background: 'var(--border)' }} />
                <div style={{ fontSize: 13, marginTop: 4, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 120 }}>{track.title}</div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>{track.artistName}</div>
              </button>
            ))}
          </div>
          {rails.dailyMix.length > 0 && (
            <>
              <h2 style={h2}>{tr('dailyMix')}</h2>
              <ul style={{ listStyle: 'none', padding: 0 }}>
                {rails.dailyMix.slice(0, 6).map((track) => (
                  <li key={track.id}><button onClick={() => play(track)} style={{ background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', padding: '4px 0', fontFamily: 'inherit' }}>{track.title} — {track.artistName}</button></li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {curated.length > 0 && curated.map((p) => (
        <section key={p.id} style={card}>
          <h2 style={h2}>
            {p.isAuto ? '✨ ' : ''}{p.title}{' '}
            <span style={{ color: 'var(--muted)', fontSize: 12, fontWeight: 400 }}>— {tr('trackCount', { n: num(p.items.length) })}</span>
          </h2>
          {p.description && <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>{p.description}</p>}
          <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
            {p.items.filter((it) => it.track).map((it) => (
              <button key={it.track.id} onClick={() => play(it.track)} style={{ minWidth: 120, background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', textAlign: 'start', fontFamily: 'inherit' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={it.track.coverUrl ?? ''} alt="" width={120} height={120} style={{ borderRadius: 10, objectFit: 'cover', background: 'var(--border)' }} />
                <div style={{ fontSize: 13, marginTop: 4, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 120 }}>{it.track.title}</div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>{it.track.artistName}</div>
              </button>
            ))}
          </div>
        </section>
      ))}

      {showPins && (
        <section style={card}>
          <h2 style={h2}>{tr('pinnedTitle', { n: num(pins.length) })}</h2>
          <ul style={{ listStyle: 'none', padding: 0 }}>
            {pins.map((p) => (
              <li key={p.url} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '4px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title || p.url}</span>
                <button onClick={() => unpin(p.url)} style={btnGhost}>{tr('deleteAction')}</button>
              </li>
            ))}
            {pins.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('pinnedEmpty')}</li>}
          </ul>
        </section>
      )}

      <form onSubmit={(e) => { e.preventDefault(); loadTracks(query); }} style={{ display: 'flex', gap: 8, margin: '24px 0' }} role="search">
        <SearchBox
          value={query}
          onChange={setQuery}
          onSearch={(q) => loadTracks(q)}
          onPick={(track, list) => playFrom(list, track)}
        />
        <button style={btn}>{tr('search')}</button>
      </form>

      {me && (
        <section style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 style={h2}>{tr('myPlaylists', { n: num(playlists.length) })}</h2>
            <form onSubmit={async (e) => {
              e.preventDefault();
              const title = new FormData(e.currentTarget).get('title') as string;
              if (!title?.trim()) return;
              await api.post('/playlists', { title });
              (e.target as HTMLFormElement).reset();
              loadPlaylists();
            }} style={{ display: 'flex', gap: 8 }}>
              <input name="title" placeholder={tr('createPlaylist')} aria-label={tr('createPlaylist')} style={{ ...input, padding: '6px 10px' }} />
              <button style={btn}>{tr('createAction')}</button>
            </form>
          </div>
          <ul style={chipRow}>
            {playlists.map((p) => (
              <li key={p.id} style={chip}>
                <Link href={`/playlist/${p.id}`} style={{ color: 'inherit', textDecoration: 'none' }}>{p.title}</Link>
              </li>
            ))}
            {playlists.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('noPlaylists')}</li>}
          </ul>
        </section>
      )}

      <section>
        <h2 style={h2}>{tr('archiveTitle', { n: num(tracks.length) })}</h2>
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
          {tracks.map((track) => (
            <li key={track.id} style={{ ...row, background: current?.id === track.id ? 'var(--card)' : undefined }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={track.coverUrl ?? ''} alt="" width={40} height={40} style={{ borderRadius: 6, objectFit: 'cover', background: 'var(--border)' }} />
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                <button onClick={() => play(track)} style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', textAlign: 'start', fontFamily: 'inherit', fontWeight: 600, padding: 0, maxWidth: '100%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{track.title}</button>
                <span style={{ color: 'var(--muted)', fontSize: 13 }}>
                  {track.artistId ? <Link href={`/artist/${track.artistId}`} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>{track.artistName}</Link> : track.artistName}
                  {' · '}{num(track.qualityBitrate)} kbps{track.duration > 0 ? ` · ${formatDuration(track.duration, locale)}` : ''}
                </span>
              </div>
              <button title={tr('pinOfflineTitle')} aria-label={tr('pinOfflineTitle')} aria-pressed={isPinned(track)} style={isPinned(track) ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}
                onClick={() => (isPinned(track) ? unpin(pinUrl(track)) : pinOffline(track))}>📌</button>
              <button
                title={likedIds.has(track.id) ? tr('unlikeTitle') : tr('likeTitle')}
                aria-label={likedIds.has(track.id) ? tr('unlikeTitle') : tr('likeTitle')}
                aria-pressed={likedIds.has(track.id)}
                style={likedIds.has(track.id) ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}
                onClick={() => void toggleLike(track)}
              >{likedIds.has(track.id) ? '♥' : '♡'}</button>
              <Link
                href={`/track/${track.id}`}
                title={tr('trackLinkTitle', { title: track.title, artist: track.artistName })}
                aria-label={tr('trackLinkTitle', { title: track.title, artist: track.artistName })}
                style={{ ...btnGhost, textDecoration: 'none' }}
              >↗</Link>
              {me && (
                <select aria-label={tr('addToPlaylist')} style={{ ...input, width: 'auto', padding: '4px 8px' }} defaultValue=""
                  onChange={async (e) => {
                    const pid = e.target.value; if (!pid) return;
                    const res = await api.post(`/playlists/${pid}/items`, { trackId: track.id });
                    setMsg(res.ok ? trRef.current('addedToPlaylist') : trRef.current('addToPlaylistFailed'));
                    e.target.value = '';
                  }}>
                  <option value="">{tr('playlistPicker')}</option>
                  {playlists.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
              )}
            </li>
          ))}
          {tracks.length === 0 && <li style={{ color: 'var(--muted)', padding: 12 }}>{tr('noResults')}</li>}
        </ul>
      </section>
    </main>
  );
}

/* ── styles (tokens per docs/UI-UX.md) ── */
const wrap: React.CSSProperties = { maxWidth: 860, marginInline: 'auto', padding: '36px 20px 140px' };
const header: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 28 };
const logo: React.CSSProperties = { fontSize: 30, margin: 0 };
const h2: React.CSSProperties = { fontSize: 18, margin: '0 0 10px' };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 18px', marginBottom: 18 };
const twoCols: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 };
const formGrid: React.CSSProperties = { display: 'grid', gap: 8 };
const input: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 8, padding: '9px 12px', fontFamily: 'inherit' };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '9px 16px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontFamily: 'inherit' };
const msgStyle: React.CSSProperties = { color: 'var(--accent)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
const nowPlaying: React.CSSProperties = { position: 'fixed', insetInline: 16, bottom: 16, zIndex: 10, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 14, padding: 14, display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', boxShadow: '0 8px 30px rgba(0,0,0,.45)' };
const row: React.CSSProperties = { display: 'flex', gap: 12, alignItems: 'center', padding: '8px 10px', borderRadius: 10 };
const chipRow: React.CSSProperties = { listStyle: 'none', padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap' };
const chip: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 999, padding: '4px 14px', fontSize: 14 };
