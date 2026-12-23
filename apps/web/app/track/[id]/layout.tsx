import type { Metadata } from 'next';
import { loadTrackForShare } from './track-data';

/**
 * Share metadata for a track. The page stays a client component; this layout is
 * the server half that turns a shared link into a real card (title, artist,
 * cover and the generated OG image).
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const track = await loadTrackForShare(id);
  if (!track) {
    return { title: 'Radio Kanzhe', description: 'Track not found' };
  }

  const title = `${track.title} — ${track.artistName}`;
  const description = track.albumTitle
    ? `${track.artistName} · ${track.albumTitle} · ${track.source}`
    : `${track.artistName} · ${track.source}`;
  const image = `/track/${id}/opengraph-image`;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: 'music.song',
      url: `/track/${id}`,
      images: [{ url: image, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [image],
    },
  };
}

export default function TrackLayout({ children }: { children: React.ReactNode }) {
  return children;
}
