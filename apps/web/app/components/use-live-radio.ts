'use client';

/**
 * Shared live-radio state for the Kanzhe Pro home and /radio page.
 *
 * The station list endpoint is light (current track + 3 upcoming per station),
 * so it can be polled every 30 seconds. The playable queue comes from
 * `/radio/stations/:slug` only at the moment the listener tunes in, and the
 * player opens that queue at the second the station is really on air — the
 * listener joins the live broadcast instead of starting the song from 0:00.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { toPlayerTrack, usePlayer } from '../player';
import { showToast } from './kanzhe-ui';

export interface LiveRadioTrack {
  id: string;
  slug?: string | null;
  title: string;
  artistName: string;
  coverUrl?: string | null;
  streamUrl?: string;
  duration?: number;
  genre?: string | null;
  albumTitle?: string | null;
}

export interface LiveStation {
  slug: string;
  nameFa: string;
  nameEn: string;
  subtitleFa: string;
  subtitleEn: string;
  color: string;
  tagsFa: string[];
  tagsEn: string[];
  dayparts: string[];
  trackCount: number;
  listeners: number;
  currentTrack: LiveRadioTrack | null;
  elapsedSeconds: number;
  upNext: LiveRadioTrack[];
}

interface StationsResponse {
  stations?: LiveStation[];
  serverTimeMs?: number;
}

interface StationDetail extends LiveStation {
  queue: LiveRadioTrack[];
}

interface StationDetailResponse {
  station?: StationDetail;
  serverTimeMs?: number;
}

export type LiveRadioStatus = 'idle' | 'loading' | 'ok' | 'error';

const POLL_MS = 30_000;
const HEARTBEAT_MS = 25_000;
/** Small allowance for the response's transit so the join lands on the live second. */
const TRANSIT_PAD_SECONDS = 0.25;
/** A station that flows for hours must still resolve, so cap the rollover walk. */
const MAX_ROLLOVER = 12;

export interface LiveResolution {
  track: LiveRadioTrack | null;
  elapsed: number;
  /** What plays after the resolved track (current list minus consumed rows). */
  next: LiveRadioTrack[];
}

/**
 * Between 30-second polls the station clock keeps moving. When the current
 * track ends, walk into `upNext` so a progress bar or «بعدی» label never sits
 * at 100% of a song that finished twenty seconds ago.
 */
export function resolveStationLive(
  station: Pick<LiveStation, 'currentTrack' | 'upNext' | 'elapsedSeconds'>,
  elapsedNow: number,
): LiveResolution {
  const list = [station.currentTrack, ...(station.upNext ?? [])].filter(
    (t): t is LiveRadioTrack => Boolean(t),
  );
  if (list.length === 0) return { track: null, elapsed: 0, next: [] };
  let i = 0;
  let e = Math.max(0, elapsedNow);
  while (i < list.length - 1 && i < MAX_ROLLOVER) {
    const dur = Number(list[i]!.duration) || 0;
    if (dur <= 0 || e < dur) break;
    e -= dur;
    i += 1;
  }
  const track = list[i]!;
  const dur = Number(track.duration) || 0;
  if (dur > 0) e = Math.min(e, dur);
  return { track, elapsed: e, next: list.slice(i + 1) };
}

export type TehranDaypart = 'morning' | 'afternoon' | 'evening' | 'night';

export function tehranDaypart(nowMs = Date.now()): TehranDaypart {
  try {
    const hour = Number(
      new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tehran', hour: 'numeric', hour12: false })
        .format(new Date(nowMs)),
    );
    if (hour >= 5 && hour < 12) return 'morning';
    if (hour >= 12 && hour < 17) return 'afternoon';
    if (hour >= 17 && hour < 20) return 'evening';
    return 'night';
  } catch {
    return 'night';
  }
}

export const DAYPART_LABEL_FA: Record<TehranDaypart, string> = {
  morning: 'صبح',
  afternoon: 'بعدازظهر',
  evening: 'عصر',
  night: 'شب',
};

function readClientId(): string {
  try {
    const existing = localStorage.getItem('jm_radio_client');
    if (existing) return existing;
  } catch { /* storage blocked */ }
  let id = '';
  try {
    id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem('jm_radio_client', id);
  } catch {
    id = id || `r-${Math.random().toString(36).slice(2, 12)}`;
  }
  return id;
}

export interface UseLiveRadioOptions {
  /** Tick `nowMs` every second so live progress bars move (off on the home page). */
  tick?: boolean;
}

