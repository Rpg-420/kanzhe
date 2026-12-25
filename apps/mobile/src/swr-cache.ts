/**
 * Tiny in-memory stale-while-revalidate cache for secondary GET shelves.
 *
 * The home and explore tabs unmount when the listener switches tabs, so every
 * return used to re-fetch slow aggregates (`/discover/home` runs several
 * catalogue queries, `/artists?sort=popular` can take seconds) and the rails
 * popped in from scratch. Caching the last answer per path lets the screen
 * paint instantly while a fresh copy loads in the background.
 */
interface CacheEntry {
  at: number;
  data: unknown;
}

const DEFAULT_MAX_AGE = 5 * 60_000;
const entries = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();

/** Last cached value regardless of age (for initial state on remount). */
export function peekCache<T>(key: string): T | null {
  const entry = entries.get(key);
  return entry ? (entry.data as T) : null;
}

export function fetchCached<T>(
  key: string,
  url: string,
  options: { force?: boolean; maxAgeMs?: number } = {},
): Promise<T | null> {
  const { force = false, maxAgeMs = DEFAULT_MAX_AGE } = options;
  const entry = entries.get(key);
  if (!force && entry && Date.now() - entry.at < maxAgeMs) {
    return Promise.resolve(entry.data as T);
  }
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T | null>;
  const request = fetch(url)
    .then((res) => (res.ok ? res.json() : null))
    .then((data: unknown) => {
      if (data && typeof data === 'object') {
        entries.set(key, { at: Date.now(), data });
        return data as T;
      }
      return entry ? (entry.data as T) : null;
    })
    .catch(() => (entry ? (entry.data as T) : null))
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, request);
  return request;
}
