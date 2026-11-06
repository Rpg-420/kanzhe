import type { Metadata } from 'next';
import { loadPlaylistForShare } from './playlist-data';

/**
 * Share metadata for a playlist. Public lists preview with their owner and
 * track count; private lists answer 404 from the API, so they get no card.
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const playlist = await loadPlaylistForShare(id);
  if (!playlist) return { title: 'Jamio Music' };

  const count = playlist.items.length;
  const description = playlist.description
    || `${playlist.owner.displayName} · ${count} ${count === 1 ? 'track' : 'tracks'}`;

  return {
    title: `${playlist.title} — Jamio Music`,
    description,
    openGraph: {
      title: playlist.title,
      description,
      type: 'music.playlist',
      url: `/playlist/${id}`,
    },
    twitter: {
      card: 'summary',
      title: playlist.title,
      description,
    },
  };
}

export default function PlaylistLayout({ children }: { children: React.ReactNode }) {
  return children;
}
