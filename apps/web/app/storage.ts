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
  if (key === 'jm_token') notifyAuthChanged();
}

/** Remove a key without ever failing the caller. */
export function storageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* storage blocked — nothing to remove */
  }
  if (key === 'jm_token') notifyAuthChanged();
}

function notifyAuthChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('jm-auth-changed'));
}

// Token changes written by another tab must update this tab too. The storage
// event fires only in the *other* documents, so it is bridged to the same
// in-page `jm-auth-changed` event every auth-aware screen already listens to.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === 'jm_token' || event.key === null) notifyAuthChanged();
  });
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

/** Open the login dialog on this page, persisting the intent for a late mount. */
export function openAuthModal(): void {
  try { sessionStorage.setItem('jm_auth_open', '1'); } catch { /* storage blocked */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('jm-auth-open'));
}

/** Send the visitor home and open the login dialog there on arrival. */
export function openAuthHome(): void {
  try { sessionStorage.setItem('jm_auth_open', '1'); } catch { /* storage blocked */ }
  window.location.assign('/');
}
