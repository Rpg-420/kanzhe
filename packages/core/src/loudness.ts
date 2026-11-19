/**
 * Loudness normalisation — the one place the "safe" linear factor is defined.
 *
 * The API measures each track (`gainDb`, `peak`); the player must apply exactly
 * the same rule, so it lives here instead of being re-derived in the web app
 * (two copies of `10^(dB/20)` drift the moment one of them is tweaked).
 *
 * The rule:
 *   1. factor = 10^(dB / 20)  — the ReplayGain → linear conversion.
 *   2. clamp so the measured true peak never exceeds the ceiling:
 *      `peak * factor <= 0.99` (0.99 leaves a hair of headroom below full scale,
 *      which is where inter-sample overshoots live).
 *
 * Missing or nonsensical data is not an error: a track without loudness
 * information simply plays at its own level (factor 1).
 */

/** Highest true peak the normaliser will allow through. */
export const TRUE_PEAK_CEILING = 0.99;

/** Decibels to a linear multiplier (`0 dB → 1`, `-6 dB → ~0.501`). */
export function linearFactor(gainDb: number): number {
  return Math.pow(10, gainDb / 20);
}

/**
 * The gain to apply for one track, always finite and positive.
 * Returns 1 whenever the loudness data is absent or unusable.
 */
export function loudnessFactor(gainDb?: number | null, peak?: number | null): number {
  if (typeof gainDb !== 'number' || !Number.isFinite(gainDb)) return 1;
  if (typeof peak !== 'number' || !Number.isFinite(peak) || peak <= 0) return 1;
  const factor = linearFactor(gainDb);
  if (!Number.isFinite(factor) || factor <= 0) return 1;
  const ceiling = TRUE_PEAK_CEILING / peak;
  return factor > ceiling ? ceiling : factor;
}
