import { USER_AGENT } from '@jamiomusic/sourcer';
import { safeFetch } from '../lib/safe-fetch';

/**
 * SSRF-safe HTML fetch for the ingest scraper.
 *
 * Post links come from third-party listing HTML (`extractPostLinks`), so the URL
 * is attacker-influenced. Redirects are followed by hand and re-guarded every
 * hop through `safeFetch` (which runs `assertPublicUrl` and pins the connect-time
 * IP), so neither a private literal nor a DNS rebinding can turn the scraper into
 * a proxy into the internal network. Kept in its own module (no DB import) so the
 * redirect logic is unit-testable with an injected fetcher.
 */
const HEADERS = { 'User-Agent': USER_AGENT };
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 20000;

export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; redirect: 'manual'; signal: AbortSignal },
) => Promise<Response>;

/** Fetch a page as text, following redirects manually and re-guarding each hop; null on any failure. */
export async function fetchHtml(url: string, fetcher: FetchLike = (u, init) => safeFetch(u, init)): Promise<string | null> {
  try {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const res = await fetcher(current, {
        headers: HEADERS,
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!location) return null;
        current = new URL(location, current).toString();
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      return await res.text();
    }
    return null; // redirect loop / too many hops
  } catch (err) {
    console.warn(`[sourcer] GET ${url} failed:`, (err as Error)?.message ?? err);
    return null;
  }
}
