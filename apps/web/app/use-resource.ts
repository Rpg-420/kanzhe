'use client';

/**
 * One fetcher for every read-only screen.
 *
 * The pages used to do `if (!res.ok) return;` and then render "loading…"
 * forever: a 404, a 403 or a 500 all looked like a spinner that never finished.
 * Here the HTTP status becomes a real state the page can render, and `retry`
 * re-runs the request for the retry button.
 *
 * `path` may be a list: the artist page resolves a slug, then an id, and only
 * fails when every attempt failed. The list is keyed by its joined string so an
 * inline array literal does not restart the fetch on every render.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';

export type ResourceStatus =
  | 'idle'
  | 'loading'
  | 'ok'
  /** 401 — sign in. */
  | 'unauthorized'
  /** 403 — signed in, but not allowed. */
  | 'forbidden'
  /** 404 — gone or never existed (or hidden from this viewer). */
  | 'notfound'
  /** status 0 — the request never reached the server. */
  | 'offline'
  /** Any other failure (5xx, unparsable body). */
  | 'error';

export interface Resource<T> {
  data: T | null;
  status: ResourceStatus;
  /** The server's reason, when it sent one; null otherwise. */
  error: string | null;
  /** Re-run the request now. Safe to pass straight to a button's onClick. */
  retry: () => void;
}

/** Map an HTTP status to the state the UI renders. */
export function resourceStatusOf(status: number): ResourceStatus {
  if (status === 0) return 'offline';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'notfound';
  if (status < 400) return 'ok';
  return 'error';
}

/** The most informative failure among several attempts (slug then id, etc.). */
function worstStatus(statuses: number[]): ResourceStatus {
  for (const code of [401, 403, 0, 404]) {
    if (statuses.includes(code)) return resourceStatusOf(code);
  }
  return statuses.length > 0 ? resourceStatusOf(statuses[statuses.length - 1]) : 'error';
}

export function useResource<T>(path: string | string[] | null): Resource<T> {
  const [data, setData] = useState<T | null>(null);
  const [status, setStatus] = useState<ResourceStatus>(path ? 'loading' : 'idle');
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  // Newline-joined so the effect's dependency is a value, not a fresh array.
  const key = Array.isArray(path) ? path.join('\n') : path ?? '';

  useEffect(() => {
    if (!key) return; // caller is still resolving its route param
    const paths = key.split('\n');
    let cancelled = false;
    setStatus('loading');
    setError(null);
    void (async () => {
      const failures: number[] = [];
      let lastError: string | null = null;
      for (const candidate of paths) {
        const res = await api.get<T>(candidate);
        if (cancelled) return;
        if (res.ok && res.data !== null) {
          setData(res.data);
          setStatus('ok');
          return;
        }
        failures.push(res.status);
        lastError = res.error ?? lastError;
      }
      setStatus(worstStatus(failures));
      setError(lastError);
    })();
    return () => { cancelled = true; };
  }, [key, nonce]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);
  return { data, status, error, retry };
}
