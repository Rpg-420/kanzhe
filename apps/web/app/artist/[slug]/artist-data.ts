/**
 * Server-side artist lookup for share metadata.
 *
 * The artist page is a client component, so `layout.tsx` needs its own loader.
 * The route param may be a slug or an id (the page tries both), so this mirrors
 * that resolution order. Internal URL wins when the deploy sets one — same
 * contract as track-data.ts.
 */
export interface ArtistShareData {
  artist: { id: string; name: string; slug: string; avatarUrl: string | null };
  tracks: Array<{ id: string }>;
}

/**
 * Slugs are slugified names and may keep Persian letters, so allow unicode
 * letters/digits plus `_-`; the 128 cap keeps an abusive param from ever
 * becoming an outbound URL.
 */
const SHARE_SLUG = /^[\p{L}\p{N}_-]{1,128}$/u;

export function isShareSlug(slug: string): boolean {
  return SHARE_SLUG.test(slug);
}

function apiBase(): string {
  const explicit = process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL;
  return (explicit && /^https?:\/\//.test(explicit) ? explicit : 'http://localhost:4001').replace(/\/$/, '');
}

export async function loadArtistForShare(slugOrId: string): Promise<ArtistShareData | null> {
  if (!slugOrId || !isShareSlug(slugOrId)) return null;
  const paths = [
    `/api/v1/artists/by-slug/${encodeURIComponent(slugOrId)}`,
    `/api/v1/artists/by-id/${encodeURIComponent(slugOrId)}`,
  ];
  for (const path of paths) {
    try {
      const res = await fetch(`${apiBase()}${path}`, {
        // Share cards can be a few minutes stale; the API remains the source.
        next: { revalidate: 300 },
      });
      if (!res.ok) continue;
      const data = (await res.json()) as ArtistShareData;
      if (data?.artist) return data;
    } catch {
      // Try the next resolution path.
    }
  }
  return null;
}