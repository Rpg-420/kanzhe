/**
 * Server-side track lookup for share metadata.
 *
 * The track page itself is a client component, so `layout.tsx` and
 * `opengraph-image.tsx` need their own loader. It talks to the API from the
 * server (where `NEXT_PUBLIC_API_URL` may be empty/same-origin), so an internal
 * URL wins when the deploy sets one.
 */
import { serverApiBase } from '../../server-api-base';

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
  return serverApiBase();
}

export async function loadTrackForShare(id: string): Promise<TrackShareData | null> {
  if (!id) return null;
  try {
    const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const res = await fetch(`${apiBase()}/api/v1/tracks/${byId ? '' : 'by-slug/'}${encodeURIComponent(id)}`, {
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
