/**
 * A tiny in-process TTL cache for hot catalogue reads (public counts, popular
 * artists). It is deliberately per-instance and short-lived: correctness never
 * depends on it, it only turns repeated identical aggregate queries from
 * hundreds of milliseconds into a map lookup.
 */
export type TtlCache<T> = {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  clear(): void;
};

export function createTtlCache<T>(ttlMs: number, maxEntries = 200): TtlCache<T> {
  const store = new Map<string, { value: T; expiresAt: number }>();
  return {
    get(key) {
      const hit = store.get(key);
      if (!hit) return undefined;
      if (hit.expiresAt <= Date.now()) {
        store.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value) {
      if (!store.has(key) && store.size >= maxEntries) {
        const oldest = store.keys().next().value;
        if (oldest !== undefined) store.delete(oldest);
      }
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
    },
    clear() {
      store.clear();
    },
  };
}
