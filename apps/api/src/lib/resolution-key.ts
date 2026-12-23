/**
 * The `StreamResolution.query` key for a track's stream URL.
 *
 * Two writers feed that table and each owns its own key space:
 *   - the YouTube id path stores `yt:<videoId>`
 *   - the fallback/resolver path stores the lowercased search text
 * A reader that assumes one shape misses the other, so the key is derived from
 * the URL itself (which is what a track row carries) instead of from an
 * assumption about which route produced it. A direct http(s) stream has no
 * resolver key at all.
 */
export function resolutionKeyFor(streamUrl: string): string | null {
  try {
    const url = new URL(streamUrl, 'https://resolver.invalid');
    const path = url.pathname;
    const idRoute = /^\/api\/v1\/discover\/yt-stream(?:\/([^/]+))?$/.exec(path);
    const searchRoute = /^\/api\/v1\/discover\/(?:yt-search|yt-search-stream)(?:\/([^/]+))?$/.exec(path);
    if (idRoute) {
      const id = idRoute[1] ? decodeURIComponent(idRoute[1]) : url.searchParams.get('id');
      return id ? `yt:${id}` : null;
    }
    if (searchRoute) {
      const query = searchRoute[1] ? decodeURIComponent(searchRoute[1]) : url.searchParams.get('q');
      return query?.trim().toLowerCase() || null;
    }
  } catch { /* malformed URL/encoding has no lookup key */ }
  return null;
}
