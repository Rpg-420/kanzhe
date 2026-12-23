'use client';

/**
 * The web app's single handle on the API. `NEXT_PUBLIC_API_URL` is resolved in
 * one place (packages/core), so a deploy that serves the API on the same origin
 * needs no code change — and a page can no longer invent its own default.
 */
import { createApiClient, streamProxyUrl, credentialHeadersFor } from '@jamiomusic/core';

const readToken = (): string | null => {
  try { return localStorage.getItem('jm_token'); } catch { return null; }
};

export const api = createApiClient({ getToken: readToken });

/** Origin for the handful of calls that need the raw Response (blobs, Range). */
export const API = api.baseUrl;

/**
 * A URL that really saves the file. The `download` attribute is ignored on a
 * cross-origin link, so a plain proxy URL just opens the audio in a tab; the
 * API's `?download=1` answers with `Content-Disposition: attachment` instead.
 */
/**
 * A URL that really saves the file.
 *
 * `cachedStreamCdn()` is deliberately NOT used here: the CDN edge answers the
 * same request with plain `audio/mp4` and drops the `Content-Disposition`
 * header, so the browser plays the song in a tab instead of saving it. The
 * origin API is the only hop that returns `attachment`.
 */
export const downloadUrl = (trackId: string, variantId?: string | null): string => {
  const base = streamProxyUrl(trackId, api.baseUrl, variantId);
  return `${base}${base.includes('?') ? '&' : '?'}download=1`;
};

/** Credentials only for media requested from the API origin; redirects must fail closed. */
export function mediaAuthHeaders(url: string): Record<string, string> {
  const origin = API || (typeof window !== 'undefined' ? window.location.origin : '');
  return credentialHeadersFor(url, origin, authHeaders());
}

/** Authorization header for the rare raw call (exports download a Blob). */
export const authHeaders = (): Record<string, string> => {
  const token = readToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
};
