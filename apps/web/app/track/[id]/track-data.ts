/**
 * Server-side track lookup for share metadata.
 *
 * The track page itself is a client component, so `layout.tsx` and
 * `opengraph-image.tsx` need their own loader. It talks to the API from the
 * server (where `NEXT_PUBLIC_API_URL` may be empty/same-origin), so an internal
 * URL wins when the deploy sets one.
 */
export interface TrackShareData {
  id: string;
  title: string;
  artistName: string;
  albumTitle: string | null;
  coverUrl: string | null;
  duration: number;
  source: string;
  qualityBitrate: number;
  artist?: { id: string; name: string; slug: string } | null;
}

function apiBase(): string {
  const explicit = process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL;
  return (explicit && /^https?:\/\//.test(explicit) ? explicit : 'http://localhost:4001').replace(/\/$/, '');
}

export async function loadTrackForShare(id: string): Promise<TrackShareData | null> {
  if (!id) return null;
  try {
    const res = await fetch(`${apiBase()}/api/v1/tracks/${encodeURIComponent(id)}`, {
      // Share cards can be a few minutes stale; the API remains the source.
      next: { revalidate: 300 },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { track?: TrackShareData };
    return data.track ?? null;
  } catch {
    return null;
  }
}
