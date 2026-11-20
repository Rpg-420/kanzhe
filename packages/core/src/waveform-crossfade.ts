/**
 * Crossfade timing informed by the waveform we already cache for the seek bar.
 * A track that fades into silence at the end needs a shorter overlap; a track
 * cut abruptly at the end needs the full window to avoid a hard seam.
 */

/**
 * Effective overlap in seconds. Returns `crossfade` unchanged when no waveform
 * is available, so the feature is additive and never blocks playback.
 */
export function silenceAwareCrossfade(
  peaks: readonly number[] | null | undefined,
  crossfade: number,
  duration = 0,
): number {
  if (!Number.isFinite(crossfade) || crossfade <= 0) return 0;
  if (!peaks?.length || !(duration > 0)) return crossfade;
  const tailSize = Math.max(1, Math.ceil(peaks.length * 0.15));
  const tail = peaks.slice(-tailSize);
  const all = peaks.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0) / peaks.length;
  if (!(all > 0)) return crossfade;
  const tailAvg = tail.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0) / tail.length;
  if (tailAvg < all * 0.6) return crossfade * 0.7; // the artist already faded out
  return crossfade;
}
