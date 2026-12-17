/**
 * localStorage access that never throws.
 *
 * Browsers in private mode, embedded webviews and hardened profiles can make
 * `localStorage` throw on read *or* write (SecurityError / QuotaExceededError).
 * A rejected token read used to abort a page's whole boot effect — including
 * `loadTracks()` — so every access goes through these helpers. They also keep
 * working during SSR, where the global does not exist at all.
 */

/** Read a string key, or null when storage is unavailable or throws. */
export function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Write a string key, ignoring blocked storage or a full quota. */
export function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked or full — the in-memory state still works */
  }
}

/** Remove a key without ever failing the caller. */
export function storageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* storage blocked — nothing to remove */
  }
}

/** Read and parse a JSON key, falling back to `fallback` on any failure. */
export function storageJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

/** Send the visitor home and open the login dialog there on arrival. */
export function openAuthHome(): void {
  try { sessionStorage.setItem('jm_auth_open', '1'); } catch { /* storage blocked */ }
  window.location.assign('/');
}
