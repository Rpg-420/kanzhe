'use client';

/**
 * The operator's media-routing table, read once per session.
 *
 * `/config` is public and changes rarely, so the whole client shares one
 * module-level copy: the player needs it before it can decide between a track's
 * own CDN URL and the `/stream/:id` gateway, and a per-render fetch would put a
 * request in front of every play. A window `focus` revalidates it, but at most
 * once a minute — coming back to the tab must not hammer the API.
 *
 * `mode` is the part that keeps behaviour safe: **`proxy` is the default and
 * means "everything through `/stream/:id`"** — what every deployment did before
 * routing existed, and the only mode that works against a CDN without
 * `Access-Control-Allow-Origin` (the audio graph needs CORS). `direct` hands the
 * player the CDN URL unless the host is listed.
 *
 * When the read fails the cached table is kept (proxy/empty at cold start).
 */
import { useEffect, useState } from 'react';
import { normaliseRoutingHosts, pickDirectPlaybackUrl, resolvePlaybackUrl, streamProxyUrl } from '@kanzhe/core';
import { api } from './api';

export type PlaybackMode = 'proxy' | 'direct';

export interface RoutingConfig {
  mode: PlaybackMode;
  /** Hosts that must still go through the gateway when `mode` is `direct`. */
  hosts: string[];
  /** Optional CDN origin dedicated to streaming and downloading audio. */
  streamCdnUrl: string | null;
  /**
   * Storage-plan Hot bridge (docs/STORAGE-CDN-PLAN-FA.md §3). Off by default;
   * when the API sends `mediaRouting.preferHot` the player prefers the
   * server-built `playbackUrl`, falls back to the gateway, and still honours
   * per-track variants through `/stream/:id/variant/:id`.
   */
  preferHot: boolean;
  /** Public flag: whether guests may pin audio for offline listening. */
  guestOfflineAllowed: boolean;
}

interface ConfigPayload {
  mediaRouting?: { hosts?: unknown; mode?: unknown; preferHot?: unknown };
  streamCdnUrl?: unknown;
  flags?: { guestOfflineAllowed?: unknown };
}

/** How stale the table may get before a focus event refetches it. */
const REVALIDATE_MS = 60_000;

