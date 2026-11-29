/**
 * One place for the mobile app's auth header.
 *
 * The bearer string was hand-built at ~28 call sites across five screens, so a
 * change to the scheme (or to the "signed out" representation) was a
 * find-and-replace across the whole app. Everything now spreads `authHeader()`.
 *
 * Usage: `headers: { 'content-type': 'application/json', ...authHeader(token) }`
 */
export function authHeader(token?: string | null): Record<string, string> {
  return token ? { authorization: `Bearer ${token}` } : {};
}
