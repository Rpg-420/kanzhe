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
  try {
    const res = await fetch(`${API}/api/v1${path}`, {
      method,
      headers: body === undefined ? authHeaders() : { 'Content-Type': 'application/json', ...authHeaders() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await res.json().catch(() => null)) as T | null;
    const record = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    const sent = record && typeof record.error === 'string' ? record.error : null;
    return { ok: res.ok, status: res.status, data, error: sent ?? (res.ok ? null : `HTTP ${res.status}`) };
  } catch {
    return { ok: false, status: 0, data: null, error: null };
  }
}

/** Download a binary admin response (audit export, backup file). */
export async function adminDownload(path: string, filename: string): Promise<boolean> {
  try {
    const res = await fetch(`${API}/api/v1${path}`, { headers: authHeaders() });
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
  }
}
