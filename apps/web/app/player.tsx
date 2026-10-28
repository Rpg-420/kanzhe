'use client';

/**
 * One player for the whole app. Every page drives this provider instead of
 * rendering its own <audio>, so navigation never cuts playback and the queue,
 * shuffle/repeat and DeviceSync state are shared.
 *
 * The provider owns exactly one HTMLAudioElement; PlayerEngine remains the
 * source of truth for queue order and transport state.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  PlayerEngine,
  resolveStreamUrl,
  type EngineTrack,
  type PlayerState,
  type RepeatMode,
  type SyncSnapshot,
} from '@jamiomusic/core';
import { useLocale } from './i18n';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';

/** What the UI needs from a track; `Track` satisfies it structurally. */
export interface PlayerTrack extends EngineTrack {
  title: string;
  artistName: string;
  artistId?: string;
  coverUrl?: string | null;
  albumTitle?: string | null;
  qualityBitrate?: number;
  slug?: string;
}

interface PlayerApi {
  state: PlayerState;
  queue: PlayerTrack[];
  current: PlayerTrack | null;
  /** Transient message (e.g. resumed on another device); auto-clears. */
  notice: string | null;
  error: string | null;
  playQueue(tracks: PlayerTrack[], startIndex?: number): void;
  playTrack(track: PlayerTrack, list?: PlayerTrack[]): void;
  playAt(queueIndex: number): void;
  toggle(): void;
  pause(): void;
  resume(): void;
  stop(): void;
  next(): void;
  prev(): void;
  seek(seconds: number): void;
  skipBy(seconds: number): void;
  setShuffle(on: boolean): void;
  setRepeat(mode: RepeatMode): void;
  setRate(rate: number): void;
  /** Play a specific quality tier for the current track. */
  setSourceOverride(url: string | null): void;
  moveInQueue(fromId: string, toId: string): void;
  nudgeInQueue(id: string, dir: -1 | 1): void;
  removeFromQueue(id: string): void;
  /** Natural end of a track. Returning true claims the event (the caller advances). */
  onEnded(listener: () => boolean | void): () => void;
}

const PlayerCtx = createContext<PlayerApi | null>(null);

/** Subscribe a page/component to the global player. */
export function usePlayer(): PlayerApi {
  const ctx = useContext(PlayerCtx);
  if (!ctx) throw new Error('usePlayer must be used inside <PlayerProvider>');
  return ctx;
}

