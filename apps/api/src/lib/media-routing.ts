/**
 * Media routing as data, not code (IDEAS-BACKLOG #13).
 *
 * Some CDN hosts cannot be played from directly — they check the `Referer`, or a
 * client has no route to them at all — so their streams have to be proxied
 * through this API's gateway instead of being handed to the player as an
 * absolute URL. Which hosts those are is an operator decision, so it lives in
 * the `Config` table under `mediaRouting: { hosts: [...] }` and is editable at
 * runtime; nothing here starts a proxy or fetches a URL.
 *
 * The validator is strict on purpose: a value like `https://cdn.example.com/`
 * (scheme, port or path smuggled into a hostname field) would silently never
 * match a request host, and an uppercase spelling would never equal the
 * lowercase `Host` header — both are rejected with a message instead of being
 * quietly "fixed" into something the operator did not write.
 */

/** The `Config` row this feature owns. */
export const MEDIA_ROUTING_KEY = 'mediaRouting';

/** A routing table bigger than this is a mistake, not a configuration. */
export const MAX_ROUTING_HOSTS = 50;

/** RFC 1035/1123 label syntax, ≤253 chars total, lowercase only. */
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

export interface MediaRouting {
  /**
   * What happens to a host that is NOT listed. `proxy` (the default, and the
   * behaviour every existing deployment already has) plays everything through
   * `/stream/:id`; `direct` hands the player the CDN URL unless the host is
   * listed. Flipping the default silently would break playback on any CDN that
   * sends no `Access-Control-Allow-Origin`, because the audio graph needs CORS.
   */
  mode: MediaPlaybackMode;
  hosts: string[];
  /**
   * Storage-plan switches (docs/STORAGE-CDN-PLAN-FA.md §3 decisions 5–9). All
   * optional and absent by default so clients that read the old shape are
   * unaffected and a rollback is one Config write away.
   *
   * `preferHot`: serve tracks that have a verified Hot replica directly from
   * Hot/CDN (302 bridge + `playbackUrl`). Off unless an operator turns it on.
   */
  preferHot?: boolean;
  /** Route variant URLs through the stream CDN when path-based (CDN-safe). */
  variantToCdn?: boolean;
  /** Override the Hot base URL (CDN front) for playbackUrl / 302 targets. */
  hotBase?: string | null;
  /** Direct Hot host for long-tail tracks (bypasses the CDN). */
  directBase?: string | null;
  /** Base that relative `/api/v1/covers/...` URLs are rewritten onto. */
  coverBase?: string | null;
}

export interface MediaRoutingExtras {
  preferHot?: boolean;
  variantToCdn?: boolean;
  hotBase?: string | null;
  directBase?: string | null;
  coverBase?: string | null;
}

const PUBLIC_BASE_URL = /^https?:\/\/[^\s?#]+$/i;

/**
 * Validate the optional storage-plan fields of a media-routing payload. Only
 * keys present in the input end up in the result so a hosts-only PATCH keeps
 * the stored extras untouched.
 */
export function parseMediaRoutingExtras(input: Record<string, unknown>): { ok: true; extras: MediaRoutingExtras } | { ok: false; error: string } {
  const extras: MediaRoutingExtras = {};
  for (const key of ['preferHot', 'variantToCdn'] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') return { ok: false, error: `${key} must be a boolean` };
    extras[key] = value;
  }
  for (const key of ['hotBase', 'directBase', 'coverBase'] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (value === null || value === '') {
      extras[key] = null;
      continue;
    }
    if (typeof value !== 'string') return { ok: false, error: `${key} must be an http(s) base URL or null` };
    const trimmed = value.trim().replace(/\/+$/, '');
    if (!PUBLIC_BASE_URL.test(trimmed)) {
      return { ok: false, error: `${key} must be an http(s) URL without a query string` };
    }
    extras[key] = trimmed;
  }
  return { ok: true, extras };
}

export type MediaPlaybackMode = 'proxy' | 'direct';

export const DEFAULT_MEDIA_MODE: MediaPlaybackMode = 'proxy';

/** Parse the optional `mode` field; undefined keeps the caller's current mode. */
export function parseMediaRoutingMode(value: unknown): { ok: true; mode?: MediaPlaybackMode } | { ok: false; error: string } {
  if (value === undefined) return { ok: true };
  if (value === 'proxy' || value === 'direct') return { ok: true, mode: value };
  return { ok: false, error: 'mode must be "proxy" or "direct"' };
}

export type MediaRoutingParse =
  | { ok: true; hosts: string[] }
  | { ok: false; error: string };

function clip(value: string): string {
  return value.length > 80 ? `${value.slice(0, 80)}…` : value;
}

/**
 * Validate a `hosts` array from a request body. Returns the deduped list (in the
 * order the operator wrote it) or a plain-English reason it was refused.
 */
export function parseMediaRoutingHosts(input: unknown): MediaRoutingParse {
  if (!Array.isArray(input)) return { ok: false, error: 'hosts must be an array of hostnames' };
  if (input.length > MAX_ROUTING_HOSTS) {
    return { ok: false, error: `at most ${MAX_ROUTING_HOSTS} hosts are allowed` };
  }
  const hosts: string[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of input.entries()) {
    if (typeof entry !== 'string') return { ok: false, error: `hosts[${index}] must be a string` };
    const host = entry.trim();
    if (!HOSTNAME.test(host)) {
      return {
        ok: false,
        error: `hosts[${index}] is not a bare lowercase hostname (no scheme, port or path): "${clip(host)}"`,
      };
    }
    if (seen.has(host)) return { ok: false, error: `duplicate hostname: "${host}"` };
    seen.add(host);
    hosts.push(host);
  }
  return { ok: true, hosts };
}
