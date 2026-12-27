/**
 * Tiny read-through cache for Config rows.
 *
 * `requirePermission` previously hit Postgres on every call when the TOTP gate
 * was checked (and several routes call it twice). Runtime flags are edited in
 * the admin panel, so writes invalidate the same process immediately; a short
 * TTL bounds staleness on other replicas without needing a pub/sub channel.
 */
interface CachedValue {
  value: string | undefined;
  at: number;
}

const TTL_MS = 2000;
const cache = new Map<string, CachedValue>();

/** Read a Config value, loading it once per TTL. */
export async function getConfigValueCached(
  key: string,
  load: () => Promise<string | undefined>,
): Promise<string | undefined> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.value;
  const value = await load();
  cache.set(key, { value, at: now });
  return value;
}

/** Call after any Config write so the next read sees the new value locally. */
export function invalidateConfigValue(key: string): void {
  cache.delete(key);
}

/** Drop every cached Config value (panel "purge cache" action). Returns the count cleared. */
export function invalidateAllConfigValues(): number {
  const count = cache.size;
  cache.clear();
  return count;
}
