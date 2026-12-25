'use client';

/**
 * One cover-forward card in the home rails: a square rounded cover, a 2-line
 * clamped title and a muted artist.
 *
 * Phase 5 component rules: the card is an <article>, and every control is its
 * OWN button and a sibling of the cover button. Play, Like and Queue are never
 * nested inside each other, so keyboard and screen-reader users get independent
 * targets (>=36px, visible focus ring, aria-label on every icon button).
 *
 * The cover itself is the single primary "play" action - the footer controls are
 * secondary and never repeat it.
 */
import Image from 'next/image';
import { formatDuration, type Track } from '@kanzhe/core';
import { IconMusic, IconPause, IconPlay, IconStar } from './Icons';
import { useLocale } from '../i18n';

export interface TrackCardProps {
  track: Track;
  onPlay: (track: Track) => void;
  /** True when this track is the current one - swaps the cover to a pause icon. */
  playing?: boolean;
  /** Only passed when signed in; without it the Like control is omitted. */
  liked?: boolean;
  onToggleLike?: (track: Track) => void;
  /** The queue control (the shared per-track queue menu: play next / add). */
  more?: React.ReactNode;
}

export function TrackCard({ track, onPlay, playing = false, liked = false, onToggleLike, more }: TrackCardProps) {
  const { locale, t: tr } = useLocale();
  const likeLabel = liked ? tr('unlikeTitle') : tr('likeTitle');
  const actionLabel = tr('trackActionLabel', { action: playing ? tr('pause') : tr('play'), title: track.title, artist: track.artistName });
  return (
    <article className="jm-mcard" data-playing={playing ? 'true' : undefined} aria-label={tr('trackByArtistLabel', { title: track.title, artist: track.artistName })}>
      {/* The cover is the card's single primary action, as its own button. */}
      <button
        type="button"
        className="jm-mcard-cover-btn"
        onClick={() => onPlay(track)}
        title={playing ? tr('pause') : track.title}
        aria-label={actionLabel}
      >
        <div
          className="jm-mcard-cover"
          style={track.coverUrl ? undefined : { background: coverGradient(track.id + track.title) }}
        >
          {track.coverUrl ? (
            <Image
              src={track.coverUrl} alt=""
              width={200} height={200} unoptimized loading="lazy"
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', borderRadius: 'inherit' }}
            />
          ) : (
            <span className="jm-cover-fallback" aria-hidden="true">
              <IconMusic size={30} />
            </span>
          )}
          {/* Round play/pause badge - mirrors the state set by the button. */}
          <span className="jm-mcard-play" aria-hidden="true">
            {playing ? <IconPause size={20} /> : <IconPlay size={20} />}
          </span>
        </div>
        <div className="jm-mcard-title">{track.title}</div>
        <div className="jm-mcard-artist">
          {track.artistName}
          {track.duration > 0 ? <> · <span className="jm-mcard-meta">{formatDuration(track.duration, locale)}</span></> : null}
        </div>
      </button>

      {/* Secondary, independent controls - siblings of the cover button. */}
      <div className="jm-mcard-actions">
        {onToggleLike && (
          <button
            type="button"
            className="jm-mcard-action"
            onClick={() => onToggleLike(track)}
            aria-pressed={liked}
            title={likeLabel}
            aria-label={likeLabel}
          >
            <IconStar size={17} />
          </button>
        )}
        {more}
      </div>
    </article>
  );
}

/** Stable per-track hue so cover-less cards get varied, intentional colour. */
function coverGradient(seed: string): string {
  // Muted, low-saturation slate tints (NOT vivid colour) - cover-less cards read
  // as quiet intentional placeholders, not bright green blobs competing with
  // real artwork.
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
  const hue = 200 + (h % 60);   // stay in the cool blue→violet band
  const sat = 12 + (h % 10);    // 12–21% - deliberately desaturated
  const l1 = 22 + (h % 8);
  const l2 = 12 + (h % 6);
  return `linear-gradient(140deg, hsl(${hue} ${sat}% ${l1}%), hsl(${(hue + 30) % 360} ${sat}% ${l2}%))`;
}
