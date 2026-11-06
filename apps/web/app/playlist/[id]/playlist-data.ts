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
  items: Array<{ track: { title: string; artistName: string } }>;
}

function apiBase(): string {
  const explicit = process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL;
  return (explicit && /^https?:\/\//.test(explicit) ? explicit : 'http://localhost:4001').replace(/\/$/, '');
}

export async function loadPlaylistForShare(id: string): Promise<PlaylistShareData | null> {
  if (!id) return null;
  try {
    const res = await fetch(`${apiBase()}/api/v1/playlists/${encodeURIComponent(id)}`, {
      next: { revalidate: 300 },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { playlist?: PlaylistShareData };
    return data.playlist ?? null;
  } catch {
    return null;
  }
}