const readToken = (): string | null => {
  try { return localStorage.getItem('jm_token'); } catch { return null; }
};

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const { t } = useLocale();
  /** Long-lived listeners read the latest translator without re-subscribing. */
  const tRef = useRef(t);
  tRef.current = t;

  const engineRef = useRef<PlayerEngine | null>(null);
  if (!engineRef.current) engineRef.current = new PlayerEngine();
  const engine = engineRef.current;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [state, setState] = useState<PlayerState>(() => engine.getState());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [rate, setRateState] = useState(1);
  /** Quality-tier override, tied to the track it was chosen for. */
  const [override, setOverride] = useState<{ trackId: string; url: string } | null>(null);

  /** Position to apply once the new source reports metadata (sync resume). */
  const pendingSeekRef = useRef<number | null>(null);
  /** Suppresses the resume play-event: restoring a session is not a listen. */
  const lastRecordedRef = useRef<string | null>(null);
  /** DeviceSync must not overwrite the server before the pull has finished. */
  const syncReadyRef = useRef(false);
  const endedListenersRef = useRef(new Set<() => boolean | void>());
  const skipByRef = useRef<(seconds: number) => void>(() => {});

  useEffect(() => engine.subscribe(setState), [engine]);

  // ── auth changes (login/logout happens on the home page) ────────────────
  useEffect(() => {
    const sync = () => setToken(readToken());
    sync();
    window.addEventListener('jm-auth-changed', sync);
    return () => window.removeEventListener('jm-auth-changed', sync);
  }, []);

  const queue = state.queue as PlayerTrack[];
  const current = state.index >= 0 ? queue[state.index] ?? null : null;
  const currentId = current?.id ?? null;
  const effectiveSource = current && override?.trackId === current.id ? override.url : current?.streamUrl;
  const resolvedSource = current ? resolveStreamUrl(effectiveSource ?? current.streamUrl, API) : null;

  // ── source loading ──────────────────────────────────────────────────────
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    if (!current || !resolvedSource) {
      a.pause();
      a.removeAttribute('src');
      a.removeAttribute('data-jm-track');
      lastRecordedRef.current = null;
      return;
    }
    const key = `${current.id}|${resolvedSource}`;
    if (a.dataset.jmTrack === key) return;
    a.dataset.jmTrack = key;

    const seekTo = pendingSeekRef.current;
    pendingSeekRef.current = null;
    a.src = resolvedSource;
    a.load();
    if (seekTo != null && Number.isFinite(seekTo)) {
      const apply = () => {
        if (a.dataset.jmTrack !== key) return; // source changed before metadata arrived
        try { a.currentTime = Math.max(0, seekTo); } catch { /* metadata race */ }
      };
      if (a.readyState >= 1) apply();
      else a.addEventListener('loadedmetadata', apply, { once: true });
    }

    // A resumed session restores the track without counting as a new play.
    if (lastRecordedRef.current !== current.id) {
      lastRecordedRef.current = current.id;
      const auth = readToken();
      let profileId: string | undefined;
      try { profileId = localStorage.getItem('jm_profile') || undefined; } catch { /* storage blocked */ }
      void fetch(`${API}/api/v1/tracks/${current.id}/plays`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
        body: JSON.stringify({ profileId }),
      }).catch(() => {});
    }

    if ('mediaSession' in navigator) {
      const cover = current.coverUrl
        ? (current.coverUrl.startsWith('/api/') ? resolveStreamUrl(current.coverUrl, API) : current.coverUrl)
        : undefined;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: current.title,
        artist: current.artistName,
        album: current.albumTitle ?? tRef.current('appName'),
        artwork: cover ? [{ src: cover, sizes: '256x256' }] : [],
      });
    }
  }, [current, resolvedSource]);

  // ── transport ← engine ──────────────────────────────────────────────────
  useEffect(() => {
    const a = audioRef.current;
    if (!a || !currentId) return;
    if (state.playing) {
      if (a.paused) {
        void a.play().catch((err: DOMException) => {
          engine.pause();
          // Autoplay policy blocks resume without a gesture — stay paused quietly.
          if (err?.name !== 'NotAllowedError') setError(tRef.current('streamPlayFailed'));
        });
      }
    } else if (!a.paused) {
      a.pause();
    }
  }, [state.playing, currentId, engine]);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.playbackRate = rate;
    (a as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
  }, [rate, currentId]);

  // ── audio element events + media session (attached once) ────────────────
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;

    const onTime = () => { if (!a.seeking) engine.setPosition(a.currentTime); };
    const onEnded = () => {
      let claimed = false;
      for (const listener of endedListenersRef.current) {
        if (listener() === true) claimed = true;
      }
      if (claimed) return; // the listener advances (shared room)
      const before = engine.current()?.id;
      engine.next(true);
      if (engine.current()?.id === before && engine.getState().playing) {
        a.currentTime = 0; // repeat-one
        void a.play().catch(() => {});
      }
    };
    const onError = () => {
      engine.pause();
      setError(tRef.current('streamUnplayable'));
    };

    a.addEventListener('timeupdate', onTime);
    a.addEventListener('ended', onEnded);
    a.addEventListener('error', onError);

    if ('mediaSession' in navigator) {
      navigator.mediaSession.setActionHandler('play', () => engine.play());
      navigator.mediaSession.setActionHandler('pause', () => engine.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => engine.prev());
      navigator.mediaSession.setActionHandler('nexttrack', () => engine.next());
      navigator.mediaSession.setActionHandler('seekbackward', () => skipByRef.current(-15));
      navigator.mediaSession.setActionHandler('seekforward', () => skipByRef.current(15));
    }
    return () => {
      a.removeEventListener('timeupdate', onTime);
      a.removeEventListener('ended', onEnded);
      a.removeEventListener('error', onError);
    };
  }, [engine]);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(id);
  }, [notice]);

  // ── transport commands ──────────────────────────────────────────────────
  const playQueue = useCallback((tracks: PlayerTrack[], startIndex = 0) => {
    setError(null);
    engine.setQueue(tracks, startIndex);
    engine.play();
  }, [engine]);

  const playTrack = useCallback((track: PlayerTrack, list?: PlayerTrack[]) => {
    setError(null);
    const source = list && list.length ? list : [track];
    const index = source.findIndex((x) => x.id === track.id);
    if (index >= 0) {
      engine.setQueue(source, index);
      engine.play();
    } else {
      engine.setQueue([track], 0);
      engine.play();
    }
  }, [engine]);

  const seek = useCallback((seconds: number) => {
    const a = audioRef.current;
    if (!a) return;
    const duration = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : (current?.duration ?? 0);
    const target = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
    a.currentTime = target;
    engine.setPosition(target);
  }, [engine, current?.duration]);

  const skipBy = useCallback((seconds: number) => {
    const a = audioRef.current;
    if (!a) return;
    seek(a.currentTime + seconds);
  }, [seek]);
  skipByRef.current = skipBy;

  const api = useMemo<PlayerApi>(() => {
    const indexOf = (id: string) => engine.getState().queue.findIndex((t) => t.id === id);
    return {
      state,
      queue,
      current,
      notice,
      error,
      playQueue,
      playTrack,
      playAt: (index) => engine.playAt(index),
      toggle: () => (engine.getState().playing ? engine.pause() : engine.play()),
      pause: () => engine.pause(),
      resume: () => engine.play(),
      stop: () => { setError(null); engine.pause(); engine.setQueue([]); },
      next: () => engine.next(),
      prev: () => engine.prev(),
      seek,
      skipBy,
      setShuffle: (on) => engine.setShuffle(on),
      setRepeat: (mode) => engine.setRepeat(mode),
      setRate: (value) => setRateState(value),
      setSourceOverride: (url) => {
        const id = engine.current()?.id;
        setOverride(url && id ? { trackId: id, url } : null);
      },
      moveInQueue: (fromId, toId) => {
        const from = indexOf(fromId);
        const to = indexOf(toId);
        if (from >= 0 && to >= 0) engine.move(from, to);
      },
      nudgeInQueue: (id, dir) => {
        const from = indexOf(id);
        if (from >= 0) engine.move(from, from + dir);
      },
      removeFromQueue: (id) => {
        const index = indexOf(id);
        if (index >= 0) engine.removeAt(index);
      },
      onEnded: (listener) => {
        endedListenersRef.current.add(listener);
        return () => { endedListenersRef.current.delete(listener); };
      },
    };
  }, [state, queue, current, notice, error, playQueue, playTrack, seek, skipBy, engine]);

  // ── DeviceSync: pull once per session, then push debounced + periodically ─
  useEffect(() => {
    if (!token) { syncReadyRef.current = false; return; }
    syncReadyRef.current = false;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`${API}/api/v1/sync`, { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) return;
        const { snapshot } = (await res.json()) as { snapshot: SyncSnapshot | null };
        if (!snapshot?.trackId) return;
        const ids = (snapshot.queueIds?.length ? snapshot.queueIds : [snapshot.trackId]).slice(0, 100);
        const tracksRes = await fetch(`${API}/api/v1/tracks?ids=${encodeURIComponent(ids.join(','))}`);
        if (!tracksRes.ok) return;
        const { tracks } = (await tracksRes.json()) as { tracks: PlayerTrack[] };
        const byId = new Map<string, PlayerTrack>(tracks.map((t) => [t.id, t]));
        if (!byId.has(snapshot.trackId)) return;
        // A page may have queued something before this pull finished (e.g. the
        // room page). An explicit choice wins over the last device's session.
        if (engine.getState().queue.length > 0) return;
        pendingSeekRef.current = Number.isFinite(snapshot.position) ? snapshot.position : 0;
        lastRecordedRef.current = snapshot.trackId;
        engine.restore(snapshot, byId as Map<string, EngineTrack>);
        setNotice(tRef.current('resumedFromDevice'));
      } catch { /* offline: keep the local session */ } finally {
        if (!cancelled) syncReadyRef.current = true;
      }
    })();
    return () => { cancelled = true; };
  }, [token, engine]);

  const pushSync = useCallback(() => {
    if (!token || !syncReadyRef.current) return;
    const s = engine.getState();
    void fetch(`${API}/api/v1/sync`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        trackId: engine.current()?.id ?? null,
        position: s.position,
        playing: s.playing,
        shuffle: s.shuffle,
        repeat: s.repeat,
        queueIds: s.queue.slice(0, 100).map((t) => t.id),
      }),
    }).catch(() => {});
  }, [token, engine]);

  useEffect(() => {
    if (!token) return;
    const id = setTimeout(pushSync, 800);
    return () => clearTimeout(id);
  }, [token, pushSync, state.queue, state.index, state.playing, state.shuffle, state.repeat]);

  useEffect(() => {
    if (!token) return;
    const id = setInterval(pushSync, 10000);
    return () => clearInterval(id);
  }, [token, pushSync]);

  return (
    <PlayerCtx.Provider value={api}>
      {children}
      <audio ref={audioRef} preload="metadata" hidden />
    </PlayerCtx.Provider>
  );
}
