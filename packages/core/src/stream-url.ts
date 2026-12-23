/**
 * Stream URLs come in two shapes: local imports store an API-relative path
 * (`/api/v1/media/<slug>`), every external source stores an absolute URL. The
 * player must resolve both against the right origin — otherwise a relative path
 * silently resolves against the web origin and 404s.
 */
export function resolveStreamUrl(url: string, apiBase: string): string {
  if (!url) return url;
  // Any scheme (https:, data:, blob:) is already resolvable as-is.
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  // Protocol-relative URLs inherit the scheme of the page — which here means the
  // API base's scheme. Forcing https broke self-hosting over plain http.
  if (url.startsWith('//')) {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(apiBase)?.[1] ?? 'https';
    return `${scheme}:${url}`;
  }
  const base = apiBase.replace(/\/+$/, '');
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

/**
 * The stream proxy path for a track — the API resolves the real source (local
 * file or remote host), so the browser only ever asks its own server.
 *
 * That is what makes Web Audio legal: a cross-origin `<audio>` with no CORS
 * headers is a tainted source, and an AudioNode fed by one outputs silence. It
 * also gives offline pinning one stable cache key per track, whatever the
 * upstream host does to its URLs.
 */
export function streamProxyPath(trackId: string, variantId?: string | null): string {
  const base = `/api/v1/stream/${encodeURIComponent(trackId)}`;
  // The variant lives in the PATH, never in a query: the free CDN in front of
  // the player drops query strings, so `?variant=v9` silently served the
  // default file instead of the requested tier. The API still answers the
  // legacy `?variant=` form for clients that shipped before this change.
  return variantId ? `${base}/variant/${encodeURIComponent(variantId)}` : base;
}

/** The absolute proxy URL an `<audio>` element or the service worker should use. */
export function streamProxyUrl(trackId: string, apiBase: string, variantId?: string | null): string {
  return resolveStreamUrl(streamProxyPath(trackId, variantId), apiBase);
}

/**
 * The server-derived Hot/CDN URL for a track, if it is safe to hand straight
 * to a media element: absolute http(s), no query string (the free CDN drops
 * queries, so a URL with one would silently play the wrong thing), and the
 * caller has not asked for a variant or the gateway fallback.
 */
export function pickDirectPlaybackUrl(
  playbackUrl: string | null | undefined,
  options?: { variantId?: string | null; fallback?: boolean; preferHot?: boolean },
): string | null {
  if (!options?.preferHot) return null;
  if (options.variantId || options.fallback) return null;
  if (typeof playbackUrl !== 'string') return null;
  const url = playbackUrl.trim();
  if (!/^https?:\/\/[^\s?#]+$/i.test(url)) return null;
  return url;
}
