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
  // Protocol-relative URLs inherit the page scheme.
  if (url.startsWith('//')) return `https:${url}`;
  const base = apiBase.replace(/\/+$/, '');
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}
