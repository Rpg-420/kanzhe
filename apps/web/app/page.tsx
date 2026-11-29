'use client';

/**
 * Jamio Music player — Phase-1 single-surface client.
 * Real login → real catalogue → real playback (queue, next/prev, likes,
 * playlists, play-events). Everything hits the live API; nothing is mocked.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { activeLrcIndex, activeLrcWord, formatDuration, streamProxyUrl, type LrcLine, type Track } from '@jamiomusic/core';
import { btnSolid, btnGhost as btnGhostToken, chip as chipToken, field, headerRow, sectionTitle, surface } from '@jamiomusic/ui';
import { TrackCard } from './components/TrackCard';
import { AiMixStudio } from './components/AiMixStudio';
import { DiscoverShelves } from './components/DiscoverShelves';
import { LiveRadioStrip } from './components/LiveRadioStrip';
import { useBranding } from './components/BrandingProvider';
import { MiniPlayerButton } from './components/MiniPlayerButton';
import { WebThemePicker } from './components/WebThemePicker';
import { useLyrics, useSleepTimer } from './player-hooks';
import { LocaleToggle, useLocale } from './i18n';
import { usePlayer, usePlayerPosition } from './player';
import { WaveformSeekBar } from './waveform-seek';
import { SoundPanel } from './sound-panel';
import { SearchBox } from './search-box';
import { RadioButton } from './radio-button';
import { TrackQueueMenu } from './track-queue-menu';
import { VoiceSearchButton } from './voice-search';
import { accentVars, useCoverAccent } from './cover-color';
import { API, api, downloadUrl } from './api';
import { useDialog } from './use-dialog';
import { storageGet, storageJson, storageRemove, storageSet } from './storage';
import { PulseHeart } from './components/pulse-heart';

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

/**
 * The queue panel is not virtualised: 500 rows is already more than a listener
 * can scroll past, and anything larger would cost a frame per position tick.
 */
const QUEUE_RENDER_LIMIT = 500;

