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
  return variantId ? `${base}?variant=${encodeURIComponent(variantId)}` : base;
}

/** The absolute proxy URL an `<audio>` element or the service worker should use. */
export function streamProxyUrl(trackId: string, apiBase: string, variantId?: string | null): string {
  return resolveStreamUrl(streamProxyPath(trackId, variantId), apiBase);
}
