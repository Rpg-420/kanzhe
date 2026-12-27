'use client';

/**
 * The admin panel's write path.
 *
 * Reads go through `useResource` (a screen renders a real state per HTTP
 * status). Writes are one-shot and can be PATCH/DELETE, so they use this thin
 * wrapper over the same `API` base and token as the JSON client, and surface the
 * server's `{ error }` text instead of guessing at a message.
 *
 * Sensitive writes may answer 403 with `code: 'step_up_required'`. Rather than
 * teach every screen the same re-authentication dance, this module asks the
 * shell's registered handler for a password or TOTP code once and retries the
 * same request with those credentials merged into the body.
 */
import { API, authHeaders } from '../api';
import { createApiClient } from '@kanzhe/core';

export type AdminMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface AdminResult<T> {
  ok: boolean;
  /** 0 when the request never reached the server. */
  status: number;
  data: T | null;
  error: string | null;
  /**
   * The parsed response body, present on failures too. The JSON client keeps
   * non-2xx bodies out of `data` (so screens cannot mistake an error shape for
   * a payload), which means challenge metadata such as `step_up_required` is
   * only readable here.
   */
  body?: unknown;
}

export interface StepUpCredentials {
  password?: string;
  code?: string;
}

type StepUpHandler = (message: string | null) => Promise<StepUpCredentials | null>;

let stepUpHandler: StepUpHandler | null = null;

/** Registered once by the admin shell; returns null when the user cancels. */
export function setStepUpHandler(handler: StepUpHandler | null): void {
  stepUpHandler = handler;
}

function needsStepUp(result: AdminResult<unknown>): boolean {
  if (result.status !== 403) return false;
  // The challenge lives in the error body (`data` is null on any non-2xx).
  const challenge = result.body ?? result.data;
  if (!challenge || typeof challenge !== 'object') return false;
  return (challenge as { code?: unknown }).code === 'step_up_required';
}

async function send<T>(path: string, method: AdminMethod, body: unknown): Promise<AdminResult<T>> {
  const client = createApiClient({ baseUrl: API, getToken: () => authHeaders().Authorization?.slice(7) ?? null });
  switch (method) {
    case 'GET': return client.get<T>(path);
    case 'POST': return client.post<T>(path, body);
    case 'PATCH': return client.patch<T>(path, body);
    case 'PUT': return client.put<T>(path, body);
    case 'DELETE': return client.del<T>(path, body);
  }
}

/** One admin request. `body` is JSON-encoded when present. */
export async function adminRequest<T = Record<string, unknown>>(
  path: string,
  init: { method?: AdminMethod; body?: unknown } = {},
): Promise<AdminResult<T>> {
  const { method = 'GET', body } = init;
  const first = await send<T>(path, method, body);
  if (!needsStepUp(first) || !stepUpHandler) return first;
  const credentials = await stepUpHandler(first.error);
  if (!credentials) return first;
  const merged = body && typeof body === 'object' && !Array.isArray(body)
    ? { ...(body as Record<string, unknown>), ...credentials }
    : { ...credentials };
  return send<T>(path, method, merged);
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
