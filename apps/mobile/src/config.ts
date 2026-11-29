/**
 * One place for the mobile app's server address.
 *
 * Expo inlines `EXPO_PUBLIC_*` at bundle time, so this must stay a static
 * `process.env.EXPO_PUBLIC_API_URL` read. A missing value is a configuration
 * error the UI explains — never a silent `http://localhost`, which on a phone
 * points at the phone itself.
 */
const raw = process.env.EXPO_PUBLIC_API_URL ?? '';

/** Base origin without a trailing slash ('' when unset). */
export const API = raw.replace(/\/+$/, '');

export const isConfigured = API.length > 0;

export function apiUrl(path: string | null | undefined): string {
  if (!path) return API;
  return `${API}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Media URLs may already be absolute; the proxy path is relative. */
export function absoluteUrl(url: string | null | undefined): string {
  if (!url) return '';
  return /^https?:\/\//i.test(url) ? url : apiUrl(url);
}

export const STORAGE_KEYS = {
  token: 'jm_token',
} as const;