export default function PlayerPage() {
  const { locale, t: tr, num } = useLocale();
  const player = usePlayer();
  const branding = useBranding();
  /** Stable handle for effects that must not re-subscribe on every position tick. */
  const playerRef = useRef(player);
  playerRef.current = player;
  /** Long-lived timers read the latest translator. */
  const trRef = useRef(tr);
  trRef.current = tr;
  const { current, queue, state: playerState } = player;
  const { playing, shuffle, repeat } = playerState;
  /**
   * The queue panel is a plain list with no virtualisation, so it renders a cap
   * — but the header counts exactly what is on screen (it used to say the full
   * length while rendering 30 rows).
   */
  const queueRows = queue.slice(0, QUEUE_RENDER_LIMIT);
  /** The accent the now-playing panel takes from the cover art (null = theme accent). */
  const coverAccent = useCoverAccent(current?.coverUrl ?? null);

  const [token, setToken] = useState<string | null>(null);
  /** GitHub sign-in is opt-in: shown only when the server reports OAuth ready. */
  const [oauthEnabled, setOauthEnabled] = useState(false);
  const [me, setMe] = useState<{ displayName: string; role: string } | null>(null);
  /**
   * Password accepted but the account has 2FA on: the pending credentials are
   * held in memory only (never storage) so the second step can finish the login.
   */
  const [totpPending, setTotpPending] = useState<{ email: string; password: string } | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tracksFailed, setTracksFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [pins, setPins] = useState<OfflinePin[]>([]);
  const [showPins, setShowPins] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [playlists, setPlaylists] = useState<Array<{ id: string; title: string }>>([]);
  const [msg, setMsg] = useState('');
  const [showLyrics, setShowLyrics] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [soundOpen, setSoundOpen] = useState(false);
  const [rails, setRails] = useState<Rails | null>(null);
  const [recommended, setRecommended] = useState<Track[]>([]);
  const [curated, setCurated] = useState<CuratedPlaylist[]>([]);
  const [speed, setSpeed] = useState(1);
  const [showNowPlaying, setShowNowPlaying] = useState(false);
  const [tvMode, setTvMode] = useState(false);
  const [importingPlaylist, setImportingPlaylist] = useState(false);
  const [variants, setVariants] = useState<StreamVariant[]>([]);
  const [chosenTier, setChosenTier] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<FamilyProfile[]>([]);
  const [activeProfile, setActiveProfile] = useState<string | null>(null);
  /** Real like/follow state — the old buttons fired a POST and always said "done". */
  const [likedIds, setLikedIds] = useState<Set<string>>(new Set());
  const [announcement, setAnnouncement] = useState<{ text: string; level: 'info' | 'warning' } | null>(null);
  const [annDismissed, setAnnDismissed] = useState(false);
  const [followedArtists, setFollowedArtists] = useState<Set<string>>(new Set());
  const dragItemRef = useRef<string | null>(null);
  /** The family profile a like is attributed to (survives re-renders). */
  const activeProfileRef = useRef<string | null>(null);
  /** The fullscreen "now playing" dialog: Escape closes it and focus goes back. */
  const nowPlayingRef = useRef<HTMLDivElement>(null);
  useDialog(nowPlayingRef, showNowPlaying, () => setShowNowPlaying(false));

  const loadTracks = useCallback(async (q = '') => {
    setLoading(true);
    setTracksFailed(false);
    try {
      const res = await api.get<{ tracks: Track[]; suggestion?: string }>('/tracks', q ? { q } : undefined);
      if (!res.ok) {
        setTracks([]);
        setSuggestion(null);
        setTracksFailed(true);
        return;
      }
      setTracks(res.data?.tracks ?? []);
      setSuggestion(res.data?.suggestion ?? null);
    } catch {
      setTracks([]);
      setSuggestion(null);
      setTracksFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadPlaylists = useCallback(async () => {
    if (!token) return;
    const res = await api.get<{ playlists: Array<{ id: string; title: string }> }>('/playlists');
    if (res.ok) setPlaylists(res.data?.playlists ?? []);
  }, [token]);

  useEffect(() => {
    const saved = storageGet('jm_token');
    if (saved) setToken(saved);
    // A pin is keyed by the exact URL <audio> requests and the worker caches —
    // the proxy path for that track. Entries from before the proxy have no track
    // id to rebuild it from, so they are dropped rather than left unclosable.
    const stored: unknown = storageJson<unknown>('jm_pins', []);
    const migrated: OfflinePin[] = (Array.isArray(stored) ? stored : []).flatMap((raw): OfflinePin[] => {
      const pin = raw as Partial<OfflinePin> | null;
      if (!pin?.id) return [];
      return [{ id: String(pin.id), title: String(pin.title ?? ''), url: streamProxyUrl(String(pin.id), API) }];
    });
    setPins(migrated);
    storageSet('jm_pins', JSON.stringify(migrated));
    loadTracks();
    // GitHub sign-in is a server capability: hide it entirely unless OAuth is
    // actually configured, so a default install never shows a dead button.
    void api.get<{ enabled: boolean; provider: string | null }>('/auth/oauth/status').then((r) => {
      setOauthEnabled(r.ok && r.data?.enabled === true);
    });
    void api.get<Rails>('/rails').then((r) => { if (r.ok && r.data) setRails(r.data); });
    void api.get<{ playlists: CuratedPlaylist[] }>('/playlists/discover').then((r) => {
      if (r.ok) setCurated(r.data?.playlists ?? []);
    });
  }, [loadTracks]);

  useEffect(() => {
    if (pins.length === 0) return;
    // Repair the cache after a deploy/eviction: the worker skips files it has.
    navigator.serviceWorker?.ready
      .then((reg) => { for (const p of pins) reg.active?.postMessage({ type: 'jm-pin', url: p.url }); })
      .catch(() => { });
  }, [pins]);

  useEffect(() => {
    if (!token) { setProfiles([]); return; }
    void (async () => {
      const meR = await api.get<{ user: { displayName: string; role: string } }>('/auth/me');
      if (meR.ok && meR.data) setMe(meR.data.user);
      // Only the server saying "no" signs us out — a dead network must not.
      else if (meR.status === 401 || meR.status === 403) { setToken(null); storageRemove('jm_token'); }
    })();
    loadPlaylists();
    // Family profiles: keep the saved pick if it still exists, else the default.
    void api.get<{ profiles: FamilyProfile[] }>('/profiles').then((res) => {
      const list = res.data?.profiles ?? [];
      setProfiles(list);
      let saved: string | null = null;
      try { saved = localStorage.getItem('jm_profile'); } catch { }
      const pick = list.find((p) => p.id === saved)?.id ?? list.find((p) => p.isDefault)?.id ?? list[0]?.id ?? null;
      setActiveProfile(pick);
      activeProfileRef.current = pick;
      if (pick) { try { localStorage.setItem('jm_profile', pick); } catch { } }
    });
    void api.get<{ artists: Array<{ id: string }> }>('/follows').then((res) => {
      setFollowedArtists(new Set((res.data?.artists ?? []).map((a) => a.id)));
    });
    void api.get<{ tracks: Track[] }>('/me/recommendations?limit=12').then((res) => {
      setRecommended(res.ok ? (res.data?.tracks ?? []) : []);
    });
  }, [token, loadPlaylists]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target as HTMLElement | null)?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'Space') {
        if (playerRef.current.current) { e.preventDefault(); playerRef.current.toggle(); }
      } else if (e.code === 'ArrowRight') {
        if (playerRef.current.current) { e.preventDefault(); playerRef.current.skipBy(10); }
      } else if (e.code === 'ArrowLeft') {
        if (playerRef.current.current) { e.preventDefault(); playerRef.current.skipBy(-10); }
      } else if (e.key === 'n' || e.key === 'N') {
        if (playerRef.current.current) { e.preventDefault(); playerRef.current.next(); }
      } else if (e.key === 'p' || e.key === 'P') {
        if (playerRef.current.current) { e.preventDefault(); playerRef.current.prev(); }
      } else if (e.key === 'l' || e.key === 'L') {
        if (playerRef.current.current) { e.preventDefault(); setShowLyrics((v) => !v); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    void api.get<{ announcement?: { text: string; level: 'info' | 'warning' } | null }>('/config').then((res) => {
      if (res.ok && res.data?.announcement?.text) {
        setAnnouncement(res.data.announcement);
      }
    });
  }, []);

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

  // Another surface (the /profile page) may switch the family profile. It
  // writes localStorage and fires this event, so the header select and the
  // hearts follow without a full reload — which was the old behaviour.
  useEffect(() => {
    const sync = () => {
      let saved: string | null = null;
      try { saved = localStorage.getItem('jm_profile'); } catch { /* storage blocked */ }
      if (!saved || saved === activeProfileRef.current) return;
      activeProfileRef.current = saved;
      // The likes effect above depends on this, so it reloads by itself.
      setActiveProfile(saved);
    };
    window.addEventListener('jm-profile-changed', sync);
    return () => window.removeEventListener('jm-profile-changed', sync);
  }, []);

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

  // Lyrics follow whatever the shared player is playing, wherever it was started.
  // Declared before `playFrom` so the callback can reset them without a TDZ read.
  const currentId = current?.id;
  const { lyrics, setLyrics, parsedLyrics } = useLyrics(currentId ?? null);

  /** Start a track in the context of the list it was clicked in. */
  const playFrom = useCallback((list: Track[], track: Track) => {
    setLyrics(null);
    setMsg('');
    playerRef.current.playTrack(track, list);
  }, [setLyrics]);

  const play = useCallback((track: Track) => playFrom(tracks, track), [playFrom, tracks]);

  /** Switch the active family profile and remember it for the next visit. */
  const pickProfile = useCallback((id: string) => {
    setActiveProfile(id);
    activeProfileRef.current = id;
    try { localStorage.setItem('jm_profile', id); } catch { }
    // Same event the /profile page fires, so both stay in step.
    window.dispatchEvent(new Event('jm-profile-changed'));
    setMsg(trRef.current('profileSwitched', { name: profiles.find((p) => p.id === id)?.name ?? '' }));
  }, [profiles]);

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
  const { sleepMinutes, setSleepMinutes, sleepLeft } = useSleepTimer(() => {
    playerRef.current.pause();
    setMsg(trRef.current('sleepStopped'));
  });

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
        // A focused button/link already activates on Space, and a dialog owns its
        // own keys — handling it here would toggle playback a second time.
        const active = document.activeElement as HTMLElement | null;
        const owned = (node: HTMLElement | null) =>
          !!node?.closest('button, a, [role="button"], [role="dialog"], dialog, [contenteditable="true"]');
        if (owned(el) || owned(active)) return;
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
    const payload = Object.fromEntries(form) as Record<string, string>;
    const res = await api.post<{ token: string; user: { displayName: string; role: string } }>(
      `/auth/${path}`,
      payload,
    );
    if (path === 'login' && res.status === 401 && (res.body as { totpRequired?: boolean } | null)?.totpRequired) {
      setTotpPending({ email: payload.email ?? '', password: payload.password ?? '' });
      setMsg(res.error ?? '');
      return;
    }
    if (!res.ok || !res.data) { setMsg(res.error ?? trRef.current('msgGenericError')); return; }
    storageSet('jm_token', res.data.token);
    setToken(res.data.token);
    setMe(res.data.user);
    setTotpPending(null);
    setMsg('');
    // The global player picks up the token and resumes the synced session.
    window.dispatchEvent(new Event('jm-auth-changed'));
  }

  /** Second step of a 2FA login: the password was already verified. */
  async function submitTotp(form: FormData) {
    if (!totpPending) return;
    const res = await api.post<{ token: string; user: { displayName: string; role: string } }>('/auth/login', {
      email: totpPending.email,
      password: totpPending.password,
      totpCode: String(form.get('totpCode') ?? ''),
    });
    if (!res.ok || !res.data) { setMsg(res.error ?? trRef.current('msgGenericError')); return; }
    storageSet('jm_token', res.data.token);
    setToken(res.data.token);
    setMe(res.data.user);
    setTotpPending(null);
    setMsg('');
    window.dispatchEvent(new Event('jm-auth-changed'));
  }

  const logout = () => {
    // The client adds the bearer token itself, so the call must be started
    // before the token leaves storage; the response is not worth waiting on.
    if (storageGet('jm_token')) void api.post('/auth/logout');
    storageRemove('jm_token');
    setToken(null); setMe(null); setPlaylists([]);
    window.dispatchEvent(new Event('jm-auth-changed'));
  };

  /* ── render ── */
  const heroTrack = current ?? rails?.featured?.[0] ?? tracks[0] ?? null;

  return (
    <main id="main" className="jm-shell">
      <aside className="jm-sidebar jm-liquid-glass jm-desktop-only" aria-label="ناوبری اصلی">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {branding.logoDarkUrl && (
            <Image
              src={branding.logoDarkUrl}
              alt=""
              width={34}
              height={34}
              unoptimized
              style={{ borderRadius: 10, objectFit: 'cover', flexShrink: 0 }}
            />
          )}
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 16, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {branding.brandName || tr('appName')}
            </div>
            <div style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 600 }}>● استودیو پخش زنده</div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event('jm-command-open'))}
          style={{
            ...btnGhost,
            width: '100%',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '9px 12px',
            borderRadius: 12,
          }}
        >
          <span>🔍 {tr('search')}</span>
          <span style={{ color: 'var(--muted)', fontSize: 11 }}>{tr('commandHint')}</span>
        </button>

        <nav className="jm-nav-list">
          <a href="#hero-showcase" className="jm-nav-item">🏠 خانه</a>
          <a href="#live-radio" className="jm-nav-item">📻 رادیو ۲۴ ساعته</a>
          <a href="#ai-mix" className="jm-nav-item">✨ میکس هوشمند</a>
          <Link href="/archive" className="jm-nav-item">🎵 آرشیو موسیقی</Link>
          <Link href="/albums" className="jm-nav-item">💿 آلبوم‌ها</Link>
          <Link href="/podcasts" className="jm-nav-item">🎙️ {tr('navPodcasts')}</Link>
          <Link href="/karaoke" className="jm-nav-item">🎤 {tr('navKaraoke')}</Link>
          <Link href="/room" className="jm-nav-item">🎧 {tr('room')}</Link>
          <Link href="/feed" className="jm-nav-item">🌐 {tr('feedTitle')}</Link>
          <Link href="/wrapped" className="jm-nav-item">📊 {tr('wrapped')}</Link>
          <Link href="/profile" className="jm-nav-item">👤 {tr('profile')}</Link>
          {me && me.role && ['superadmin', 'editor', 'moderator', 'viewer'].includes(me.role) && (
            <>
              <Link href="/admin" className="jm-nav-item" style={{ color: 'var(--accent)' }}>⚙️ {tr('admin')}</Link>
              <Link href="/admin/sources" className="jm-nav-item">🕷️ خزنده‌ها و تلگرام</Link>
            </>
          )}
        </nav>

        {current && (
          <div style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 12, display: 'flex', gap: 10, alignItems: 'center' }}>
            <Image src={current.coverUrl ?? '/icon.svg'} alt="" width={40} height={40} unoptimized style={{ borderRadius: 8, objectFit: 'cover', flexShrink: 0 }} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{current.title}</div>
              <div style={{ fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{current.artistName}</div>
            </div>
          </div>
        )}
        <WebThemePicker />
        <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 10, fontSize: 11, color: 'var(--muted)', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
          <span>Space پخش</span>
          <span>◀ ▶ ±10s</span>
          <span>N/P بعدی</span>
          <span>L متن</span>
        </div>
      </aside>

      <div style={{ minWidth: 0 }}>
        <header style={header} className="jm-home-header">
          <div className="jm-mobile-only" style={{ alignItems: 'center', gap: 10, minWidth: 0 }}>
            {branding.logoDarkUrl && (
              <Image
                src={branding.logoDarkUrl}
                alt=""
                width={30}
                height={30}
                unoptimized
                style={{ borderRadius: 8, objectFit: 'cover', flexShrink: 0 }}
              />
            )}
            <div style={{ minWidth: 0 }}>
              <h1 style={logo} className="jm-home-logo">{branding.brandName || tr('appName')}</h1>
            </div>
          </div>

          <div className="jm-desktop-only" style={{ minWidth: 0 }}>
            <h1 style={{ ...logo, fontSize: 22 }} className="jm-home-logo">
              {locale === 'fa' ? 'استودیو و پخش زنده موسیقی' : (branding.brandName || tr('appName'))}
            </h1>
            {branding.heroSubtitle && (
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{branding.heroSubtitle}</div>
            )}
          </div>

          {/* Clean App Bar on mobile (<=768px): search, pins, and overflow menu */}
          <div className="jm-mobile-only" style={{ gap: 8, alignItems: 'center', flexShrink: 0 }}>
            <button
              onClick={() => window.dispatchEvent(new Event('jm-command-open'))}
              style={btnGhost}
              aria-label={tr('search')}
            >🔍</button>
            <button
              onClick={() => setShowPins((v) => !v)}
              aria-expanded={showPins}
              style={btnGhost}
              aria-label={tr('pins')}
            >📌</button>
            <button
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-expanded={mobileMenuOpen}
              style={btnGhost}
              aria-label="منو"
            >{mobileMenuOpen ? '✕' : '☰'}</button>
          </div>

          {/* Streamlined Desktop Top Bar (>768px) */}
          <div className="jm-desktop-only" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button onClick={() => setShowPins((v) => !v)} aria-expanded={showPins} style={btnGhost}>📌 {tr('pins')}</button>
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
            <button
              type="button"
              style={btnGhost}
              title="تغییر تم (تاریک / OLED / روشن)"
              onClick={() => {
                const el = document.documentElement;
                const cur = el.getAttribute('data-theme') || 'dark';
                const next = cur === 'dark' ? 'oled' : cur === 'oled' ? 'light' : 'dark';
                if (next === 'dark') el.removeAttribute('data-theme');
                else el.setAttribute('data-theme', next);
                try { localStorage.setItem('jm_web_mode', next); } catch { /* ignore */ }
              }}
            >
              🌓 تم
            </button>
            {me ? (
              <>
                <span style={{ color: 'var(--muted)', fontSize: 13 }}>{me.displayName}</span>
                <button onClick={logout} style={btnGhost}>{tr('logout')}</button>
              </>
            ) : (
              <span style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('guest')}</span>
            )}
          </div>
        </header>

        <section id="hero-showcase" className="jm-hero jm-liquid-glass" style={current ? accentVars(coverAccent) : undefined}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 18, minWidth: 0, flex: '1 1 320px' }}>
            {heroTrack ? (
              <Image
                src={heroTrack.coverUrl ?? '/icon.svg'}
                alt=""
                width={96}
                height={96}
                unoptimized
                style={{ borderRadius: 16, objectFit: 'cover', boxShadow: '0 14px 36px rgba(0,0,0,0.45)', flexShrink: 0 }}
              />
            ) : null}
            <div style={{ minWidth: 0 }}>
              <span className="jm-hero-badge">
                {current ? (playing ? '● در حال پخش زنده' : '⏸ آماده پخش') : '✨ ویژه امروز جامیو موزیک'}
              </span>
              <h2 style={{ margin: '8px 0 4px', fontSize: 22, fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {heroTrack ? heroTrack.title : (branding.brandName || tr('appName'))}
              </h2>
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13.5 }}>
                {heroTrack ? heroTrack.artistName : (branding.heroSubtitle || tr('appTagline'))}
              </p>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            {heroTrack && (
              <button
                type="button"
                style={{ ...btn, padding: '10px 20px', borderRadius: 999 }}
                onClick={() => {
                  if (current?.id === heroTrack.id) toggle();
                  else void play(heroTrack as Track);
                }}
              >
                {current?.id === heroTrack.id && playing ? `⏸ ${tr('pause')}` : `▶ ${tr('play')}`}
              </button>
            )}
            {tracks.length > 1 && (
              <button
                type="button"
                style={{ ...btnGhost, padding: '10px 16px', borderRadius: 999 }}
                onClick={() => {
                  const shuffled = [...tracks].sort(() => Math.random() - 0.5);
                  player.playQueue(shuffled, 0);
                }}
              >
                🔀 پخش تصادفی
              </button>
            )}
            <a href="#live-radio" style={{ ...btnGhost, textDecoration: 'none', borderRadius: 999, padding: '9px 16px' }}>
              📻 رادیو ۲۴/۷
            </a>
            <a href="#ai-mix" style={{ ...btnGhost, textDecoration: 'none', borderRadius: 999, padding: '9px 16px' }}>
              ✨ میکس هوشمند
            </a>
          </div>
        </section>

        {mobileMenuOpen && (
          <nav
            className="jm-mobile-only"
            aria-label="منوی موبایل"
            style={{
              ...card,
              flexDirection: 'column',
              gap: 10,
              marginBottom: 14,
              padding: 14,
            }}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {me && me.role && ['superadmin', 'editor', 'moderator', 'viewer'].includes(me.role) && (
                <Link href="/admin" style={btnGhost}>{tr('admin')}</Link>
              )}
              <Link href="/feed" style={btnGhost}>{tr('feedTitle')}</Link>
              <Link href="/podcasts" style={btnGhost}>{tr('navPodcasts')}</Link>
              <Link href="/karaoke" style={btnGhost}>{tr('navKaraoke')}</Link>
              <Link href="/wrapped" style={btnGhost}>{tr('wrapped')}</Link>
              <Link href="/car" style={btnGhost}>🚘 حالت خودرو</Link>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', borderTop: '1px solid var(--border)', paddingTop: 10 }}>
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
            <button
              type="button"
              style={btnGhost}
              title="تغییر تم (تاریک / OLED / روشن)"
              onClick={() => {
                const el = document.documentElement;
                const cur = el.getAttribute('data-theme') || 'dark';
                const next = cur === 'dark' ? 'oled' : cur === 'oled' ? 'light' : 'dark';
                if (next === 'dark') el.removeAttribute('data-theme');
                else el.setAttribute('data-theme', next);
                try { localStorage.setItem('jm_web_mode', next); } catch { /* ignore */ }
              }}
            >
              🌓 تم
            </button>
              {me ? (
                <button onClick={logout} style={btnGhost}>{tr('logout')} ({me.displayName})</button>
              ) : (
                <span style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('guest')}</span>
              )}
            </div>
          </nav>
        )}

        {announcement && !annDismissed && (
          <div
            role="status"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              padding: '10px 16px',
              marginBottom: 16,
              borderRadius: 10,
              border: `1px solid ${announcement.level === 'warning' ? 'var(--warning)' : 'var(--accent)'}`,
              background: announcement.level === 'warning' ? 'rgba(232, 163, 61, 0.12)' : 'rgba(29, 185, 163, 0.12)',
              fontSize: 13,
            }}
          >
            <span>{announcement.level === 'warning' ? '⚠️ ' : '📢 '}{announcement.text}</span>
            <button
              type="button"
              onClick={() => setAnnDismissed(true)}
              style={{ ...btnGhost, padding: '2px 8px', fontSize: 12 }}
              aria-label={tr('close')}
            >
              ✕
            </button>
          </div>
        )}

        {!me && (
          <section style={card} aria-labelledby="auth-heading">
            <h2 id="auth-heading" style={h2}>
              {totpPending ? tr('totpLoginTitle') : `${tr('login')} / ${tr('register')}`}
            </h2>
            {totpPending ? (
              <form
                onSubmit={(e) => { e.preventDefault(); void submitTotp(new FormData(e.currentTarget)); }}
                style={formGrid}
              >
                <p style={{ margin: 0, fontSize: 13, opacity: 0.8 }}>{tr('totpLoginHint')}</p>
                <input
                  name="totpCode"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]*"
                  maxLength={8}
                  required
                  autoFocus
                  placeholder={tr('totpLoginCode')}
                  aria-label={tr('totpLoginCode')}
                  style={input}
                />
                <button style={btn}>{tr('confirmAction')}</button>
                <button
                  type="button"
                  style={btnGhost}
                  onClick={() => { setTotpPending(null); setMsg(''); }}
                >{tr('totpLoginBack')}</button>
              </form>
            ) : (
            <div className="jm-cols-2">
              {/* `method="post"` is load-bearing: without it a click before
                  hydration submits the form natively and puts the password in
                  the URL (and in history) instead of React's handler. */}
              <form method="post" onSubmit={(e) => { e.preventDefault(); auth('login', new FormData(e.currentTarget)); }} style={formGrid}>
                <b>{tr('login')}</b>
                <input name="email" type="email" autoComplete="email" placeholder={tr('email')} aria-label={tr('email')} required style={input} />
                <input name="password" type="password" autoComplete="current-password" placeholder={tr('password')} aria-label={tr('password')} required style={input} />
                <button style={btn}>{tr('login')}</button>
              </form>
              <form method="post" onSubmit={(e) => { e.preventDefault(); auth('register', new FormData(e.currentTarget)); }} style={formGrid}>
                <b>{tr('register')}</b>
                <input name="displayName" autoComplete="nickname" placeholder={tr('displayName')} aria-label={tr('displayName')} required style={input} />
                <input name="email" type="email" autoComplete="email" placeholder={tr('email')} aria-label={tr('email')} required style={input} />
                <input name="password" type="password" autoComplete="new-password" placeholder={tr('password')} aria-label={tr('password')} required style={input} />
                <button style={btn}>{tr('register')}</button>
              </form>
            </div>
            )}
            {oauthEnabled && (
              <div style={{ marginTop: 14, textAlign: 'center' }}>
                {/* Real GET /api/v1/auth/oauth/github — the server redirects to
                  GitHub; a plain anchor lets the browser follow that redirect. */}
                <a
                  href={`${API}/api/v1/auth/oauth/github`}
                  style={{ ...btnGhost, display: 'inline-block', textDecoration: 'none' }}
                >
                  {locale === 'en' ? 'Continue with GitHub' : 'با GitHub ادامه دهید'}
                </a>
              </div>
            )}
          </section>
        )}

        {(msg || player.error || player.notice) && (
          <p style={msgStyle} role="status" aria-live="polite">{msg || player.error || player.notice}</p>
        )}

        {current && (
          <div className="jm-nowplaying jm-liquid-glass" style={{ ...nowPlaying, ...accentVars(coverAccent), accentColor: 'var(--jm-cover-accent, var(--accent))' }} role="region" aria-label={tr('nowPlaying')}>
            {/* Cover hosts are arbitrary; `unoptimized` keeps the original URL. */}
            <Image src={current.coverUrl ?? '/icon.svg'} alt="" width={56} height={56} unoptimized loading="lazy" style={{ borderRadius: 8, objectFit: 'cover', background: 'var(--border)' }} />
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{current.title}</div>
              <div style={{ color: 'var(--muted)', fontSize: 13 }}>{current.artistName}</div>
              <SeekRange trackId={current.id} max={current.duration || 100} label={tr('seekPosition')} height={30} style={{ width: '100%', marginTop: 6 }} />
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
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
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
                  {/* Adaptive bitrate picked a rung on its own — a whisper, not a
                    dialog. Pinning a tier replaces it immediately. */}
                  {player.adaptiveQuality && (
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>{tr('adaptiveQuality')}</span>
                  )}
                </span>
              )}
              <button onClick={() => player.setShuffle(!shuffle)} aria-pressed={shuffle} style={shuffle ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>{tr('shuffleAction')}</button>
              <button onClick={() => player.setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')} style={repeat !== 'off' ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>
                {repeat === 'one' ? tr('repeatOne') : repeat === 'all' ? tr('repeatAll') : tr('repeatAction')}
              </button>
              <button onClick={() => setQueueOpen((v) => !v)} aria-expanded={queueOpen} style={queueOpen ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}>{tr('queueAction')}</button>
              <button onClick={() => setPinsOpen((v) => !v)} aria-expanded={pinsOpen} style={pinsOpen ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}>{tr('pinsAction')}</button>
              {/* `download` is ignored cross-origin; `?download=1` makes the API
                answer with Content-Disposition: attachment, which really saves. */}
              <a href={downloadUrl(current.id, chosenTier)} style={btnGhost}>{tr('download')}</a>
              <button onClick={() => current && pinOffline(current)} style={btnGhost}>{tr('offlineAction')}</button>
              <button onClick={() => setShowLyrics((v) => !v)} aria-expanded={showLyrics} style={showLyrics ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}>{tr('lyricsAction')}</button>
              <RadioButton track={current} style={btnGhost} />
              <button onClick={() => setSoundOpen((v) => !v)} aria-expanded={soundOpen} style={soundOpen ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}>{tr('sound')}</button>
              <button onClick={() => step(-1)} data-jm-action="prev" style={btnGhost} title={tr('previousTrack')} aria-label={tr('previousTrack')}>⏮ {tr('previous')}</button>
              <button onClick={() => skipBy(-15)} style={btnGhost} title={tr('skipBack15')} aria-label={tr('skipBack15')}>↺ {num(15)}</button>
              <button onClick={toggle} data-jm-action="play-pause" style={btn}>{playing ? tr('pause') : tr('play')}</button>
              <button onClick={() => skipBy(15)} style={btnGhost} title={tr('skipForward15')} aria-label={tr('skipForward15')}>{num(15)} ↻</button>
              <button onClick={() => step(1)} data-jm-action="next" style={btnGhost} title={tr('nextTrack')} aria-label={tr('nextTrack')}>{tr('next')} ⏭</button>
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
              <MiniPlayerButton />
              <button onClick={() => setShowNowPlaying(true)} style={btnGhost} title={tr('fullscreen')} aria-label={tr('fullscreen')}>⛶ {tr('fullscreen')}</button>
              {sleepMinutes > 0 && <span style={{ color: 'var(--muted)', fontSize: 12, alignSelf: 'center' }}><span dir="ltr">{formatDuration(sleepLeft, locale)}</span></span>}
            </div>
          </div>
        )}

        {soundOpen && <SoundPanel />}

        {current && showLyrics && (
          <LyricsSheet
            cues={parsedLyrics}
            raw={lyrics}
            onClose={() => setShowLyrics(false)}
          />
        )}

        {current && showNowPlaying && (
          <div ref={nowPlayingRef} style={{ ...card, ...accentVars(coverAccent), position: 'fixed', inset: 0, zIndex: 20, borderRadius: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: tvMode ? 22 : 16, padding: 24, background: tvMode ? 'radial-gradient(circle at 50% 30%, rgba(29,185,163,0.18), rgba(4,6,8,0.99) 70%)' : 'linear-gradient(180deg, rgba(4,6,8,.98), rgba(10,12,16,.98))' }}
            role="dialog" aria-modal="true" aria-label={tr('nowPlaying')}>
            <div style={{ position: 'absolute', top: 16, insetInlineEnd: 16, display: 'flex', gap: 8 }}>
              <button onClick={() => setTvMode((v) => !v)} style={tvMode ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>
                📺 {tvMode ? 'حالت عادی' : 'حالت TV'}
              </button>
              <button onClick={() => setShowNowPlaying(false)} style={btnGhost} autoFocus>
                ✕ {tr('close')}
              </button>
            </div>
            {/* Cover hosts are arbitrary; `unoptimized` keeps the original URL. */}
            <Image src={current.coverUrl ?? '/icon.svg'} alt="" width={tvMode ? 300 : 240} height={tvMode ? 300 : 240} unoptimized style={{ borderRadius: tvMode ? 24 : 16, objectFit: 'cover', background: 'var(--border)', boxShadow: '0 20px 60px rgba(0,0,0,.5)' }} />
            <div style={{ textAlign: 'center', maxWidth: 640 }}>
              <div style={{ fontSize: tvMode ? 32 : 24, fontWeight: 800, color: 'var(--jm-cover-accent, var(--accent))' }}>{current.title}</div>
              <div style={{ color: 'var(--muted)', fontSize: tvMode ? 18 : 15, marginTop: 4 }}>{current.artistName}</div>
            </div>
            <SeekRange trackId={current.id} max={current.duration || 100} label={tr('seekPosition')} height={34} style={{ width: 'min(640px, 90vw)' }} />
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button onClick={() => player.setShuffle(!shuffle)} aria-pressed={shuffle} style={shuffle ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>{tr('shuffleAction')}</button>
              <button onClick={() => step(-1)} data-jm-action="prev" style={btnGhost} aria-label={tr('previousTrack')}>⏮</button>
              <button onClick={() => skipBy(-15)} style={btnGhost} aria-label={tr('skipBack15')}>↺ {num(15)}</button>
              <button onClick={toggle} data-jm-action="play-pause" style={{ ...btn, fontSize: 18, padding: '12px 28px' }}>{playing ? tr('pause') : tr('play')}</button>
              <button onClick={() => skipBy(15)} style={btnGhost} aria-label={tr('skipForward15')}>{num(15)} ↻</button>
              <button onClick={() => step(1)} data-jm-action="next" style={btnGhost} aria-label={tr('nextTrack')}>⏭</button>
              <button onClick={() => player.setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')} style={repeat !== 'off' ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>
                {repeat === 'one' ? tr('repeatOne') : repeat === 'all' ? tr('repeatAll') : tr('repeatAction')}
              </button>
              <select aria-label={tr('speed')} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} style={{ ...btnGhost, padding: '6px 8px' }}>
                {[0.75, 1, 1.25, 1.5, 1.75, 2].map((s) => <option key={s} value={s}>{num(s)}×</option>)}
              </select>
            </div>
            {parsedLyrics.length > 0 && <ActiveLyricWindow cues={parsedLyrics} />}
          </div>
        )}

        {queueOpen && (
          <section aria-label={tr('queueTitle', { n: num(queueRows.length) })} style={{ ...card, position: 'fixed', insetInline: 16, bottom: current ? 150 : 16, zIndex: 9, maxHeight: '46vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <b>{tr('queueTitle', { n: num(queueRows.length) })}</b>
              <button style={btnGhost} onClick={() => setQueueOpen(false)}>{tr('close')}</button>
            </div>
            {queue.length > queueRows.length && (
              <p style={{ color: 'var(--muted)', fontSize: 11, margin: '0 0 6px' }}>
                {tr('queueTruncated', { shown: num(queueRows.length), total: num(queue.length) })}
              </p>
            )}
            {queueRows.map((track, i) => (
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
                <button style={{ ...btnGhost, padding: '2px 8px' }} title={tr('moveDown')} aria-label={tr('moveDown')} disabled={i === queueRows.length - 1} onClick={() => moveInQueue(track.id, 1)}>↓</button>
                <button style={{ ...btnGhost, padding: '2px 8px' }} title={tr('removeFromQueue')} aria-label={tr('removeFromQueue')} onClick={() => removeFromQueue(track.id)}>✕</button>
              </div>
            ))}
            {queue.length === 0 && <span style={{ color: 'var(--muted)' }}>{tr('queueEmpty')}</span>}
          </section>
        )}

        <div id="ai-mix">
          <AiMixStudio
            token={token}
            onPlayTracks={(trackList, start) => playFrom(trackList, start ?? trackList[0])}
            currentTrack={current}
          />
        </div>

        <div id="live-radio">
          <LiveRadioStrip onPlayQueue={(list, idx) => { const target = list[idx] ?? list[0]; if (target) void playFrom(list, target); }} />
        </div>

        <div id="discover-shelves">
          <DiscoverShelves onPlay={(track) => play(track)} />
        </div>

        {recommended.length > 0 && (
          <section style={card}>
            <h2 style={h2}>{tr('recommendedForYou')}</h2>
            <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
              {recommended.map((track) => <TrackCard key={track.id} track={track} onPlay={play} />)}
            </div>
          </section>
        )}

        {rails && rails.featured.length > 0 && (
          <section style={card}>
            <h2 style={h2}>{tr('editorsPick')}</h2>
            <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
              {rails.featured.map((track) => <TrackCard key={track.id} track={track} onPlay={play} />)}
            </div>
          </section>
        )}

        {rails && rails.weeklyTop.length > 0 && (
          <section style={card}>
            <h2 style={h2}>{tr('weeklyTop')}</h2>
            <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
              {rails.weeklyTop.map((track) => <TrackCard key={track.id} track={track} onPlay={play} />)}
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
              {p.items.filter((it) => it.track).map((it) => <TrackCard key={it.track.id} track={it.track} onPlay={play} />)}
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

        {tracks.length === 0 && !loading && !tracksFailed && (
          <section style={card} aria-labelledby="jm-empty-library">
            <h2 id="jm-empty-library" style={h2}>{tr('emptyLibraryTitle')}</h2>
            <p style={{ color: 'var(--muted)', fontSize: 13, marginTop: 0 }}>
              {tr('emptyLibraryHint')}{' '}
              {me && <Link href="/admin/tracks" style={{ color: 'var(--accent)' }}>{tr('admin')} →</Link>}
            </p>
          </section>
        )}

        <form onSubmit={(e) => { e.preventDefault(); loadTracks(query); }} style={{ display: 'flex', gap: 8, margin: '24px 0' }} role="search">
          <SearchBox
            value={query}
            onChange={setQuery}
            onSearch={(q) => loadTracks(q)}
            onPick={(track, list) => playFrom(list, track)}
          />
          {/* Persian speech input; reuses the page's status line for failures. */}
          <VoiceSearchButton
            onTranscript={(text) => { setQuery(text); void loadTracks(text); }}
            onError={setMsg}
          />
          <button style={btn}>{tr('search')}</button>
          {query && (
            <button type="button" onClick={() => { setQuery(''); void loadTracks(''); }} style={btnGhost} aria-label={tr('clearSearch')}>
              ✕ {tr('clearSearch')}
            </button>
          )}
        </form>

        {me && (
          <section style={card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={h2}>{tr('myPlaylists', { n: num(playlists.length) })}</h2>
              <form onSubmit={async (e) => {
                e.preventDefault();
                const title = new FormData(e.currentTarget).get('title') as string;
                if (!title?.trim()) return;
                const res = await api.post('/playlists', { title });
                if (!res.ok) {
                  setMsg(res.error ?? trRef.current('msgGenericError'));
                  return;
                }
                (e.target as HTMLFormElement).reset();
                setMsg(trRef.current('playlistCreated'));
                void loadPlaylists();
              }} style={{ display: 'flex', gap: 8 }}>
                <input name="title" placeholder={tr('createPlaylist')} aria-label={tr('createPlaylist')} style={{ ...input, padding: '6px 10px' }} />
                <button style={btn}>{tr('createAction')}</button>
              </form>
              {/* Joining with an invite code existed in the API but had no door on
                the main surface — it lives beside "new playlist". */}
              <form onSubmit={async (e) => {
                e.preventDefault();
                const formEl = e.currentTarget;
                const code = String(new FormData(formEl).get('code') ?? '').trim();
                if (!code) return;
                const res = await api.post<{ playlist: { id: string; title: string }; role: string }>('/playlists/join', { code });
                if (!res.ok) { setMsg(res.error ?? trRef.current('collabJoinError')); return; }
                formEl.reset();
                setMsg(trRef.current('collabJoinSuccess', { title: res.data?.playlist.title ?? '' }));
                loadPlaylists();
              }} style={{ display: 'flex', gap: 8 }}>
                <input name="code" placeholder={tr('collabJoinPlaceholder')} aria-label={tr('collabJoinTitle')} autoComplete="off" style={{ ...input, padding: '6px 10px' }} />
                <button style={btnGhost}>{tr('collabJoinAction')}</button>
              </form>
              <form onSubmit={async (e) => {
                e.preventDefault();
                const formEl = e.currentTarget;
                const url = String(new FormData(formEl).get('url') ?? '').trim();
                if (!url || importingPlaylist) return;
                setImportingPlaylist(true);
                setMsg('در حال وارد کردن پلی‌لیست (بدون ذخیره روی سرور)...');
                const res = await api.post<{ ok: boolean; playlist?: { id: string; title: string }; importedCount?: number }>('/discover/import-user-playlist', { url });
                setImportingPlaylist(false);
                if (!res.ok) { setMsg(res.error ?? 'خطا در وارد کردن پلی‌لیست'); return; }
                formEl.reset();
                setMsg(`پلی‌لیست «${res.data?.playlist?.title ?? ''}» با ${num(res.data?.importedCount ?? 0)} قطعه اضافه شد`);
                void loadPlaylists();
              }} style={{ display: 'flex', gap: 8 }}>
                <input name="url" placeholder="لینک پلی‌لیست Spotify / YouTube..." aria-label="وارد کردن پلی‌لیست از لینک" style={{ ...input, padding: '6px 10px' }} />
                <button style={btnGhost} disabled={importingPlaylist}>{importingPlaylist ? '...' : '📥 ایمپورت'}</button>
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
                {/* Cover hosts are arbitrary; `unoptimized` keeps the original URL. */}
                <Image src={track.coverUrl ?? '/icon.svg'} alt="" width={40} height={40} unoptimized loading="lazy" style={{ borderRadius: 6, objectFit: 'cover', background: 'var(--border)' }} />
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                  <button onClick={() => play(track)} style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', textAlign: 'start', fontFamily: 'inherit', fontWeight: 600, padding: 0, maxWidth: '100%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{track.title}</button>
                  <span style={{ color: 'var(--muted)', fontSize: 13 }}>
                    {track.artistId ? <Link href={`/artist/${track.artistId}`} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>{track.artistName}</Link> : track.artistName}
                    {' · '}{num(track.qualityBitrate)} kbps{track.duration > 0 ? <> · <span dir="ltr">{formatDuration(track.duration, locale)}</span></> : ''}
                  </span>
                </div>
                <button title={tr('pinOfflineTitle')} aria-label={tr('pinOfflineTitle')} aria-pressed={isPinned(track)} style={isPinned(track) ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}
                  onClick={() => (isPinned(track) ? unpin(pinUrl(track)) : pinOffline(track))}>📌</button>
                <RadioButton track={track} style={btnGhost} />
                <TrackQueueMenu track={track} />
                <PulseHeart
                  liked={likedIds.has(track.id)}
                  label={likedIds.has(track.id) ? tr('unlikeTitle') : tr('likeTitle')}
                  locale={locale}
                  showCount={false}
                  size={28}
                  onChange={() => void toggleLike(track)}
                />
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
            {tracks.length === 0 && !loading && !tracksFailed && <li style={{ color: 'var(--muted)', padding: 12 }}>{tr('noResults')}</li>}
            {tracksFailed && !loading && <li role="alert" style={{ color: 'var(--muted)', padding: 12 }}>{tr('errLoad')}</li>}
            {tracks.length === 0 && suggestion && (
              <li style={{ padding: '0 12px 12px' }}>
                <button style={btnGhost} onClick={() => { setQuery(suggestion); void loadTracks(suggestion); }}>
                  {tr('didYouMean', { title: suggestion })}
                </button>
              </li>
            )}
          </ul>
        </section>
      </div>
    </main>
  );
}

/* ── playhead leaves ──────────────────────────────────────────────────────
 * Everything below subscribes to the playhead separately: a progress bar or a
 * highlighted lyric line must not drag the 800-line page into a 4×/second
 * re-render. They share the page's card/btn style tokens above.
 */

/** The seek bar for the now-playing card and the fullscreen dialog. */
function SeekRange({ trackId, max, label, height = 30, style }: {
  trackId: string;
  max: number;
  label: string;
  height?: number;
  style?: React.CSSProperties;
}) {
  return <WaveformSeekBar trackId={trackId} max={max} label={label} height={height} style={style} />;
}

/** Synced lyrics, full screen: the active line follows the playhead. */
function LyricsSheet({ cues, raw, onClose }: { cues: LrcLine[]; raw: string | null; onClose: () => void }) {
  const { t: tr } = useLocale();
  const position = usePlayerPosition();
  const dialogRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLDivElement>(null);
  useDialog(dialogRef, true, onClose);
  const activeLine = activeLrcIndex(cues, position);

  useEffect(() => {
    if (!activeRef.current || !boxRef.current) return;
    const box = boxRef.current;
    const line = activeRef.current;
    box.scrollTo({ top: line.offsetTop - box.clientHeight / 2 + line.clientHeight / 2, behavior: 'smooth' });
  }, [activeLine]);

  return (
    <div
      ref={dialogRef}
      style={{ ...card, position: 'fixed', insetInline: 0, insetBlock: 0, zIndex: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(4,6,8,.92)', borderRadius: 0 }}
      role="dialog"
      aria-modal="true"
      aria-label={tr('lyricsAction')}
      onClick={onClose}
    >
      <button onClick={onClose} style={{ ...btnGhost, position: 'absolute', top: 16, insetInlineEnd: 16 }} autoFocus>
        ✕ {tr('close')}
      </button>
      <div
        ref={boxRef}
        style={{ maxWidth: 640, maxHeight: '70vh', overflowY: 'auto', padding: '48px 24px', textAlign: 'center' }}
        onClick={(e) => e.stopPropagation()}
      >
        {cues.length > 0
          ? cues.map((line, i) => (
            <div
              key={i}
              ref={i === activeLine ? activeRef : undefined}
              // `dir="auto"` lets the browser decide per line instead of this
              // page guessing the language from a code-point range.
              dir="auto"
              style={{
                fontSize: i === activeLine ? 24 : 17,
                fontWeight: i === activeLine ? 800 : 400,
                color: i === activeLine ? 'var(--accent)' : 'var(--muted)',
                padding: '8px 0',
                transition: 'all .25s ease',
              }}
            >
              {i === activeLine && line.words?.length
                ? line.words.map((word, wi) => (
                  <span
                    key={wi}
                    style={{
                      marginInlineEnd: '0.25em',
                      color: wi === activeLrcWord(line, position) ? 'var(--accent)' : 'inherit',
                      borderBottom: wi === activeLrcWord(line, position) ? '2px solid currentColor' : 'none',
                    }}
                  >{word.text}</span>
                ))
                : (line.text || '♪')}
            </div>
          ))
          : <p style={{ color: 'var(--muted)' }}>{raw ? raw.trim() : tr('lyricsMissing')}</p>}
      </div>
    </div>
  );
}

/** The three-line lyric preview inside the fullscreen dialog. */
function ActiveLyricWindow({ cues }: { cues: LrcLine[] }) {
  const position = usePlayerPosition();
  const activeLine = activeLrcIndex(cues, position);
  return (
    <div style={{ maxHeight: 132, overflowY: 'auto', textAlign: 'center', width: 'min(640px, 90vw)' }}>
      {[activeLine - 1, activeLine, activeLine + 1]
        .filter((i) => i >= 0 && i < cues.length)
        .map((i) => (
          <div
            key={i}
            dir="auto"
            style={{
              color: i === activeLine ? 'var(--accent)' : 'var(--muted)',
              fontWeight: i === activeLine ? 700 : 400,
              fontSize: i === activeLine ? 17 : 14,
              padding: '3px 0',
            }}
          >
            {cues[i].text || '♪'}
          </div>
        ))}
    </div>
  );
}

/* ── styles (tokens per docs/UI-UX.md) ── */
const header: React.CSSProperties = headerRow;
const logo: React.CSSProperties = { fontSize: 30, margin: 0 };
const h2: React.CSSProperties = sectionTitle;
const card: React.CSSProperties = surface;
const formGrid: React.CSSProperties = { display: 'grid', gap: 8 };
const input: React.CSSProperties = field;
const btn: React.CSSProperties = btnSolid;
const btnGhost: React.CSSProperties = btnGhostToken;
const msgStyle: React.CSSProperties = { ...surface, color: 'var(--accent)', padding: '8px 14px' };
const nowPlaying: React.CSSProperties = { position: 'fixed', insetInline: 16, bottom: 16, zIndex: 10, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 14, padding: 14, display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', boxShadow: '0 8px 30px rgba(0,0,0,.45)' };
const row: React.CSSProperties = { display: 'flex', gap: 12, alignItems: 'center', padding: '8px 10px', borderRadius: 10 };
const chipRow: React.CSSProperties = { listStyle: 'none', padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap' };
const chip: React.CSSProperties = chipToken;