function readEnvCdn(): string | null {
  const raw = (process.env.NEXT_PUBLIC_STREAM_CDN_URL ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(raw) ? raw : null;
}

const FALLBACK: RoutingConfig = { mode: 'proxy', hosts: [], streamCdnUrl: readEnvCdn(), preferHot: false, guestOfflineAllowed: true };

let cached: RoutingConfig | null = null;
let inflight: Promise<RoutingConfig> | null = null;
let lastLoadedAt = 0;

function readRouting(payload: ConfigPayload | null): RoutingConfig {
  const hosts = payload?.mediaRouting?.hosts;
  const mode = payload?.mediaRouting?.mode;
  const rawCdn = typeof payload?.streamCdnUrl === 'string' ? payload.streamCdnUrl.trim().replace(/\/+$/, '') : '';
  return {
    mode: mode === 'direct' ? 'direct' : 'proxy',
    hosts: Array.isArray(hosts)
      ? normaliseRoutingHosts(hosts.filter((h): h is string => typeof h === 'string'))
      : [],
    streamCdnUrl: /^https?:\/\//i.test(rawCdn) ? rawCdn : readEnvCdn(),
    preferHot: payload?.mediaRouting?.preferHot === true,
    guestOfflineAllowed: payload?.flags?.guestOfflineAllowed !== false,
  };
}

function same(a: RoutingConfig, b: RoutingConfig): boolean {
  return (
    a.mode === b.mode &&
    a.preferHot === b.preferHot &&
    a.guestOfflineAllowed === b.guestOfflineAllowed &&
    a.streamCdnUrl === b.streamCdnUrl &&
    a.hosts.length === b.hosts.length &&
    a.hosts.every((h, i) => h === b.hosts[i])
  );
}

/** Last known dedicated stream/download CDN origin (null when using API origin). */
export function cachedStreamCdn(): string | null {
  return cached?.streamCdnUrl ?? readEnvCdn();
}

/** The cached table, or the safe proxy default when `/config` has not answered yet. */
export function routingOrDefault(): RoutingConfig {
  return cached ?? { mode: 'proxy', hosts: [], streamCdnUrl: cachedStreamCdn(), preferHot: false, guestOfflineAllowed: true };
}

/**
 * Resolve the URL an `<audio>` element will request for a track. The player's
 * `sourceFor` and the offline-pin handler both go through this function, so the
 * key the service worker caches is always the URL playback actually uses —
 * including the stream CDN and `direct` routing table.
 */
export function resolveTrackSource(
  track: { id: string; streamUrl?: string | null; playbackUrl?: string | null },
  routing: RoutingConfig,
  apiBase: string,
  options?: { variantId?: string | null; fallback?: boolean; preferGateway?: boolean },
): string {
  // Resolver rows (/api/v1/discover/...) are proxied by our own /stream/:id and
  // the CDN in front of the player rejects those responses in the browser; play
  // them from the API origin instead. Direct-file rows keep the CDN.
  const isResolverRow = typeof track.streamUrl === 'string' && track.streamUrl.startsWith('/api/v1/discover/');
  const streamBase = !options?.fallback && routing.streamCdnUrl && !isResolverRow ? routing.streamCdnUrl : apiBase;
  // Offline pins must be cached same-origin by the service worker, so they pass
  // `preferGateway` and never jump to Hot.
  if (!options?.preferGateway) {
    const direct = pickDirectPlaybackUrl(track.playbackUrl, {
      preferHot: routing.preferHot,
      variantId: options?.variantId,
      fallback: options?.fallback,
    });
    if (direct) return direct;
  }
  if (options?.preferGateway) return streamProxyUrl(track.id, apiBase, options.variantId);
  if (options?.variantId) return streamProxyUrl(track.id, streamBase, options.variantId);
  if (routing.mode !== 'direct') return streamProxyUrl(track.id, streamBase);
  if (options?.fallback) return streamProxyUrl(track.id, apiBase);
  return resolvePlaybackUrl(track, routing.hosts, streamBase);
}

/** The last known table, or null before the first successful read. */
export function cachedRouting(): RoutingConfig | null {
  return cached;
}

/** Read `/config` once; concurrent callers share the in-flight request. */
export function loadRouting(force = false): Promise<RoutingConfig> {
  if (!force && cached !== null) return Promise.resolve(cached);
  if (inflight) return inflight;
  inflight = api
    .get<ConfigPayload>('/config')
    .then((res) => {
      if (res.ok) cached = readRouting(res.data);
      else if (cached === null) cached = { ...FALLBACK };
      lastLoadedAt = Date.now();
      return cached;
    })
    .catch(() => {
      if (cached === null) cached = { ...FALLBACK };
      return cached;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Focus revalidation, throttled to `REVALIDATE_MS`; null when it is too soon. */
export function revalidateRouting(): Promise<RoutingConfig> | null {
  if (cached === null) return loadRouting();
  if (Date.now() - lastLoadedAt < REVALIDATE_MS) return null;
  return loadRouting(true);
}

/** The routing table as React state — stable identity until it really changes. */
export function useRoutingConfig(): RoutingConfig {
  const [routing, setRouting] = useState<RoutingConfig>(() => cached ?? FALLBACK);
  useEffect(() => {
    let alive = true;
    const apply = (next: RoutingConfig) => {
      // Same contents, new object: keep the old reference so `sourceFor` (and the
      // deck's source effect) does not restart the stream for nothing.
      setRouting((prev) => (same(prev, next) ? prev : next));
    };
    void loadRouting().then((next) => { if (alive) apply(next); });
    const onFocus = () => {
      const pending = revalidateRouting();
      if (pending) void pending.then((next) => { if (alive) apply(next); });
    };
    window.addEventListener('focus', onFocus);
    return () => {
      alive = false;
      window.removeEventListener('focus', onFocus);
    };
  }, []);
  return routing;
}
