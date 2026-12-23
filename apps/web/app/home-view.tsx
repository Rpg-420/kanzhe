'use client';

/**
 * Kanzhe Radio player - Phase-1 single-surface client.
 * Real login → real catalogue → real playback (queue, next/prev, likes,
 * playlists, play-events). Everything hits the live API; nothing is mocked.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { activeLrcIndex, activeLrcWord, formatDuration, type Locale, type LrcLine, type Track } from '@jamiomusic/core';
import { btnSolid, btnGhost as btnGhostToken, chip as chipToken, field, headerRow, sectionTitle, surface } from '@jamiomusic/ui';
import { TrackCard } from './components/TrackCard';
import { AiMixStudio } from './components/AiMixStudio';
import { DiscoverShelves } from './components/DiscoverShelves';
import { SeekClock } from './components/SeekClock';
import { LiveRadioStrip } from './components/LiveRadioStrip';
import {
  EqualizerBars,
  IconCar,
  IconChart,
  IconClose,
  IconDisc,
  IconDots,
  IconDownload,
  IconExternal,
  IconForward15,
  IconBell,
  IconChevronDown,
  IconChevronUp,
  IconGlobe,
  IconGrip,
  IconHeadphones,
  IconHome,
  IconInfinity,
  IconList,
  IconLyrics,
  IconMaximize,
  IconMegaphone,
  IconMenu,
  IconMic,
  IconMoon,
  IconMusic,
  IconNext,
  IconPalette,
  IconPause,
  IconPin,
  IconPlay,
  IconPrev,
  IconRadio,
  IconRepeat,
  IconRepeatOne,
  IconRewind15,
  IconSave,
  IconSearch,
  IconSettings,
  IconShuffle,
  IconSliders,
  IconSparkles,
  IconStar,
  IconTv,
  IconUser,
} from './components/Icons';
import { useBranding } from './components/BrandingProvider';
import { MiniPlayerButton } from './components/MiniPlayerButton';
import { WebThemePicker, setWebThemeMode } from './components/WebThemePicker';
import { useLyrics, useSleepRemaining, useSleepTimer } from './player-hooks';
import { LocaleToggle, useLocale } from './i18n';
import { usePlayer, usePlayerPosition, type PlayerTrack } from './player';
import { WaveformSeekBar } from './waveform-seek';
import { SoundPanel } from './sound-panel';
import { SearchBox } from './search-box';
import { RadioButton } from './radio-button';
import { TrackQueueMenu } from './track-queue-menu';
import { VoiceSearchButton } from './voice-search';
import { accentVars, useCoverAccent } from './cover-color';
import { API, api, downloadUrl } from './api';
import { resolveTrackSource, routingOrDefault } from './media-routing';
import { useDialog } from './use-dialog';
import { storageGet, storageJson, storageRemove, storageSet } from './storage';
import { clearPrivateServiceWorkerCaches } from './sw-client';
import { PulseHeart } from './components/pulse-heart';
import { pinAudio, reconcileAudio, savedAudio } from './offline-audio';
import { createPkcePair, exchangeOAuthCode } from './oauth-pkce';

interface OfflinePin {
  id: string;
  title: string;
  /** The track's own stream URL, kept so routing changes recompute the same key. */
  streamUrl?: string;
  track?: PlayerTrack;
  /** Absolute URL - the exact key the service worker caches and <audio> requests. */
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
  /** Real size; `items` is a short preview (the route caps it). */
  trackCount?: number;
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
   * - but the header counts exactly what is on screen (it used to say the full
   * length while rendering 30 rows).
   */
  const queueRows = queue.slice(0, QUEUE_RENDER_LIMIT);
  /** The accent the now-playing panel takes from the cover art (null = theme accent). */
  const coverAccent = useCoverAccent(current?.coverUrl ?? null);

  const [token, setToken] = useState<string | null>(null);
  /** GitHub sign-in is opt-in: shown only when the server reports OAuth ready. */
  const [oauthProviders, setOauthProviders] = useState({ google: false, github: false, sms: false });
  /** Phone sign-in (IPPanel SMS codes): 'phone' asks for the number, 'code' spends the
   *  code, 'complete' finishes a brand-new account whose number was just verified. */
  const [phoneStage, setPhoneStage] = useState<'phone' | 'code' | 'complete' | null>(null);
  const [phoneNumber, setPhoneNumber] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [phoneTicket, setPhoneTicket] = useState('');
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [me, setMe] = useState<{ displayName: string; role: string } | null>(null);
  /**
   * Password accepted but the account has 2FA on: the pending credentials are
   * held in memory only (never storage) so the second step can finish the login.
   */
  const [totpPending, setTotpPending] = useState<{ email: string; password: string } | null>(null);
  // Login lives in a dialog opened from the header (and from the hero chip), not
  // as a permanent pair of forms in the middle of the page.
  const [authOpen, setAuthOpen] = useState(false);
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
  /** The bar can be dismissed; it comes back on the next track. */
  const [barHidden, setBarHidden] = useState(false);
  useEffect(() => { setBarHidden(false); }, [current?.id]);
  const [tvMode, setTvMode] = useState(false);
  /** Overflow menu on the bar: everything that is not transport lives there. */
  const [moreOpen, setMoreOpen] = useState(false);
  /** The fullscreen player's side panel shows lyrics or the queue. */
  const [fsTab, setFsTab] = useState<'lyrics' | 'queue'>('lyrics');
  const [importingPlaylist, setImportingPlaylist] = useState(false);
  const [variants, setVariants] = useState<StreamVariant[]>([]);
  const [chosenTier, setChosenTier] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<FamilyProfile[]>([]);
  const [activeProfile, setActiveProfile] = useState<string | null>(null);
  /** Real like/follow state - the old buttons fired a POST and always said "done". */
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
  /** Login/2FA dialog: focus trap, Escape and focus return. */
  const authRef = useRef<HTMLDivElement>(null);
  const closeAuth = useCallback(() => {
    setAuthOpen(false);
    setTotpPending(null);
    setPhoneStage(null);
    setPhoneCode('');
    setMsg('');
  }, []);
  // The dialog only offers what the server can actually do: SMS sign-in stays
  // hidden until the deployment fills IPPANEL_* (the API reports `sms: true`).
  useEffect(() => {
    void api.get<{ google?: boolean; github?: boolean; sms?: boolean }>('/auth/providers').then((res) => {
      if (!res.ok || !res.data) return;
      setOauthProviders({
        google: Boolean(res.data.google),
        github: Boolean(res.data.github),
        sms: Boolean(res.data.sms),
      });
    });
  }, []);
  useDialog(authRef, Boolean(!me && (authOpen || totpPending)), closeAuth);

  const tracksRequest = useRef(0);
  const loadTracks = useCallback(async (q = '') => {
    const request = ++tracksRequest.current;
    setLoading(true);
    setTracksFailed(false);
    try {
      const res = await api.get<{ tracks: Track[]; suggestion?: string }>('/tracks', q ? { q } : undefined);
      if (request !== tracksRequest.current) return;
      if (!res.ok) {
        setTracks([]);
        setSuggestion(null);
        setTracksFailed(true);
        return;
      }
      setTracks(res.data?.tracks ?? []);
      setSuggestion(res.data?.suggestion ?? null);
    } catch {
      if (request === tracksRequest.current) {
        setTracks([]);
        setSuggestion(null);
        setTracksFailed(true);
      }
    } finally {
      if (request === tracksRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const onCatalogue = () => { void loadTracks(query); };
    window.addEventListener('jm-catalogue-changed', onCatalogue);
    return () => window.removeEventListener('jm-catalogue-changed', onCatalogue);
  }, [loadTracks, query]);

  const loadPlaylists = useCallback(async () => {
    if (!token) return;
    const res = await api.get<{ playlists: Array<{ id: string; title: string }> }>('/playlists');
    if (res.ok) setPlaylists(res.data?.playlists ?? []);
  }, [token]);

  useEffect(() => {
    const saved = storageGet('jm_token');
    if (saved) setToken(saved);
    // A pin is keyed by the exact URL <audio> requests and the worker caches -
    // the proxy path for that track. Entries from before the proxy have no track
    // id to rebuild it from, so they are dropped rather than left unclosable.
    const stored: unknown = storageJson<unknown>('jm_pins', []);
    const migrated: OfflinePin[] = (Array.isArray(stored) ? stored : []).flatMap((raw): OfflinePin[] => {
      const pin = raw as Partial<OfflinePin> | null;
      if (!pin?.id) return [];
      const streamUrl = typeof pin.streamUrl === 'string' ? pin.streamUrl : undefined;
      const id = String(pin.id);
      return [{
        id,
        title: String(pin.title ?? ''),
        streamUrl, track: pin.track,
        url: pin.url || resolveTrackSource({ id, streamUrl }, routingOrDefault(), API),
      }];
    });
    setPins(migrated);
    storageSet('jm_pins', JSON.stringify(migrated));
    loadTracks();
    // Hide each provider button unless its credentials are configured.
    void api.get<{ google?: boolean; github?: boolean }>('/auth/oauth/status').then((r) => {
      setOauthProviders((prev) => ({ ...prev, google: r.ok && r.data?.google === true, github: r.ok && r.data?.github === true }));
    });
    void api.get<Rails>('/rails').then((r) => { if (r.ok && r.data) setRails(r.data); });
    void api.get<{ playlists: Array<CuratedPlaylist & { _count?: { items?: number } }> }>('/playlists/discover').then((r) => {
      if (!r.ok) return;
      // The route sends `_count.items`; the card wants one number for "N tracks".
      setCurated(
        (r.data?.playlists ?? []).map((p) => ({ ...p, trackCount: p._count?.items ?? p.trackCount ?? p.items.length })),
      );
    });
  }, [loadTracks]);

  // Capture an OAuth redirect result: PKCE code is exchanged for a session
  // token and the URL is cleaned so a refresh cannot replay it.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const legacyToken = params.get('token');
    if (!code && !legacyToken) return;
    params.delete('code');
    params.delete('token');
    const clean = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', clean);
    if (code) {
      let verifier = '';
      try { verifier = sessionStorage.getItem('jm_oauth_verifier') ?? ''; sessionStorage.removeItem('jm_oauth_verifier'); } catch { /* storage blocked */ }
      if (!verifier) { setMsg(tr('error')); return; }
      void exchangeOAuthCode(API, code, verifier).then((newToken) => {
        if (!newToken) { setMsg(tr('error')); return; }
        storageSet('jm_token', newToken);
        setToken(newToken);
      });
      return;
    }
    if (legacyToken) {
      storageSet('jm_token', legacyToken);
      setToken(legacyToken);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function startGithubOAuth() {
    try {
      const { verifier, challenge } = await createPkcePair();
      sessionStorage.setItem('jm_oauth_verifier', verifier);
      const qs = new URLSearchParams({ redirect: '/', code_challenge: challenge });
      window.location.href = `${API}/api/v1/auth/oauth/github?${qs.toString()}`;
    } catch {
      setMsg(tr('error'));
    }
  }

  async function startGoogleOAuth() {
    try {
      const { verifier, challenge } = await createPkcePair();
      sessionStorage.setItem('jm_oauth_verifier', verifier);
      const qs = new URLSearchParams({ redirect: '/', code_challenge: challenge });
      window.location.href = `${API}/api/v1/auth/oauth/google?${qs.toString()}`;
    } catch {
      setMsg(tr('error'));
    }
  }

  useEffect(() => {
    const sync = () => setPins(savedAudio());
    void reconcileAudio().then(setPins).catch(() => undefined);
    window.addEventListener('jm-pins-changed', sync);
    return () => window.removeEventListener('jm-pins-changed', sync);
  }, []);

  // Login/logout in another tab is a storage change: mirror the token here so
  // the header, playlists and likes switch account (or disappear) together.
  useEffect(() => {
    const syncAuth = () => {
      const saved = storageGet('jm_token');
      setToken(saved);
      if (!saved) {
        setMe(null);
        setPlaylists([]);
        setProfiles([]);
      }
    };
    window.addEventListener('jm-auth-changed', syncAuth);
    return () => window.removeEventListener('jm-auth-changed', syncAuth);
  }, []);

  useEffect(() => {
    if (!token) { setProfiles([]); return; }
    void (async () => {
      const meR = await api.get<{ user: { displayName: string; role: string } }>('/auth/me');
      if (meR.ok && meR.data) setMe(meR.data.user);
      // Only the server saying "no" signs us out - a dead network must not.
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

  // Transport keys (Space, ←/→, Shift+N/P, M) are owned by the player in
  // player.tsx. This page used to add a second, unguarded set - ArrowRight then
  // seeked 10+10+15s and Space toggled twice. Only the page-level extras live here.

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
  // hearts follow without a full reload - which was the old behaviour.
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

  /**
   * Play a curated rail in full. The home only receives a six-item preview for
   * each playlist (the list route caps it), so "play all" fetches the playlist
   * once and hands the whole thing to the queue.
   */
  const playPlaylist = useCallback(
    async (playlistId: string) => {
      const res = await api.get<{ playlist?: { items?: Array<{ track?: Track }> } }>(`/playlists/${playlistId}`);
      const list = (res.ok ? (res.data?.playlist?.items ?? []) : []).map((it) => it.track).filter(Boolean) as Track[];
      if (list.length === 0) {
        setMsg(trRef.current('errLoad'));
        return;
      }
      player.playQueue(list, 0);
    },
    [player],
  );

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

  /** 15-second skip - the standard transport modifier (buttons, keys, headset). */
  const skipBy = useCallback((seconds: number) => playerRef.current.skipBy(seconds), []);

  // Quality ladder: load the available tiers for the current track.
  useEffect(() => {
    setChosenTier(null);
    playerRef.current.setQualityTier(null);
    if (!currentId) { setVariants([]); return; }
    let cancelled = false;
    void api.get<{ variants: StreamVariant[] }>(`/tracks/${currentId}/variants`)
      .then((res) => { if (!cancelled) setVariants(res.ok ? (res.data?.variants ?? []) : []); })
      .catch(() => { if (!cancelled) setVariants([]); });
    return () => { cancelled = true; };
  }, [currentId]);

  const toggle = () => playerRef.current.toggle();

  // Sleep timer: pause playback when the countdown reaches zero.
  const { sleepMinutes, setSleepMinutes, sleepEndsAt } = useSleepTimer(() => {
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

  // Page-level shortcut only: the lyrics pane. Transport is the player's.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        setShowLyrics((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const moveInQueue = (id: string, dir: -1 | 1) => playerRef.current.nudgeInQueue(id, dir);
  const removeFromQueue = (id: string) => playerRef.current.removeFromQueue(id);

  /** Drag-to-reorder (the ↑/↓ buttons remain for keyboard users). */
  const reorderQueue = (fromId: string, toId: string) => playerRef.current.moveInQueue(fromId, toId);

  // Playback speed (0.75×–2×) with pitch preservation - safe on every source.
  useEffect(() => { playerRef.current.setRate(speed); }, [speed]);

  const isPinned = useCallback(
    (track: Pick<Track, 'id' | 'streamUrl'>) => pins.some((p) => p.id === track.id),
    [pins],
  );

  const pinOffline = async (track: PlayerTrack) => {
    setMsg(trRef.current('loading'));
    try {
      await pinAudio(track);
      setPins(savedAudio());
      setMsg(trRef.current('pinnedOffline'));
    } catch (error) { setMsg(error instanceof Error ? error.message : trRef.current('msgGenericError')); }
  };
  const unpin = (url: string) => {
    setPins((prev) => {
      const next = prev.filter((p) => p.url !== url);
      try { localStorage.setItem('jm_pins', JSON.stringify(next)); } catch { /* storage blocked */ }
      return next;
    });
    navigator.serviceWorker?.controller?.postMessage({ type: 'jm-unpin', url });
  };

  /** Shared tail of every sign-in path (password, TOTP, SMS): keep the
   *  token, flip the header user, close the dialog, wake the player. */
  function applySession(token: string, user: { displayName: string; role: string }) {
    clearPrivateServiceWorkerCaches();
    storageSet('jm_token', token);
    setToken(token);
    setMe(user);
    setAuthOpen(false);
    setTotpPending(null);
    setPhoneStage(null);
    setPhoneCode('');
    setMsg('');
    // The global player picks up the token and resumes the synced session.
    window.dispatchEvent(new Event('jm-auth-changed'));
  }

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
    applySession(res.data.token, res.data.user);
  }

  /** SMS step 1 — ask the API to text a code to this number. */
  async function requestPhoneCode(rawPhone: string) {
    const phone = rawPhone.trim();
    if (!phone) return;
    setPhoneBusy(true);
    const res = await api.post<{ ok: boolean }>('/auth/phone/request', { phone });
    setPhoneBusy(false);
    if (!res.ok) { setMsg(res.error ?? trRef.current('msgGenericError')); return; }
    setPhoneNumber(phone);
    setPhoneCode('');
    setPhoneStage('code');
    setMsg('');
  }

  /** SMS step 2 — a number that already has an account signs in; a new one gets
   *  a short-lived ticket for the profile step. */
  async function verifyPhoneCode() {
    if (!phoneNumber.trim() || phoneCode.trim().length < 4) return;
    setPhoneBusy(true);
    const res = await api.post<{
      token?: string;
      user?: { displayName: string; role: string };
      needsRegistration?: boolean;
      registerTicket?: string;
    }>('/auth/phone/verify', { phone: phoneNumber.trim(), code: phoneCode.trim() });
    setPhoneBusy(false);
    if (!res.ok || !res.data) { setMsg(res.error ?? trRef.current('msgGenericError')); return; }
    if (res.data.token && res.data.user) {
      applySession(res.data.token, res.data.user);
      return;
    }
    if (res.data.needsRegistration && res.data.registerTicket) {
      setPhoneTicket(res.data.registerTicket);
      setPhoneStage('complete');
      setMsg('');
    }
  }

  /** SMS step 3 — finish the new account; the server stores the number as verified. */
  async function completePhoneRegister(form: FormData) {
    setPhoneBusy(true);
    const res = await api.post<{ token: string; user: { displayName: string; role: string } }>('/auth/phone/register', {
      registerTicket: phoneTicket,
      displayName: String(form.get('displayName') ?? ''),
      email: String(form.get('email') ?? ''),
      password: String(form.get('password') ?? ''),
    });
    setPhoneBusy(false);
    if (!res.ok || !res.data) { setMsg(res.error ?? trRef.current('msgGenericError')); return; }
    applySession(res.data.token, res.data.user);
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
    applySession(res.data.token, res.data.user);
  }

  const logout = async () => {
    if (storageGet('jm_token')) {
      const result = await api.post('/auth/logout');
      if (!result.ok) { setMsg(result.error ?? trRef.current('msgGenericError')); return; }
    }
    clearPrivateServiceWorkerCaches();
    storageRemove('jm_token');
    setToken(null); setMe(null); setPlaylists([]);
    setAuthOpen(false); setTotpPending(null); setMsg('');
    window.dispatchEvent(new Event('jm-auth-changed'));
  };

  /* ── render ── */
  const pathname = usePathname() ?? '/';

  useEffect(() => {
    const open = () => {
      try { sessionStorage.removeItem('jm_auth_open'); } catch { /* storage blocked */ }
      setAuthOpen(true);
    };
    window.addEventListener('jm-auth-open', open);
    // Coming from another route via the header "ورود" button: SiteHeader sets
    // this flag before navigating here so the dialog opens on arrival.
    try {
      if (sessionStorage.getItem('jm_auth_open') === '1') {
        sessionStorage.removeItem('jm_auth_open');
        setAuthOpen(true);
      }
    } catch { /* storage blocked */ }
    return () => window.removeEventListener('jm-auth-open', open);
  }, []);
  const navActive = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href));

  const heroTrack = current ?? rails?.featured?.[0] ?? tracks[0] ?? null;

  return (
    <main id="main" className="jm-shell">
      <aside className="jm-sidebar jm-liquid-glass jm-desktop-only" aria-label={tr('mainNavLabel')}>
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
            <div style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 600 }}>
              <span aria-hidden="true" style={{ display: 'inline-block', width: 6, height: 6, borderRadius: 999, background: 'currentColor', marginInlineEnd: 6, verticalAlign: 'middle' }} />
              {tr('liveStudio')}
            </div>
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
          <span><IconSearch size={16} /> {tr('search')}</span>
          <span style={{ color: 'var(--muted)', fontSize: 11 }}>{tr('commandHint')}</span>
        </button>

        <nav className="jm-nav-list">
          <div className="jm-nav-group">{tr('navGroupDiscover')}</div>
          <a href="#hero-showcase" className="jm-nav-item" data-active={pathname === '/' ? 'true' : undefined}><IconHome size={18} /><span>{tr('home')}</span></a>
          <Link href="/radio" className="jm-nav-item" data-active={navActive('/radio') ? 'true' : undefined}><IconRadio size={18} /><span>{tr('navRadio24')}</span></Link>
          <a href="#ai-mix" className="jm-nav-item"><IconSparkles size={18} /><span>{tr('navSmartMix')}</span></a>
          <div className="jm-nav-group">{tr('navGroupLibrary')}</div>
          <Link href="/archive" className="jm-nav-item" data-active={navActive('/archive') ? 'true' : undefined}><IconMusic size={18} /><span>{tr('navArchiveMusic')}</span></Link>
          <Link href="/albums" className="jm-nav-item" data-active={navActive('/albums') ? 'true' : undefined}><IconDisc size={18} /><span>{tr('topNavAlbums')}</span></Link>
          <Link href="/podcasts" className="jm-nav-item" data-active={navActive('/podcasts') ? 'true' : undefined}><IconMic size={18} /><span>{tr('navPodcasts')}</span></Link>
          <Link href="/karaoke" className="jm-nav-item" data-active={navActive('/karaoke') ? 'true' : undefined}><IconLyrics size={18} /><span>{tr('navKaraoke')}</span></Link>
          <div className="jm-nav-group">{tr('navGroupEngage')}</div>
          <Link href="/room" className="jm-nav-item" data-active={navActive('/room') ? 'true' : undefined}><IconHeadphones size={18} /><span>{tr('room')}</span></Link>
          <Link href="/feed" className="jm-nav-item" data-active={navActive('/feed') ? 'true' : undefined}><IconBell size={18} /><span>{tr('navUpdates')}</span></Link>
          <Link href="/wrapped" className="jm-nav-item" data-active={navActive('/wrapped') ? 'true' : undefined}><IconChart size={18} /><span>{tr('wrapped')}</span></Link>
          <Link href="/profile" className="jm-nav-item" data-active={navActive('/profile') ? 'true' : undefined}><IconUser size={18} /><span>{tr('profile')}</span></Link>
          {me && me.role && ['superadmin', 'editor', 'moderator', 'viewer'].includes(me.role) && (
            <>
              <div className="jm-nav-group">{tr('navGroupAdmin')}</div>
              <Link href="/admin" className="jm-nav-item" data-active={navActive('/admin') ? 'true' : undefined}><IconSettings size={18} /><span>{tr('admin')}</span></Link>
              <Link href="/admin/sources" className="jm-nav-item"><IconGlobe size={18} /><span>{tr('navCrawlers')}</span></Link>
            </>
          )}
        </nav>

        {current && (
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, display: 'flex', gap: 10, alignItems: 'center' }}>
            <Image src={current.coverUrl ?? '/icon.svg'} alt="" width={40} height={40} unoptimized style={{ borderRadius: 8, objectFit: 'cover', flexShrink: 0 }} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{current.title}</div>
              <div style={{ fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{current.artistName}</div>
            </div>
          </div>
        )}
        <div className="jm-sidebar-foot">
          <WebThemePicker />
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
            ><IconSearch size={17} /></button>
            <button
              onClick={() => setShowPins((v) => !v)}
              aria-expanded={showPins}
              style={btnGhost}
              aria-label={tr('pins')}
            ><IconPin size={17} /></button>
            <button
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-expanded={mobileMenuOpen}
              style={btnGhost}
              aria-label={tr('menuLabel')}
            >{mobileMenuOpen ? <IconClose size={17} /> : <IconMenu size={17} />}</button>
          </div>

          {/* Streamlined Desktop Top Bar (>768px) */}
          <div className="jm-desktop-only" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button onClick={() => setShowPins((v) => !v)} aria-expanded={showPins} style={btnGhost}><IconPin size={16} /> {tr('pins')}</button>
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
              title={tr('themeChangeTitle')}
              onClick={() => {
                const cur = document.documentElement.getAttribute('data-theme') || 'dark';
                const next = cur === 'dark' ? 'oled' : cur === 'oled' ? 'light' : 'dark';
                setWebThemeMode(next);
              }}
            >
              <IconPalette size={16} /> {tr('themeLabel')}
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

        <section id="hero-showcase" className="jm-lead">
          <article className="jm-lead-card" style={current ? accentVars(coverAccent) : undefined}>
            {heroTrack?.coverUrl && (
              <Image
                src={heroTrack.coverUrl}
                alt=""
                fill
                priority
                unoptimized
                sizes="(max-width: 760px) 100vw, 40vw"
                className="jm-lead-art"
              />
            )}
            <div>
              <span className="jm-live-pill">
                <i aria-hidden="true" />
                {current
                  ? (playing ? tr('nowPlaying') : tr('pause'))
                  : tr('liveOnAirRadio')}
              </span>
              <h1 className="jm-lead-title">
                {heroTrack ? heroTrack.title : (branding.brandName || tr('appName'))}
              </h1>
              <p className="jm-lead-meta">
                {heroTrack
                  ? [heroTrack.artistName, heroTrack.albumTitle].filter(Boolean).join(' · ')
                  : (branding.heroSubtitle || tr('appTagline'))}
              </p>
            </div>
            <div className="jm-lead-actions">
              {heroTrack && (
                <button
                  type="button"
                  style={{ ...btn, padding: '10px 20px', borderRadius: 999 }}
                  onClick={() => {
                    if (current?.id === heroTrack.id) toggle();
                    else void play(heroTrack as Track);
                  }}
                >
                  {current?.id === heroTrack.id && playing
                    ? <><IconPause size={15} /> {tr('pause')}</>
                    : <><IconPlay size={15} /> {tr('play')}</>}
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
                  <IconShuffle size={16} /> {tr('shuffle')}
                </button>
              )}
              <a href="#live-radio" style={{ ...btnGhost, textDecoration: 'none', borderRadius: 999, padding: '9px 16px' }}>
                <IconRadio size={16} /> {tr('navRadio247')}
              </a>
              <a href="#ai-mix" style={{ ...btnGhost, textDecoration: 'none', borderRadius: 999, padding: '9px 16px' }}>
                <IconSparkles size={16} /> {tr('navSmartMix')}
              </a>
            </div>
          </article>
          <div id="live-radio" className="jm-station-stack" aria-label={tr('stationStackLabel')}>
            <LiveRadioStrip onPlayQueue={(list, idx) => { const target = list[idx] ?? list[0]; if (target) void playFrom(list, target); }} />
          </div>
        </section>

        {mobileMenuOpen && (
          <nav
            className="jm-mobile-only"
            aria-label={tr('mobileMenuLabel')}
            style={{
              ...card,
              flexDirection: 'column',
              gap: 10,
              marginBottom: 14,
              padding: 14,
            }}
          >
            <div className="jm-exp-bar-secondary">
              {me && me.role && ['superadmin', 'editor', 'moderator', 'viewer'].includes(me.role) && (
                <Link href="/admin" style={btnGhost}>{tr('admin')}</Link>
              )}
              <Link href="/feed" style={btnGhost}>{tr('feedTitle')}</Link>
              <Link href="/podcasts" style={btnGhost}>{tr('navPodcasts')}</Link>
              <Link href="/karaoke" style={btnGhost}>{tr('navKaraoke')}</Link>
              <Link href="/wrapped" style={btnGhost}>{tr('wrapped')}</Link>
              <Link href="/car" style={btnGhost}><IconCar size={16} /> {tr('carMode')}</Link>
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
              title={tr('themeChangeTitle')}
              onClick={() => {
                const cur = document.documentElement.getAttribute('data-theme') || 'dark';
                const next = cur === 'dark' ? 'oled' : cur === 'oled' ? 'light' : 'dark';
                setWebThemeMode(next);
              }}
            >
              <IconPalette size={16} /> {tr('themeLabel')}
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
              background: announcement.level === 'warning'
                ? 'color-mix(in srgb, var(--warning) 12%, transparent)'
                : 'color-mix(in srgb, var(--accent) 12%, transparent)',
              fontSize: 13,
            }}
          >
            <span><IconMegaphone size={15} /> {announcement.text}</span>
            <button
              type="button"
              onClick={() => setAnnDismissed(true)}
              style={{ ...btnGhost, padding: '2px 8px', fontSize: 12 }}
              aria-label={tr('close')}
            >
              <IconClose size={15} />
            </button>
          </div>
        )}

        {!me && (authOpen || totpPending) && (
          <div ref={authRef} tabIndex={-1} className="jm-auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-heading">
          <section style={card} aria-labelledby="auth-heading">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <h2 id="auth-heading" style={{ ...h2, margin: 0 }}>
                {totpPending ? tr('totpLoginTitle') : `${tr('login')} / ${tr('register')}`}
              </h2>
              <button
                type="button"
                className="jm-tbtn"
                aria-label={tr('close')}
                title={tr('close')}
                onClick={closeAuth}
              >
                <IconClose size={16} />
              </button>
            </div>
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
            {oauthProviders.sms && (
              <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
                {phoneStage === null && (
                  <form method="post" onSubmit={(e) => { e.preventDefault(); void requestPhoneCode(new FormData(e.currentTarget).get('phone') as string ?? ''); }} style={formGrid}>
                    <b>{tr('phoneLoginTitle')}</b>
                    <input name="phone" type="tel" inputMode="tel" autoComplete="tel" defaultValue={phoneNumber} placeholder={tr('phoneNumber')} aria-label={tr('phoneNumber')} required style={input} />
                    <button style={btn} disabled={phoneBusy}>{tr('phoneSendCode')}</button>
                  </form>
                )}
                {phoneStage === 'code' && (
                  <form method="post" onSubmit={(e) => { e.preventDefault(); void verifyPhoneCode(); }} style={formGrid}>
                    <b>{tr('phoneLoginTitle')}</b>
                    <p style={{ margin: 0, fontSize: 13, opacity: 0.8 }}>{tr('phoneCodeSent')}</p>
                    <input
                      value={phoneCode}
                      onChange={(e) => setPhoneCode(e.target.value)}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9]*"
                      maxLength={6}
                      autoFocus
                      placeholder={tr('phoneCode')}
                      aria-label={tr('phoneCode')}
                      required
                      style={input}
                    />
                    <button style={btn} disabled={phoneBusy}>{tr('phoneVerify')}</button>
                    <button type="button" style={btnGhost} onClick={() => { setPhoneStage('phone'); setPhoneCode(''); setMsg(''); }}>
                      {tr('phoneChangeNumber')}
                    </button>
                  </form>
                )}
                {phoneStage === 'complete' && (
                  <form method="post" onSubmit={(e) => { e.preventDefault(); void completePhoneRegister(new FormData(e.currentTarget)); }} style={formGrid}>
                    <b>{tr('phoneLoginTitle')}</b>
                    <p style={{ margin: 0, fontSize: 13, opacity: 0.8 }}>{tr('phoneNewAccountHint')}</p>
                    <input name="displayName" autoComplete="nickname" placeholder={tr('displayName')} aria-label={tr('displayName')} required style={input} />
                    <input name="email" type="email" autoComplete="email" placeholder={tr('email')} aria-label={tr('email')} required style={input} />
                    <input name="password" type="password" autoComplete="new-password" placeholder={tr('password')} aria-label={tr('password')} required style={input} />
                    <button style={btn} disabled={phoneBusy}>{tr('register')}</button>
                  </form>
                )}
              </div>
            )}
            {(oauthProviders.google || oauthProviders.github) && (
              <div style={{ marginTop: 14, textAlign: 'center' }}>
                {oauthProviders.google && (
                  <button
                    type="button"
                    onClick={() => void startGoogleOAuth()}
                    style={{ ...btnGhost, display: 'inline-block', marginInlineEnd: oauthProviders.github ? 8 : 0 }}
                  >
                    {tr('continueWithGoogle')}
                  </button>
                )}
                {oauthProviders.github && (
                  <button
                    type="button"
                    onClick={() => void startGithubOAuth()}
                    style={{ ...btnGhost, display: 'inline-block' }}
                  >
                    {tr('continueWithGithub')}
                  </button>
                )}
              </div>
            )}
          </section>
          </div>
        )}

        {(msg || player.error || player.notice) && (
          <p style={msgStyle} role="status" aria-live="polite">{msg || player.error || player.notice}</p>
        )}

        {current && !barHidden && (
          <div className="jm-player" style={{ ...accentVars(coverAccent), accentColor: 'var(--jm-cover-accent, var(--accent))' }} role="region" aria-label={tr('nowPlaying')}>
            {/* ── What is playing ─────────────────────────────────────────── */}
            <div className="jm-player-info">
              <button type="button" className="jm-player-open" onClick={() => setShowNowPlaying(true)} title={tr('fullscreen')}>
                {/* Cover hosts are arbitrary; `unoptimized` keeps the original URL. */}
                <Image src={current.coverUrl ?? '/icon.svg'} alt="" width={52} height={52} unoptimized loading="lazy" className="jm-player-cover" />
                <span className="jm-player-text">
                  <span className="jm-player-title">{current.title || '–'}</span>
                  <span className="jm-player-artist">{current.artistName || '–'}</span>
                </span>
              </button>
            </div>

            {/* ── Transport, with the seek directly under it ──────────────── */}
            <div className="jm-player-center">
              <div className="jm-player-transport">
                <button onClick={() => player.setShuffle(!shuffle)} aria-pressed={shuffle} data-jm-action="shuffle" className="jm-tbtn" title={tr('shuffleAction')} aria-label={tr('shuffleAction')}>
                  <IconShuffle size={17} />
                </button>
                <button onClick={() => step(-1)} data-jm-action="prev" className="jm-tbtn" title={tr('previousTrack')} aria-label={tr('previousTrack')}>
                  {/* Mirrored page: the right-hand button points right (back), the
                      left-hand one points left (forward) · same as the app player. */}
                  {locale === 'fa' ? <IconNext size={19} /> : <IconPrev size={19} />}
                </button>
                <button onClick={() => skipBy(-15)} className="jm-tbtn jm-tbtn-15" title={tr('skipBack15')} aria-label={tr('skipBack15')}>
                  <IconRewind15 size={19} />
                </button>
                <button
                  onClick={toggle}
                  data-jm-action="play-pause"
                  className="jm-tbtn jm-tbtn-play"
                  aria-label={playing ? tr('pause') : tr('play')}
                  title={playing ? tr('pause') : tr('play')}
                >
                  {playing ? <IconPause size={22} /> : <IconPlay size={22} />}
                </button>
                <button onClick={() => skipBy(15)} className="jm-tbtn jm-tbtn-15" title={tr('skipForward15')} aria-label={tr('skipForward15')}>
                  <IconForward15 size={19} />
                </button>
                <button onClick={() => step(1)} data-jm-action="next" className="jm-tbtn" title={tr('nextTrack')} aria-label={tr('nextTrack')}>
                  {locale === 'fa' ? <IconPrev size={19} /> : <IconNext size={19} />}
                </button>
                <button
                  onClick={() => player.setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')}
                  aria-pressed={repeat !== 'off'}
                  data-jm-action="repeat"
                  className="jm-tbtn"
                  title={repeat === 'one' ? tr('repeatOne') : repeat === 'all' ? tr('repeatAll') : tr('repeatAction')}
                  aria-label={repeat === 'one' ? tr('repeatOne') : repeat === 'all' ? tr('repeatAll') : tr('repeatAction')}
                >
                  {repeat === 'one' ? <IconRepeatOne size={17} /> : <IconRepeat size={17} />}
                </button>
              </div>
              <div className="jm-player-seek">
                <SeekClock max={current.duration || 100} which="elapsed" />
                <SeekRange trackId={current.id} max={current.duration || 100} label={tr('seekPosition')} height={22} style={{ flex: 1, minWidth: 0 }} />
                <SeekClock max={current.duration || 100} which="total" />
              </div>
            </div>

            {/* ── The few actions worth a permanent seat ─────────────────── */}
            <div className="jm-player-side">
              <button
                type="button"
                onClick={() => { player.pause(); setBarHidden(true); }}
                className="jm-tbtn"
                title={tr('close')}
                aria-label={tr('close')}
              >
                <IconClose size={16} />
              </button>
              <button
                onClick={() => setShowLyrics((v) => !v)}
                aria-expanded={showLyrics}
                data-jm-action="lyrics"
                className="jm-tbtn"
                title={tr('lyricsAction')}
                aria-label={tr('lyricsAction')}
              >
                <IconLyrics size={17} />
              </button>
              <button
                onClick={() => setQueueOpen((v) => !v)}
                aria-expanded={queueOpen}
                data-jm-action="queue"
                className="jm-tbtn"
                title={tr('queueAction')}
                aria-label={tr('queueAction')}
              >
                <IconList size={17} />
              </button>
              <button
                type="button"
                onClick={() => current && pinOffline(current)}
                className="jm-tbtn"
                title={tr('offlineAction')}
                aria-label={tr('offlineAction')}
              >
                <IconDownload size={17} />
              </button>
              <button onClick={() => setShowNowPlaying(true)} data-jm-action="fullscreen" className="jm-tbtn" title={tr('fullscreen')} aria-label={tr('fullscreen')}>
                <IconMaximize size={17} />
              </button>

              {/* Everything else: one menu instead of fourteen pills. */}
              <span className="jm-menu-wrap">
                <button
                  type="button"
                  onClick={() => setMoreOpen((v) => !v)}
                  className="jm-tbtn"
                  aria-expanded={moreOpen}
                  aria-haspopup="menu"
                  title={tr('moreOptions')}
                  aria-label={tr('moreOptions')}
                >
                  <IconDots size={17} />
                </button>
                {moreOpen && (
                  <div className="jm-menu" role="menu" aria-label={tr('moreOptions')}>
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={Boolean(current.artistId && followedArtists.has(current.artistId))}
                      className="jm-menu-item"
                      onClick={() => void toggleFollow(current.artistId, current.artistName ?? '')}
                    >
                      <IconStar size={16} />
                      {current.artistId && followedArtists.has(current.artistId) ? tr('followed') : tr('followCta')}
                    </button>
                    <button type="button" role="menuitemcheckbox" aria-checked={player.endlessRadio} className="jm-menu-item" onClick={() => player.setEndlessRadio(!player.endlessRadio)}>
                      <IconInfinity size={16} /> {tr('endlessRadio')}
                    </button>
                    <a className="jm-menu-item" href={downloadUrl(current.id, chosenTier)}>
                      <IconDownload size={16} /> {tr('download')}
                    </a>
                    <button type="button" role="menuitem" className="jm-menu-item" onClick={() => setSoundOpen((v) => !v)} aria-expanded={soundOpen}>
                      <IconSliders size={16} /> {tr('sound')}
                    </button>
                    <button type="button" role="menuitem" className="jm-menu-item" onClick={() => { setPinsOpen(false); setShowPins(true); document.getElementById('pinned-section')?.scrollIntoView({ behavior: (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) ? 'auto' : 'smooth', block: 'start' }); }} aria-expanded={showPins}>
                      <IconPin size={16} /> {tr('pinsAction')}
                    </button>
                    <span className="jm-menu-sep" />
                    <span className="jm-menu-label">{tr('qualityOf')}</span>
                    <div className="jm-menu-item">
                      <IconChart size={16} />
                      <select
                        aria-label={tr('qualityOf')}
                        value={chosenTier ?? ''}
                        onChange={(e) => { const id = e.target.value || null; setChosenTier(id); player.setQualityTier(id); }}
                      >
                        {variants.length === 0 && <option value="">{current.qualityBitrate ? `${num(current.qualityBitrate)}k` : tr('qualityDefault')}</option>}
                        {variants.map((v) => (
                          <option key={v.id} value={v.isDefault ? '' : v.id}>
                            {num(v.bitrate)}k{v.isDefault ? ` ${tr('qualityDefault')}` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="jm-menu-item">
                      <IconSliders size={16} />
                      <span>{tr('speed')}</span>
                      <select aria-label={tr('speed')} value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
                        {[0.75, 1, 1.25, 1.5, 1.75, 2].map((v) => <option key={v} value={v}>{num(v)}×</option>)}
                      </select>
                    </div>
                    <div className="jm-menu-item">
                      <IconMoon size={16} />
                      <span>{tr('sleep')}{sleepMinutes > 0 && sleepEndsAt ? <SleepCountdown endsAt={sleepEndsAt} locale={locale} /> : null}</span>
                      <select aria-label={tr('sleep')} value={sleepMinutes} onChange={(e) => setSleepMinutes(Number(e.target.value))}>
                        <option value={0}>{tr('sleepOff')}</option>
                        {[15, 30, 45, 60].map((m) => <option key={m} value={m}>{tr('minutesShort', { n: num(m) })}</option>)}
                      </select>
                    </div>
                    <button type="button" role="menuitem" className="jm-menu-item" onClick={() => setShowLyrics(true)}>
                      <IconLyrics size={16} /> {tr('lyricsAction')}
                    </button>
                    <button type="button" role="menuitem" className="jm-menu-item" onClick={() => { setShowNowPlaying(true); setTvMode(true); }}>
                      <IconTv size={16} /> {tr('tvMode')}
                    </button>
                    <div className="jm-menu-item"><MiniPlayerButton /></div>
                    <span className="jm-menu-sep" />
                    <button type="button" role="menuitem" className="jm-menu-item" onClick={() => { setShowNowPlaying(false); player.stop(); }}>
                      <IconClose size={16} /> {tr('closePlayer')}
                    </button>
                  </div>
                )}
              </span>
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
          <div
            ref={nowPlayingRef}
            className="jm-fs"
            style={{ ...accentVars(coverAccent), accentColor: 'var(--jm-cover-accent, var(--accent))' }}
            role="dialog"
            aria-modal="true"
            aria-label={tr('nowPlaying')}
          >
            {/* Ambient wash from the cover art, under a scrim that keeps text readable. */}
            <div className="jm-fs-bg" style={{ backgroundImage: `url(${current.coverUrl ?? '/icon.svg'})` }} aria-hidden="true" />

            <header className="jm-fs-top">
              <span className="jm-badge jm-fs-status">
                <EqualizerBars active={playing} />
                {playing ? tr('nowPlaying') : tr('pause')}
              </span>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button
                  onClick={() => setTvMode((v) => !v)}
                  className="jm-tbtn"
                  aria-pressed={tvMode}
                  title={tvMode ? tr('normalMode') : tr('tvMode')}
                  aria-label={tvMode ? tr('normalMode') : tr('tvMode')}
                >
                  <IconTv size={18} />
                </button>
                <button onClick={() => setShowNowPlaying(false)} className="jm-tbtn" autoFocus aria-label={tr('close')} title={tr('close')}>
                  <IconClose size={20} />
                </button>
              </div>
            </header>

            <div className="jm-fs-body">
              {/* ── The stage: art, identity, the actions you expect here ── */}
              <section className="jm-fs-stage">
                <div className="jm-fs-art-wrap">
                  <span className="jm-fs-art-glow" aria-hidden="true" />
                  <Image
                    src={current.coverUrl ?? '/icon.svg'}
                    alt=""
                    width={tvMode ? 420 : 380}
                    height={tvMode ? 420 : 380}
                    unoptimized
                    className="jm-fs-art"
                  />
                </div>
                <div className="jm-fs-meta">
                  <h2 className="jm-fs-title">{current.title || '–'}</h2>
                  <p className="jm-fs-artist">{current.artistName || '–'}</p>
                  <p className="jm-fs-sub">
                    {[current.albumTitle, current.qualityBitrate ? `${num(current.qualityBitrate)} kbps` : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <div className="jm-fs-actions">
                  <button
                    onClick={() => void toggleFollow(current.artistId, current.artistName ?? '')}
                    aria-pressed={Boolean(current.artistId && followedArtists.has(current.artistId))}
                    className="jm-tbtn"
                    title={current.artistId && followedArtists.has(current.artistId) ? tr('followed') : tr('followCta')}
                    aria-label={tr('followArtist')}
                  >
                    <IconStar size={19} />
                  </button>
                  <a className="jm-tbtn" href={downloadUrl(current.id, chosenTier)} title={tr('download')} aria-label={tr('download')}>
                    <IconDownload size={19} />
                  </a>
                  <button type="button" onClick={() => current && pinOffline(current)} className="jm-tbtn" title={tr('offlineAction')} aria-label={tr('offlineAction')}>
                    <IconSave size={19} />
                  </button>
                  <RadioButton track={current} style={{ ...btnGhost, padding: '6px 12px' }} />
                </div>
              </section>

              {/* ── The side panel: the space the lyrics/queue deserve ──── */}
              <aside className="jm-fs-side">
                <div className="jm-fs-tabs" role="tablist" aria-label={tr('nowPlaying')}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fsTab === 'lyrics'}
                    className="jm-fs-tab"
                    onClick={() => setFsTab('lyrics')}
                  >
                    {tr('lyricsAction')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={fsTab === 'queue'}
                    className="jm-fs-tab"
                    onClick={() => setFsTab('queue')}
                  >
                    {tr('queueAction')} ({num(queue.length)})
                  </button>
                </div>
                <div className="jm-fs-side-body">
                  {fsTab === 'lyrics' ? (
                    parsedLyrics.length > 0 ? (
                      <FsLyrics cues={parsedLyrics} />
                    ) : (
                      <p style={{ color: 'var(--muted)', fontSize: 13 }}>{lyrics ? lyrics.trim() : tr('lyricsMissing')}</p>
                    )
                  ) : (
                    <ul className="jm-exp-queue-list">
                      {queueRows.map((track, i) => (
                        <li
                          key={track.id}
                          className="jm-exp-queue-row"
                          data-active={current?.id === track.id ? 'true' : undefined}
                          draggable
                          onDragStart={() => { dragItemRef.current = track.id }}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => { e.preventDefault(); if (dragItemRef.current) reorderQueue(dragItemRef.current, track.id); dragItemRef.current = null }}
                          onDragEnd={() => { dragItemRef.current = null }}
                        >
                          <span aria-hidden title={tr('dragToReorder')} className="jm-exp-queue-drag"><IconGrip size={15} /></span>
                          <span className="jm-exp-queue-idx">{num(i + 1)}</span>
                          <div className="jm-exp-queue-main">
                            <button onClick={() => player.playAt(i)} className="jm-exp-queue-title-text" style={{ color: current?.id === track.id ? 'var(--accent)' : 'var(--fg)', cursor: 'pointer' }} title={`${track.title} · ${track.artistName}`}>
                              {track.title}
                            </button>
                            <div className="jm-exp-queue-sub">{track.artistName}</div>
                          </div>
                          <div className="jm-exp-queue-actions">
                            <button className="jm-exp-btn" style={{ ...btnGhost, padding: '2px 8px', minWidth: 44, minHeight: 44 }} title={tr('removeFromQueue')} aria-label={tr('removeFromQueue')} onClick={() => removeFromQueue(track.id)}><IconClose size={15} /></button>
                          </div>
                        </li>
                      ))}
                      {queue.length === 0 && <li style={{ color: 'var(--muted)', padding: '0 12px' }}>{tr('queueEmpty')}</li>}
                    </ul>
                  )}
                </div>
              </aside>
            </div>

            {/* ── Seek with real clocks, then the transport ────────────── */}
            <footer className="jm-fs-bottom">
              <div className="jm-fs-seek">
                <SeekClock max={current.duration || 100} which="elapsed" className="jm-fs-time" />
                <SeekRange trackId={current.id} max={current.duration || 100} label={tr('seekPosition')} height={26} style={{ flex: 1, minWidth: 0 }} />
                <SeekClock max={current.duration || 100} which="total" className="jm-fs-time" />
              </div>
              <div className="jm-fs-transport">
                <button onClick={() => player.setShuffle(!shuffle)} aria-pressed={shuffle} data-jm-action="shuffle" className="jm-tbtn" title={tr('shuffleAction')} aria-label={tr('shuffleAction')}>
                  <IconShuffle size={19} />
                </button>
                <button onClick={() => step(-1)} data-jm-action="prev" className="jm-tbtn" title={tr('previousTrack')} aria-label={tr('previousTrack')}>
                  {locale === 'fa' ? <IconNext size={22} /> : <IconPrev size={22} />}
                </button>
                <button onClick={() => skipBy(-15)} className="jm-tbtn jm-tbtn-15" title={tr('skipBack15')} aria-label={tr('skipBack15')}>
                  <IconRewind15 size={22} />
                </button>
                <button onClick={toggle} data-jm-action="play-pause" className="jm-tbtn jm-tbtn-play" aria-label={playing ? tr('pause') : tr('play')} title={playing ? tr('pause') : tr('play')}>
                  {playing ? <IconPause size={26} /> : <IconPlay size={26} />}
                </button>
                <button onClick={() => skipBy(15)} className="jm-tbtn jm-tbtn-15" title={tr('skipForward15')} aria-label={tr('skipForward15')}>
                  <IconForward15 size={22} />
                </button>
                <button onClick={() => step(1)} data-jm-action="next" className="jm-tbtn" title={tr('nextTrack')} aria-label={tr('nextTrack')}>
                  {locale === 'fa' ? <IconPrev size={22} /> : <IconNext size={22} />}
                </button>
                <button
                  onClick={() => player.setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')}
                  aria-pressed={repeat !== 'off'}
                  data-jm-action="repeat"
                  className="jm-tbtn"
                  title={repeat === 'one' ? tr('repeatOne') : repeat === 'all' ? tr('repeatAll') : tr('repeatAction')}
                  aria-label={repeat === 'one' ? tr('repeatOne') : repeat === 'all' ? tr('repeatAll') : tr('repeatAction')}
                >
                  {repeat === 'one' ? <IconRepeatOne size={19} /> : <IconRepeat size={19} />}
                </button>
              </div>
            </footer>
          </div>
        )}

        {queueOpen && (
          <section className="jm-exp-queue" aria-label={tr('queueTitle', { n: num(queueRows.length) })}>
            <div className="jm-exp-queue-head">
              <h2 className="jm-exp-queue-title">{tr('queueTitle', { n: num(queueRows.length) })}</h2>
              <button className="jm-exp-btn" style={btnGhost} onClick={() => setQueueOpen(false)}>{tr('close')}</button>
            </div>
            {queue.length > queueRows.length && (
              <p style={{ color: 'var(--muted)', fontSize: 11, margin: '0 0 6px' }}>
                {tr('queueTruncated', { shown: num(queueRows.length), total: num(queue.length) })}
              </p>
            )}
            <ul className="jm-exp-queue-list">
            {queueRows.map((track, i) => (
              <li
                key={track.id}
                className="jm-exp-queue-row"
                data-active={current?.id === track.id ? 'true' : undefined}
                draggable
                onDragStart={() => { dragItemRef.current = track.id }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); if (dragItemRef.current) reorderQueue(dragItemRef.current, track.id); dragItemRef.current = null }}
                onDragEnd={() => { dragItemRef.current = null }}
              >
                <span aria-hidden title={tr('dragToReorder')} className="jm-exp-queue-drag"><IconGrip size={15} /></span>
                <span className="jm-exp-queue-idx">{num(i + 1)}</span>
                <div className="jm-exp-queue-main">
                  <button onClick={() => player.playAt(i)} className="jm-exp-queue-title-text" style={{ color: current?.id === track.id ? 'var(--accent)' : 'var(--fg)', cursor: 'pointer' }} title={`${track.title} · ${track.artistName}`}>
                    {track.title} · {track.artistName}
                  </button>
                  <div className="jm-exp-queue-sub">{track.artistName}</div>
                </div>
                <div className="jm-exp-queue-actions">
                  <button className="jm-exp-btn" style={{ ...btnGhost, padding: '2px 8px', minWidth: 44, minHeight: 44 }} title={tr('moveUp')} aria-label={tr('moveUp')} disabled={i === 0} onClick={() => moveInQueue(track.id, -1)}><IconChevronUp size={15} /></button>
                  <button className="jm-exp-btn" style={{ ...btnGhost, padding: '2px 8px', minWidth: 44, minHeight: 44 }} title={tr('moveDown')} aria-label={tr('moveDown')} disabled={i === queueRows.length - 1} onClick={() => moveInQueue(track.id, 1)}><IconChevronDown size={15} /></button>
                  <button className="jm-exp-btn" style={{ ...btnGhost, padding: '2px 8px', minWidth: 44, minHeight: 44 }} title={tr('removeFromQueue')} aria-label={tr('removeFromQueue')} onClick={() => removeFromQueue(track.id)}><IconClose size={15} /></button>
                </div>
              </li>
            ))}
            {queue.length === 0 && <li style={{ color: 'var(--muted)', padding: '0 12px' }}>{tr('queueEmpty')}</li>}
            </ul>
          </section>
        )}

        <div id="ai-mix">
          <AiMixStudio
            token={token}
            onPlayTracks={(trackList, start) => playFrom(trackList, start ?? trackList[0])}
            currentTrack={current}
          />
        </div>

        <div id="discover-shelves">
          <DiscoverShelves onPlay={(track) => play(track)} />
        </div>

        {recommended.length > 0 && (
          <section style={card}>
            <div className="jm-section-head">
              <h2>{tr('recommendedForYou')}</h2>
              <span className="jm-section-count">{tr('trackCount', { n: num(recommended.length) })}</span>
            </div>
            <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
              {recommended.map((track) => <TrackCard key={track.id} track={track} onPlay={play} />)}
            </div>
          </section>
        )}

        {rails && rails.dailyMix.length > 0 && (
          <section style={card}>
            <div className="jm-section-head">
              <h2><IconHeadphones size={17} /> {tr('dailyMix')}</h2>
              <span className="jm-section-count">{tr('trackCount', { n: num(rails.dailyMix.length) })}</span>
            </div>
            <ul style={{ listStyle: 'none', padding: 0 }}>
              {rails.dailyMix.slice(0, 6).map((track) => (
                <li key={track.id}><button onClick={() => play(track)} style={{ background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', padding: '4px 0', fontFamily: 'inherit', fontSize: 13 }}>{track.title} · {track.artistName}</button></li>
              ))}
            </ul>
          </section>
        )}

        {curated.length > 0 && curated.slice(0, 6).map((p) => (
          <section key={p.id} style={card}>
            <div className="jm-section-head">
              <h2>
                {p.isAuto ? <IconSparkles size={14} /> : null} {p.title}
              </h2>
              <span className="jm-section-count">{tr('trackCount', { n: num(p.trackCount ?? p.items.length) })}</span>
              <button
                type="button"
                className="jm-section-more"
                onClick={() => void playPlaylist(p.id)}
              >
                <IconPlay size={12} /> {tr('playAll')}
              </button>
            </div>
            {p.description && <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>{p.description}</p>}
            <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
              {p.items.filter((it) => it.track).map((it) => <TrackCard key={it.track.id} track={it.track} onPlay={play} />)}
            </div>
          </section>
        ))}

        {showPins && (
          <section style={card} id="pinned-section">
            <h2 style={h2}><IconPin size={17} /> {tr('pinnedTitle', { n: num(pins.length) })}</h2>
            <ul style={{ listStyle: 'none', padding: 0 }}>
              {pins.map((p) => (
                <li key={p.url} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '4px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title || p.url}</span>
                  <button onClick={() => playerRef.current.playTrack(p.track ?? { id: p.id, title: p.title, artistName: '', streamUrl: p.url, duration: 0, coverUrl: '' })} style={btnGhost}>{tr('play')}</button>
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
              {me && <Link href="/admin/tracks" style={{ color: 'var(--accent)' }}>{tr('admin')} ←</Link>}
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
              <IconClose size={15} /> {tr('clearSearch')}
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
                the main surface · it lives beside "new playlist". */}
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
                setMsg(tr('playlistImporting'));
                const res = await api.post<{ ok: boolean; playlist?: { id: string; title: string }; importedCount?: number }>('/discover/import-user-playlist', { url });
                setImportingPlaylist(false);
                if (!res.ok) { setMsg(res.error ?? tr('playlistImportError')); return; }
                formEl.reset();
                setMsg(tr('playlistImportSuccess', { title: res.data?.playlist?.title ?? '', n: num(res.data?.importedCount ?? 0) }));
                void loadPlaylists();
              }} style={{ display: 'flex', gap: 8 }}>
                <input name="url" placeholder={tr('playlistImportPlaceholder')} aria-label={tr('playlistImportLabel')} style={{ ...input, padding: '6px 10px' }} />
                <button style={btnGhost} disabled={importingPlaylist}>{importingPlaylist ? '...' : <><IconDownload size={15} /> {tr('importAction')}</>}</button>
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
          <div className="jm-section-head">
            <h2>{tr('archiveTitle', { n: num(tracks.length) })}</h2>
            <Link href={query.trim() ? `/archive?search=${encodeURIComponent(query.trim())}` : '/archive'} className="jm-section-more">{tr('fullArchiveLink')}</Link>
          </div>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 6 }}>
            {tracks.slice(0, 24).map((track) => (
              <li key={track.id} style={{ ...row, minWidth: 0, background: current?.id === track.id ? 'var(--card)' : undefined }}>
                {/* Cover hosts are arbitrary; `unoptimized` keeps the original URL. */}
                <Image src={track.coverUrl ?? '/icon.svg'} alt="" width={40} height={40} unoptimized loading="lazy" style={{ borderRadius: 6, objectFit: 'cover', background: 'var(--border)' }} />
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                  <button onClick={() => play(track)} style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', textAlign: 'start', fontFamily: 'inherit', fontWeight: 600, padding: 0, maxWidth: '100%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{track.title}</button>
                  <span style={{ color: 'var(--muted)', fontSize: 13, display: 'block', maxWidth: '100%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {track.artistId ? <Link href={`/artist/${track.artistId}`} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>{track.artistName}</Link> : track.artistName}
                    {' · '}{num(track.qualityBitrate)} kbps{track.duration > 0 ? <> · <span dir="ltr">{formatDuration(track.duration, locale)}</span></> : ''}
                  </span>
                </div>
                <button title={tr('pinOfflineTitle')} aria-label={tr('pinOfflineTitle')} aria-pressed={isPinned(track)} style={isPinned(track) ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}
                  onClick={() => (isPinned(track) ? unpin(pins.find((p) => p.id === track.id)!.url) : pinOffline(track))}><IconPin size={15} /></button>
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
                ><IconExternal size={15} /></Link>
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
          {tracks.length > 24 && (
            <div style={{ paddingTop: 10 }}>
              <Link href={query.trim() ? `/archive?search=${encodeURIComponent(query.trim())}` : '/archive'} style={{ ...btnGhost, textDecoration: 'none', display: 'inline-flex' }}>{tr('archiveTitle', { n: num(tracks.length) })} ←</Link>
            </div>
          )}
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

/** Countdown label for the sleep timer - re-renders only this leaf, once a second. */
function SleepCountdown({ endsAt, locale }: { endsAt: number; locale: Locale }) {
  const left = useSleepRemaining(endsAt);
  return <> · {formatDuration(left, locale)}</>;
}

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

/**
 * Lyrics in the fullscreen player's side panel: every line is reachable, the
 * active one is highlighted and kept centred. This replaced a three-line window
 * that left most of a fullscreen surface empty.
 */
function FsLyrics({ cues }: { cues: LrcLine[] }) {
  const position = usePlayerPosition();
  const activeLine = activeLrcIndex(cues, position);
  const boxRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = boxRef.current;
    const line = activeRef.current;
    if (!box || !line) return;
    box.scrollTo({ top: line.offsetTop - box.clientHeight / 2 + line.clientHeight / 2, behavior: (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) ? 'auto' : 'smooth' });
  }, [activeLine]);

  return (
    <div ref={boxRef} style={{ height: '100%', overflowY: 'auto', scrollbarWidth: 'thin' }}>
      {cues.map((line, i) => (
        <div
          key={i}
          className="jm-fs-lyric"
          data-active={i === activeLine ? 'true' : undefined}
          ref={i === activeLine ? activeRef : undefined}
          dir="auto"
        >
          {line.text || '♪'}
        </div>
      ))}
    </div>
  );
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
    box.scrollTo({ top: line.offsetTop - box.clientHeight / 2 + line.clientHeight / 2, behavior: (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) ? 'auto' : 'smooth' });
  }, [activeLine]);

  return (
    <div
      ref={dialogRef}
      className="jm-exp-lyrics"
      role="dialog"
      aria-modal="true"
      aria-label={tr('lyricsAction')}
      onClick={onClose}
    >
      <button onClick={onClose} style={{ ...btnGhost, position: 'absolute', top: 16, insetInlineEnd: 16 }} autoFocus>
        <IconClose size={16} /> {tr('close')}
      </button>
      <div
        ref={boxRef}
        className="jm-exp-lyrics-inner"
        onClick={(e) => e.stopPropagation()}
      >
        {cues.length > 0
          ? cues.map((line, i) => (
            <div
              key={i}
              className="jm-exp-lyric-line"
              data-active={i === activeLine ? 'true' : undefined}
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
                    className="jm-exp-lyric-word"
                    data-active={wi === activeLrcWord(line, position) ? 'true' : undefined}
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
const row: React.CSSProperties = { display: 'flex', gap: 12, alignItems: 'center', padding: '8px 10px', borderRadius: 10 };
const chipRow: React.CSSProperties = { listStyle: 'none', padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap' };
const chip: React.CSSProperties = chipToken;
