/**
 * ReplayGain → a safe linear volume multiplier.
 *
 * `Track.gainDb`/`Track.peak` come from the imported file's ReplayGain tags
 * (or a later scan). The client must not simply apply `10^(dB/20)`: a track
 * whose measured peak is already near full scale would clip once that gain is
 * applied. Clamping the product against the peak is what makes the feature
 * safe, so the multiplier is computed here — one implementation, unit-tested,
 * instead of a `Math.pow` copied into every player surface.
 */

/** Never drive samples to (or past) full scale; leaves a hair of headroom. */
export const PEAK_CEILING = 0.99;

/**
 * `null`/absent gain means "not measured" → unity (no normalisation, never a
 * guessed value). With a known peak the result is clamped so that
 * `peak * factor <= 0.99`.
 */
export function gainFactor(gainDb: number | null | undefined, peak?: number | null): number {
  if (gainDb === null || gainDb === undefined || !Number.isFinite(gainDb)) return 1;
  const raw = 10 ** (gainDb / 20);
  // A peak of 0/absent carries no information, so it cannot bound anything.
  const measured = typeof peak === 'number' && Number.isFinite(peak) && peak > 0 ? peak : 0;
  if (measured === 0) return raw;
  return Math.min(raw, PEAK_CEILING / measured);
}

/** True when the stored pair is usable for normalisation (both finite, peak > 0). */
export function hasLoudness(gainDb: number | null | undefined, peak?: number | null): boolean {
  return typeof gainDb === 'number' && Number.isFinite(gainDb) && typeof peak === 'number' && Number.isFinite(peak) && peak > 0;
}
