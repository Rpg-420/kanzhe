/**
 * One place for the mobile app's server address.
 *
 * Uses EXPO_PUBLIC_API_URL as the build-time default and allows a runtime
 * override stored in SecureStore (from SetupScreen) so physical devices can
 * switch to a LAN/cloud server without rebuilding the bundle.
 *
 * A shipped APK must never boot into "enter your server address" because the
 * build machine happened to have no env var (EAS, CI, or a Metro transform
 * cache warmed by an earlier debug build), so `app.json` carries the same
 * default in `extra.apiUrl` and is used as the fallback.
 */
import * as SecureStore from 'expo-secure-store';
import { invalidateAsyncGeneration } from './async-generation';
import Constants from 'expo-constants';

const extraUrl = ((Constants.expoConfig?.extra ?? {}) as { apiUrl?: string }).apiUrl ?? '';
const rawEnv = process.env.EXPO_PUBLIC_API_URL || extraUrl;
const rawStreamCdn = process.env.EXPO_PUBLIC_STREAM_CDN_URL ?? '';
const SERVER_URL_KEY = 'jm_server_url';

let activeBase = rawEnv.replace(/\/+$/, '');
let activeStreamCdn = /^https?:\/\//i.test(rawStreamCdn.trim()) ? rawStreamCdn.trim().replace(/\/+$/, '') : '';

/** Base origin without a trailing slash ('' when unset). */
export const API = activeBase;

export const isConfigured = activeBase.length > 0;

export function getApiBase(): string {
  return activeBase;
}

export function isApiConfigured(): boolean {
  return activeBase.length > 0;
}

/**
 * A saved address that no longer answers used to be permanent: every request
 * failed, the cached catalogue still painted, and the app looked broken with no
 * way back (the setup screen is only reachable from settings). Boot now checks
 * the saved address when it differs from the built-in default and falls back to
 * the default when it is dead — the address is only dropped if the default
 * actually answers, so a self-hosted server that is merely asleep is kept.
 */


export async function loadRuntimeApiUrl(): Promise<string> {
  let saved: string | null = null;
  try {
    saved = await SecureStore.getItemAsync(SERVER_URL_KEY);
  } catch { /* ignore */ }
  const clean = saved && /^https?:\/\//i.test(saved.trim()) ? saved.trim().replace(/\/+$/, '') : '';
  if (!clean) return activeBase;

  activeBase = clean;
  // The common case (header default) costs nothing: no probe, no delay.
  if (clean === rawEnv.replace(/\/+$/, '')) return activeBase;

  // An unreachable saved server is not authority to send its credentials elsewhere.
  // Keep its identity until the listener explicitly signs out and chooses a new one.
  return activeBase;
}

/** Forget a saved server override (logout on a shared device). */
export async function clearRuntimeApiUrl(): Promise<void> {
  // Signout does not silently switch tenants; Setup performs explicit changes.
  invalidateAsyncGeneration();
  activeStreamCdn = '';
}

export async function setRuntimeApiUrl(nextUrl: string): Promise<string> {
  const clean = nextUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(clean)) {
    throw new Error('آدرس باید با http:// یا https:// شروع شود');
  }
  if (clean !== activeBase) {
    if (await SecureStore.getItemAsync('jm_token')) throw new Error('برای تغییر سرور ابتدا از حساب خارج شوید');
    const { clearOfflineCaches } = await import('./features/offline/offline-cache');
    const { clearOfflineActions } = await import('../offline-actions');
    await Promise.all([clearOfflineCaches(), clearOfflineActions()]);
    activeStreamCdn = '';
    invalidateAsyncGeneration();
  }
  activeBase = clean;
  await SecureStore.setItemAsync(SERVER_URL_KEY, clean).catch(() => undefined);
  return activeBase;
}

export function apiUrl(path: string | null | undefined): string {
  if (!path) return activeBase;
  return `${activeBase}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Media URLs may already be absolute; the proxy path is relative. */
export function absoluteUrl(url: string | null | undefined): string {
  if (!url) return '';
  return /^https?:\/\//i.test(url) ? url : apiUrl(url);
}

export function setStreamCdnUrl(nextUrl: string | null | undefined): void {
  const clean = (nextUrl ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(clean)) {
    activeStreamCdn = clean;
  } else {
    activeStreamCdn = /^https?:\/\//i.test(rawStreamCdn.trim()) ? rawStreamCdn.trim().replace(/\/+$/, '') : '';
  }
}

/**
 * Read the operator's stream CDN from the public config endpoint.
 *
 * The web app learns `streamCdnUrl` from /config; the phone never asked, so a
 * CDN configured on the server did nothing for mobile listeners. One request at
 * startup, best-effort.
 */
export async function syncStreamRouting(): Promise<void> {
  try {
    const res = await fetch(apiUrl('/api/v1/config'), { headers: { 'Cache-Control': 'no-cache' } });
    if (!res.ok) return;
    const data = (await res.json()) as { streamCdnUrl?: string | null };
    setStreamCdnUrl(typeof data.streamCdnUrl === 'string' ? data.streamCdnUrl : null);
  } catch { /* keep the bundled default */ }
}

export function getStreamCdnUrl(): string {
  return activeStreamCdn;
}

/** Resolve stream or direct download URL through the CDN when configured. */
export function trackStreamUrl(track: { id: string; streamUrl: string; playbackUrl?: string | null }): string {
  if (track.streamUrl.startsWith('file://')) return track.streamUrl;
  // Storage-plan Hot bridge: the API includes `playbackUrl` only when the
  // operator enabled it and the track has a verified Hot replica. It is a
  // query-free absolute URL, so prefer it; older payloads simply lack the field
  // and keep the gateway/CDN behaviour below.
  if (
    typeof track.playbackUrl === 'string'
    && /^https?:\/\/[^\s?#]+$/i.test(track.playbackUrl)
    && !track.id.startsWith('pod-')
    && !track.id.startsWith('preview-')
    && !track.streamUrl.startsWith('/api/v1/discover/')
  ) {
    return track.playbackUrl;
  }
  const isPodcast = track.id.startsWith('pod-');
  // Online Discover hits are synthetic `preview-<id>` rows: they have no
  // catalogue row behind them, so `/stream/preview-...` can only 404. Their
  // streamUrl is either a resolver path or a direct preview URL — play that.
  const isPreview = track.id.startsWith('preview-');
  const isResolver = track.streamUrl.startsWith('/api/v1/discover/');
  if (activeStreamCdn) {
    if (isResolver || isPreview) {
      // Resolver routes carry a path/query the CDN edge rewrites, so play them
      // from the API directly (the CDN would return 400).
      return absoluteUrl(track.streamUrl);
    }
    if (isPodcast) {
      return track.streamUrl.startsWith('/') ? `${activeStreamCdn}${track.streamUrl}` : track.streamUrl;
    }
    return `${activeStreamCdn}/api/v1/stream/${encodeURIComponent(track.id)}`;
  }
  // A third-party audio URL is not a stable endpoint: those hosts rotate paths,
  // reject requests without a browser UA and throttle from phone carriers — the
  // field failures were all "this stream did not play" on exactly these rows.
  // Relay through our own /stream/:id instead: it forwards Range, retries, and
  // caches the file on the server after the second play, so repeat listens never
  // touch the remote host again.
  if (!isPodcast && !isResolver && !isPreview && /^https?:\/\//i.test(track.streamUrl)) {
    return apiUrl(`/api/v1/stream/${encodeURIComponent(track.id)}`);
  }
  return absoluteUrl(track.streamUrl);
}

export const STORAGE_KEYS = {
  token: 'jm_token',
} as const;