export function useLiveRadio(options: UseLiveRadioOptions = {}) {
  const { tick = false } = options;
  const player = usePlayer();
  const { current, state } = player;

  const [stations, setStations] = useState<LiveStation[]>([]);
  const [status, setStatus] = useState<LiveRadioStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  /** Server clock skew + base timestamp of the last station list response. */
  const clockRef = useRef<{ baseMs: number; skewMs: number }>({ baseMs: 0, skewMs: 0 });
  /** What the tuned station's player queue looked like, to tell "still tuned in". */
  const tunedRef = useRef<{ slug: string; ids: Set<string> } | null>(null);
  const clientIdRef = useRef<string>('');
  const busyRef = useRef(false);

  const retry = useCallback(() => setNonce((n) => n + 1), []);

  // ── light list: load once, then poll while the page is visible ──────────
  useEffect(() => {
    let cancelled = false;
    const load = async (silent: boolean) => {
      if (!silent) setStatus((prev) => (prev === 'ok' ? prev : 'loading'));
      const res = await api.get<StationsResponse>('/radio/stations');
      if (cancelled) return;
      if (res.ok && Array.isArray(res.data?.stations)) {
        setStations(res.data.stations);
        const baseMs = typeof res.data.serverTimeMs === 'number' ? res.data.serverTimeMs : Date.now();
        clockRef.current = { baseMs, skewMs: baseMs - Date.now() };
        setStatus('ok');
        setError(null);
      } else if (!silent) {
        setStatus('error');
        setError(res.error || null);
      }
    };
    void load(false);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [nonce]);

  useEffect(() => {
    if (!tick) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [tick]);

  /**
   * Seconds the station has been playing its current track at `atMs`. `station`
   * must come from the list response whose server time was `baseMs`.
   */
  const elapsedAt = useCallback((station: Pick<LiveStation, 'elapsedSeconds'>, atMs: number) => {
    const { baseMs, skewMs } = clockRef.current;
    const listBase = baseMs || atMs;
    const serverNow = atMs + skewMs;
    return Math.max(0, station.elapsedSeconds + (serverNow - listBase) / 1000);
  }, []);

  const stationQueueActive = useCallback(
    (slug: string) => {
      const tuned = tunedRef.current;
      return Boolean(
        tuned &&
        tuned.slug === slug &&
        current &&
        tuned.ids.has(current.id),
      );
    },
    [current],
  );

  const sendHeartbeat = useCallback(async (slug: string) => {
    if (!clientIdRef.current) clientIdRef.current = readClientId();
    const res = await api.post<{ listeners?: number }>(
      `/radio/stations/${encodeURIComponent(slug)}/listen`,
      { clientId: clientIdRef.current },
    );
    if (res.ok && typeof res.data?.listeners === 'number') {
      const listeners = res.data.listeners;
      setStations((prev) =>
        prev.map((s) => (s.slug === slug && s.listeners !== listeners ? { ...s, listeners } : s)),
      );
    }
  }, []);

  const tuneIn = useCallback(async (slug: string): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusySlug(slug);
    try {
      const res = await api.get<StationDetailResponse>(
        `/radio/stations/${encodeURIComponent(slug)}`,
      );
      const station = res.data?.station;
      if (!res.ok || !station) {
        showToast(res.error || 'اتصال به ایستگاه برقرار نشد؛ دوباره تلاش کن');
        return false;
      }
      const rows = station.queue?.length
        ? station.queue
        : station.currentTrack
          ? [station.currentTrack]
          : [];
      const playlist = rows.map((t) => toPlayerTrack(t));
      if (playlist.length === 0) {
        showToast('این ایستگاه هنوز آهنگی برای پخش ندارد');
        return false;
      }
      // Resolve the live row right now: if the current song ended while the
      // response was in transit, start inside the next one instead of at 0:00
      // of a finished track.
      const resolved = resolveStationLive(station, (station.elapsedSeconds ?? 0) + TRANSIT_PAD_SECONDS);
      const resolvedIndex = resolved.track
        ? playlist.findIndex((t) => t.id === resolved.track!.id)
        : -1;
      const startIndex = resolvedIndex >= 0 ? resolvedIndex : 0;
      const startAt = resolvedIndex >= 0 ? resolved.elapsed : 0;

      tunedRef.current = { slug, ids: new Set(playlist.map((t) => t.id)) };
      // A live station loops its own cycle; without this the player's endless
      // radio would append unrelated /tracks/:id/similar rows at the queue end.
      player.setRepeat('all');
      player.playQueue(playlist, startIndex, startAt);
      setActiveSlug(slug);
      void sendHeartbeat(slug);
      return true;
    } finally {
      busyRef.current = false;
      setBusySlug(null);
    }
  }, [player, sendHeartbeat]);

  const toggleStation = useCallback(async (slug: string) => {
    const tuned = stationQueueActive(slug);
    if (tuned && state.playing) {
      player.pause();
      return;
    }
    // Not tuned, paused, or another station: (re)join at the live second.
    await tuneIn(slug);
  }, [player, state.playing, stationQueueActive, tuneIn]);

  // Keep the listener count honest while a station is actually audible.
  const tunedSlug = activeSlug && stationQueueActive(activeSlug) ? activeSlug : null;
  const tunedPlaying = tunedSlug !== null && state.playing;
  useEffect(() => {
    if (!tunedSlug || !tunedPlaying) return;
    void sendHeartbeat(tunedSlug);
    const timer = window.setInterval(() => {
      void sendHeartbeat(tunedSlug);
    }, HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [tunedSlug, tunedPlaying, sendHeartbeat]);

  const isStationTuned = useCallback(
    (slug: string) => activeSlug === slug && stationQueueActive(slug),
    [activeSlug, stationQueueActive],
  );

  /** True only while the player is audible on this exact station. */
  const isStationPlaying = useCallback(
    (slug: string) => isStationTuned(slug) && state.playing,
    [isStationTuned, state.playing],
  );

  return {
    stations,
    status,
    error,
    retry,
    activeSlug: tunedSlug,
    busySlug,
    nowMs,
    elapsedAt,
    isStationTuned,
    isStationPlaying,
    tuneIn,
    toggleStation,
  };
}
