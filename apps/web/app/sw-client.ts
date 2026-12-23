/**
 * Service worker cache hygiene for authenticated sessions (WEB-06).
 *
 * API snapshots may contain data produced for the signed-in account, so they
 * are dropped whenever the session ends or an account switch begins. The shell
 * is cached anonymously by the worker (credentials omitted) and pinned audio is
 * keyed by URL and removed only by an explicit unpin.
 */
export function clearPrivateServiceWorkerCaches(): void {
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'jm-clear-private' });
  } catch { /* SW not available or postMessage blocked */ }
  try {
    if (typeof caches === 'undefined') return;
    void caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith('jm-api-'))
          .map((k) => caches.delete(k)),
      ))
      .catch(() => {});
  } catch { /* Cache API blocked */ }
}
