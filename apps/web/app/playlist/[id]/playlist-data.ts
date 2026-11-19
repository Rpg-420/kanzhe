/**
 * Server-side playlist lookup for share metadata. The page itself is a client
 * component, so the layout needs its own loader; private lists stay 404 and
 * therefore get no preview, which is exactly the privacy contract.
 */
export interface PlaylistShareData {
  id: string;
  title: string;
  description: string | null;
  isPublic: boolean;
  owner: { id: string; displayName: string };
  items: Array<{ track: { title: string; artistName: string; coverUrl?: string | null } }>;
}

/**
 * Ids are uuids or slugified names, so letters/digits/`_-` cover every shape.
 * Capped because the route param is attacker-controlled and is interpolated
 * into an outbound URL — a 4 KB id should never reach the API.
 */
const SHARE_ID = /^[\p{L}\p{N}_-]{1,128}$/u;

export function isShareId(id: string): boolean {
  return SHARE_ID.test(id);
}

function apiBase(): string {
  const explicit = process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL;
  return (explicit && /^https?:\/\//.test(explicit) ? explicit : 'http://localhost:4001').replace(/\/$/, '');
}

export async function loadPlaylistForShare(id: string): Promise<PlaylistShareData | null> {
  if (!id || !isShareId(id)) return null;
  try {
    const res = await fetch(`${apiBase()}/api/v1/playlists/${encodeURIComponent(id)}`, {
      next: { revalidate: 300 },
    });
    // Private lists answer 404 by design; the caller must render the generic
    // card rather than leaking that the id exists.
    if (!res.ok) return null;
    const data = (await res.json()) as { playlist?: PlaylistShareData };
    return data.playlist ?? null;
  } catch {
    return null;
  }
}
