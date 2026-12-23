/**
 * Base URL for server-side API calls (share loaders, sitemap, OG images).
 *
 * `API_INTERNAL_URL` is the docker-internal address (e.g. http://api:4001) and
 * wins; `NEXT_PUBLIC_API_URL` is the fallback for self-hosted setups that only
 * set the public URL. In production one of them MUST be present — the old
 * silent `localhost:4001` fallback made every share card, sitemap entry and OG
 * image call the wrong host with no error anywhere.
 */
export function serverApiBase(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.API_INTERNAL_URL || env.NEXT_PUBLIC_API_URL || '').trim();
  if (explicit && /^https?:\/\//.test(explicit)) return explicit.replace(/\/+$/, '');
  if (env.NODE_ENV === 'production') {
    throw new Error('API_INTERNAL_URL (or NEXT_PUBLIC_API_URL) must be set for server-side API calls in production');
  }
  return 'http://localhost:4001';
}
