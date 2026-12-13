import type { Metadata } from 'next';
import { loadArtistForShare } from './artist-data';

/**
 * Share metadata for an artist. The page stays a client component; this layout
 * is the server half that turns a shared artist link into a real card (name
 * and track count). The artwork uses the generated `/artist/[slug]/
 * opengraph-image` route — a branded 1200×630 card — not a raw avatar URL.
 */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const data = await loadArtistForShare(slug);
  if (!data) {
    return { title: 'Kanzhe Radio', description: 'Artist not found' };
  }

  const { artist, tracks } = data;
  const count = tracks.length;
  const description = `${count} ${count === 1 ? 'track' : 'tracks'} on Kanzhe Radio`;
  // The generated route always renders a branded 1200×630 card, even when the
  // artist has no avatar (and even when the avatar host is unreachable). A raw
  // avatar URL is a square, sometimes relative, and not a share card. The
  // route's param is the same one this layout was asked to describe.
  const image = `/artist/${encodeURIComponent(slug)}/opengraph-image`;
  const images = [{ url: image, width: 1200, height: 630, alt: artist.name }];

  return {
    title: `${artist.name} — Kanzhe Radio`,
    description,
    openGraph: {
      title: artist.name,
      description,
      type: 'profile',
      url: `/artist/${artist.slug}`,
      images,
    },
    twitter: {
      card: 'summary_large_image',
      title: artist.name,
      description,
      images,
    },
  };
}

export default function ArtistLayout({ children }: { children: React.ReactNode }) {
  return children;
}