import type { Metadata } from 'next';
import { loadPlaylistForShare } from './playlist-data';

/**
 * Share metadata for a playlist. Public lists preview with their owner and
 * track count; private lists answer 404 from the API, so they get no card.
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const playlist = await loadPlaylistForShare(id);
  if (!playlist) return { title: 'Radio Kanzhe' };

  const count = playlist.items.length;
  const description = playlist.description
    || `${playlist.owner.displayName} · ${count} ${count === 1 ? 'track' : 'tracks'}`;

  return {
    title: `${playlist.title} — Radio Kanzhe`,
    description,
    openGraph: {
      title: playlist.title,
      description,
      type: 'music.playlist',
      url: `/playlist/${id}`,
    },
    twitter: {
      // `opengraph-image.tsx` emits a 1200×630 card, so the small summary card
      // would crop it to a thumbnail.
      card: 'summary_large_image',
      title: playlist.title,
      description,
    },
  };
}

export default function PlaylistLayout({ children }: { children: React.ReactNode }) {
  return children;
}
