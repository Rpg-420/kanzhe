'use client';

/**
 * The web app's single handle on the API. `NEXT_PUBLIC_API_URL` is resolved in
 * one place (packages/core), so a deploy that serves the API on the same origin
 * needs no code change — and a page can no longer invent its own default.
 */
import { createApiClient } from '@jamiomusic/core';

const readToken = (): string | null => {
  try { return localStorage.getItem('jm_token'); } catch { return null; }
};

export const api = createApiClient({ getToken: readToken });

/** Origin for the handful of calls that need the raw Response (blobs, Range). */
export const API = api.baseUrl;

/** Authorization header for the rare raw call (exports download a Blob). */
export const authHeaders = (): Record<string, string> => {
  const token = readToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
};
