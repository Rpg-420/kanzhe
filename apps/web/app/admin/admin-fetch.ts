'use client';

/**
 * The admin panel's write path.
 *
 * Reads go through `useResource` (a screen renders a real state per HTTP
 * status). Writes are one-shot and can be PATCH/DELETE, so they use this thin
 * wrapper over the same `API` base and token as the JSON client, and surface the
 * server's `{ error }` text instead of guessing at a message.
 */
import { API, authHeaders } from '../api';
import { createApiClient } from '@jamiomusic/core';

export type AdminMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface AdminResult<T> {
  ok: boolean;
  /** 0 when the request never reached the server. */
  status: number;
  data: T | null;
  error: string | null;
}

/** One admin request. `body` is JSON-encoded when present. */
export async function adminRequest<T = Record<string, unknown>>(
  path: string,
  init: { method?: AdminMethod; body?: unknown } = {},
): Promise<AdminResult<T>> {
  const { method = 'GET', body } = init;
  const client = createApiClient({ baseUrl: API, getToken: () => authHeaders().Authorization?.slice(7) ?? null });
  switch (method) {
    case 'GET': return client.get<T>(path);
    case 'POST': return client.post<T>(path, body);
    case 'PATCH': return client.patch<T>(path, body);
    case 'PUT': return client.put<T>(path, body);
    case 'DELETE': return client.del<T>(path, body);
  }
}

/** Download a binary admin response (audit export, backup file). */
export async function adminDownload(path: string, filename: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const res = await fetch(`${API}/api/v1${path}`, { headers: authHeaders(), signal: controller.signal });
    if (!res.ok) return false;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    // Firefox/Safari can ignore clicks on detached anchors. Keep the object URL
    // alive past the click so the browser has time to start reading the blob.
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 1000);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
