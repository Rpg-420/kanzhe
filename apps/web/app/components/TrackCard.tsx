'use client';

/** One cover-forward card in the home page's recommendation rails.
 *
 * The four rails used to repeat this exact button; the card keeps the markup
 * (and the arbitrary-host image handling) in one place while the parent owns
 * which tracks to show and what "play" means in that rail.
 */
import Image from 'next/image';
import type { Track } from '@jamiomusic/core';

export function TrackCard({ track, onPlay }: { track: Track; onPlay: (track: Track) => void }) {
  return (
    <button onClick={() => onPlay(track)} className="jm-magic-card" style={card}>
      {/* Covers come from arbitrary API hosts: `unoptimized` avoids Next's
          host allow-list and keeps the original URL exactly as before. */}
      <Image
        src={track.coverUrl ?? '/icon.svg'}
        alt=""
        width={126}
        height={126}
        unoptimized
        loading="lazy"
        style={cover}
      />
      <div style={title}>{track.title}</div>
      <div style={subtitle}>{track.artistName}</div>
    </button>
  );
}

const card: React.CSSProperties = {
  minWidth: 142,
  color: 'var(--fg)',
  cursor: 'pointer',
  textAlign: 'start',
  fontFamily: 'inherit',
};
const cover: React.CSSProperties = { borderRadius: 10, objectFit: 'cover', background: 'var(--border)', width: '100%' };
const title: React.CSSProperties = {
  fontSize: 13, marginTop: 6, fontWeight: 700, whiteSpace: 'nowrap',
  overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 126,
};
const subtitle: React.CSSProperties = { fontSize: 11, color: 'var(--muted)' };
