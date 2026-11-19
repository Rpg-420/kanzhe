/**
 * Media routing — which URL a player hands to `<audio>` for one track.
 *
 * Some CDN hosts cannot be played from directly (Referer checks, no route to
 * them), so the operator lists them in the `mediaRouting` config and those
 * tracks are fetched through this API's `/stream/:id` gateway instead. Everyone
 * else keeps the plain `streamUrl`. The decision is pure string work, so it
 * lives here with tests — the web player only supplies the three inputs.
 */
import { resolveStreamUrl } from './stream-url';

/** Same ceiling as the API's validator: a bigger table is a mistake. */
export const MAX_ROUTING_HOSTS = 50;

/** RFC 1035/1123 label syntax, ≤253 chars total, lowercase only. */
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * The client-side mirror of the API's hostname rule (apps/api/src/lib/media-routing.ts).
 * The admin editor checks this before it sends, so `https://cdn.example.com/`
 * is refused instantly instead of after a round-trip — the server still decides.
 */
export function isBareHostname(value: string): boolean {
  return HOSTNAME.test(value);
}

/** A track as far as routing cares: an id and its absolute-or-relative source. */
export interface RoutedTrack {
  id: string;
  streamUrl?: string | null;
}

/** The lowercased hostname of an absolute http(s) URL, else null. */
export function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Clean an operator/API-supplied list: trim, lowercase, drop empties and
 * duplicates. Junk is ignored rather than thrown — a bad entry must not take
 * the whole table (and with it playback) down.
 */
export function normaliseRoutingHosts(hosts: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of hosts ?? []) {
    if (typeof raw !== 'string') continue;
    const host = raw.trim().toLowerCase();
    if (!host || seen.has(host) || !isBareHostname(host)) continue;
    seen.add(host);
    out.push(host);
    if (out.length >= MAX_ROUTING_HOSTS) break;
  }
  return out;
}

const absoluteScheme = /^[a-z][a-z0-9+.-]*:/i;

/** `API_BASE/api/v1/stream/<id>` — absolute when a base is configured. */
function gatewayUrl(trackId: string, apiBase: string): string {
  return resolveStreamUrl(`/api/v1/stream/${encodeURIComponent(trackId)}`, apiBase);
}

/**
 * The URL to play for `track`:
 *
 * - an absolute `streamUrl` whose host is in `routingHosts` → the gateway path;
 * - any other absolute URL → unchanged (direct from its CDN);
 * - a relative `/api/...` path → resolved against the API, path untouched;
 * - an unparsable absolute URL (or `data:`/`blob:`) → unchanged;
 * - no `streamUrl` at all → the gateway, which is the only thing that can
 *   resolve the id server-side.
 */
export function resolvePlaybackUrl(
  track: RoutedTrack,
  routingHosts: readonly string[] | null | undefined,
  apiBase: string,
): string {
  const streamUrl = typeof track.streamUrl === 'string' ? track.streamUrl.trim() : '';
  if (!streamUrl) return gatewayUrl(track.id, apiBase);

  // Protocol-relative URLs inherit the page scheme but still name a host.
  if (streamUrl.startsWith('//')) {
    const host = hostOf(`https:${streamUrl}`);
    return host && normaliseRoutingHosts(routingHosts).includes(host)
      ? gatewayUrl(track.id, apiBase)
      : streamUrl;
  }

  if (absoluteScheme.test(streamUrl)) {
    const host = hostOf(streamUrl);
    // data:, blob: or something `new URL` refuses: nothing to match a host
    // against, so hand the string over as the caller wrote it.
    if (!host) return streamUrl;
    return normaliseRoutingHosts(routingHosts).includes(host)
      ? gatewayUrl(track.id, apiBase)
      : streamUrl;
  }

  // A relative media path belongs to this API already; only the origin changes.
  return resolveStreamUrl(streamUrl, apiBase);
}
