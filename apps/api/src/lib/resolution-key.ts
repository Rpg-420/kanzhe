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
  const qs = streamUrl.split('?')[1];
  if (!qs) return null;
  const params = new URLSearchParams(qs);
  const id = params.get('id');
  if (id) return `yt:${id}`;
  const q = params.get('q');
  if (q && q.trim()) return q.trim().toLowerCase();
  return null;
}
