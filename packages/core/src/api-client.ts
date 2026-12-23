/**
 * api-client — the one place an app talks to the server.
 *
 * The base URL, the bearer token, the JSON envelope and the `{ error }` shape
 * are identical everywhere; keeping them in one client is what stops each page
 * from re-inventing (and re-breaking) them.
 *
 * Methods resolve instead of throwing on an HTTP error. Every screen has a real
 * state for a failed call — empty, offline, "session expired" — so the caller
 * decides what a non-`ok` result means instead of wrapping 80 call sites in
 * try/catch. Network failures resolve to `status: 0`.
 */
import type { ApiHealth, Track } from './index';

export const API_PREFIX = '/api/v1';

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  /** The server's human-readable reason, when it sent one. */
  error: string | null;
  /**
   * The parsed JSON body, also on a non-ok response. `data` is deliberately
   * null there, but a challenge envelope (e.g. `{ totpRequired: true }`) is
   * information the caller must be able to read.
   */
  body: unknown;
}

export interface ApiClientOptions {
  /** Absolute origin (e.g. `http://localhost:4001`) or `''` for same-origin. */
  baseUrl?: string;
  getToken?: () => string | null;
  fetchImpl?: typeof fetch;
}

type QueryValue = string | number | boolean | undefined | null;

/**
 * Where the API lives. An explicit `NEXT_PUBLIC_API_URL` always wins; a
 * production build with none is assumed to serve the API on the same origin
 * (the remote compose does exactly that), and only local dev falls back to the
 * default API port.
 */
export function resolveApiBase(envValue?: string, nodeEnv?: string): string {
  const trimmed = envValue?.trim();
  if (trimmed) return trimmed.replace(/\/+$/, '');
  return nodeEnv === 'production' ? '' : 'http://localhost:4001';
}

function buildUrl(baseUrl: string, path: string, params?: Record<string, QueryValue>): string {
  const clean = path.startsWith('/') ? path : `/${path}`;
  let url = `${baseUrl}${clean.startsWith(API_PREFIX) ? '' : API_PREFIX}${clean}`;
  if (!params) return url;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) query.set(key, String(value));
  }
  const qs = query.toString();
  if (!qs) return url;
  // A path may already carry a query string (`/tracks?q=x`); appending `?limit=1`
  // produced `/tracks?q=x?limit=1`. Merge with `&` instead.
  const hashAt = url.indexOf('#');
  if (hashAt >= 0) url = url.slice(0, hashAt);
  return `${url}${url.includes('?') ? '&' : '?'}${qs}`;
}

function errorMessage(body: unknown, res: Response): string | null {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    for (const key of ['error', 'message']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value;
    }
  }
  return res.ok ? null : `HTTP ${res.status}`;
}

export interface JmioClient {
  baseUrl: string;
  get<T>(path: string, params?: Record<string, QueryValue>): Promise<ApiResult<T>>;
  post<T>(path: string, body?: unknown, params?: Record<string, QueryValue>): Promise<ApiResult<T>>;
  put<T>(path: string, body?: unknown): Promise<ApiResult<T>>;
  patch<T>(path: string, body?: unknown): Promise<ApiResult<T>>;
  /** DELETE, with an optional body (account erasure requires one). */
  del<T>(path: string, body?: unknown): Promise<ApiResult<T>>;
  health(): Promise<ApiResult<ApiHealth>>;
  /** Batched hydration: order is preserved by the server, max 100 ids. */
  tracks(ids?: string[]): Promise<ApiResult<{ tracks: Track[] }>>;
}

export function createApiClient(options: ApiClientOptions = {}): JmioClient {
  // Both reads must stay DIRECT property accesses on `process.env`: Next.js and
  // Expo inline `process.env.NEXT_PUBLIC_*` textually at build time, so copying
  // `process.env` into a local first defeats the replacement and ships a bundle
  // that always falls back to http://localhost:4001 (see apps/mobile/src/config.ts
  // for the same rule on the mobile side). The `typeof process` guards keep the
  // module loadable where `process` is absent.
  const baseUrl =
    options.baseUrl ??
    resolveApiBase(
      typeof process === 'undefined' ? undefined : process.env.NEXT_PUBLIC_API_URL,
      typeof process === 'undefined' ? undefined : process.env.NODE_ENV,
    );
  const doFetch = options.fetchImpl ?? fetch;

  async function request<T>(method: string, path: string, body?: unknown, params?: Record<string, QueryValue>): Promise<ApiResult<T>> {
    const headers: Record<string, string> = {};
    const token = options.getToken?.() ?? null;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    // Bounded retries for idempotent GETs only. A transient 429/5xx or a dropped
    // socket must not surface as a dead screen; mutations are never retried.
    const attempts = method === 'GET' ? 3 : 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      let res: Response | null = null;
      let text: string | null = null;
      try {
        res = await doFetch(buildUrl(baseUrl, path, params), {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
        });
        // The timer stays armed while the body is read: a server that sends
        // headers and then stalls the body must not leave the screen hanging.
        text = await res.text();
      } catch {
        res = null;
        text = null;
      } finally {
        clearTimeout(timer);
      }

      const retryableStatus = res !== null && (res.status === 429 || res.status >= 500);
      if ((res === null || retryableStatus) && attempt < attempts - 1) {
        // Jitter avoids a thundering herd when many devices retry together.
        const backoff = 200 * 2 ** attempt + Math.floor(Math.random() * 150);
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }
      if (res === null) return { ok: false, status: 0, data: null, error: null, body: null };

      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          return { ok: false, status: res.status, data: null, error: 'Invalid JSON response', body: null };
        }
      }
      return {
        ok: res.ok,
        status: res.status,
        data: res.ok ? (parsed as T) : null,
        error: res.ok ? null : errorMessage(parsed, res),
        body: parsed,
      };
    }
    // Unreachable (the loop always returns on its last attempt), kept for TS.
    return { ok: false, status: 0, data: null, error: null, body: null };
  }

  return {
    baseUrl,
    get: <T>(path: string, params?: Record<string, QueryValue>) => request<T>('GET', path, undefined, params),
    post: <T>(path: string, body?: unknown, params?: Record<string, QueryValue>) => request<T>('POST', path, body, params),
    put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
    patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
    del: <T>(path: string, body?: unknown) => request<T>('DELETE', path, body),
    health: () => request<ApiHealth>('GET', '/health'),
    tracks: (ids?: string[]) => request<{ tracks: Track[] }>('GET', '/tracks', undefined, ids?.length ? { ids: ids.join(',') } : undefined),
  };
}
