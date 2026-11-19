/**
 * Waveform strip geometry.
 *
 * The API stores 200 peak bins per track (`0…100`, 0 = silence). Turning those
 * into rectangles is pure arithmetic, so it lives here with tests instead of
 * inside the canvas component: every surface that draws a seek strip gets the
 * same columns, and the awkward cases (silence, a one-pixel slot, a playhead
 * past the end) are pinned down by assertions rather than by eye.
 */

/** Silence is still a line: a zero bin never draws thinner than this. */
export const WAVEFORM_MIN_BAR_HEIGHT = 2;

/** A defensive ceiling — a payload with more bins than this is not a waveform. */
export const WAVEFORM_MAX_BINS = 2000;

export interface WaveformColumn {
  /** Left edge, in CSS pixels from the start of the strip. */
  x: number;
  /** Top edge. */
  y: number;
  /** Bar width; at least 1px so a dense strip stays visible. */
  width: number;
  /** Bar height, already clamped to the strip and to `minHeight`. */
  height: number;
  /** True when this column sits before the playhead. */
  played: boolean;
}

export interface WaveformStripOptions {
  /** Floor for a bar (`2px` keeps silence visible). */
  minHeight?: number;
  /** Space between bars, in CSS pixels. */
  gap?: number;
}

/**
 * Narrow an API payload back to peaks. Anything that is not an array of finite
 * numbers is rejected outright — the caller falls back to the plain bar instead
 * of drawing an invented shape.
 */
export function sanitizeWaveform(input: unknown): number[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > WAVEFORM_MAX_BINS) return null;
  const bins: number[] = [];
  for (const value of input) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    bins.push(Math.max(0, Math.min(100, Math.round(value))));
  }
  return bins;
}

/**
 * Lay `bins` out across a `width` × `height` strip.
 *
 * Heights are proportional to the bin (0…100) with `minHeight` as the floor;
 * bars grow upwards from the bottom edge. `progress` (0…1) marks the played
 * columns — a column counts as played once its centre passes the playhead, so
 * a half-played strip paints exactly half the columns.
 */
export function waveformColumns(
  bins: readonly number[],
  width: number,
  height: number,
  progress = 0,
  options: WaveformStripOptions = {},
): WaveformColumn[] {
  if (!(width > 0) || !(height > 0) || bins.length === 0) return [];
  const minHeight = Math.max(0, Math.min(options.minHeight ?? WAVEFORM_MIN_BAR_HEIGHT, height));
  const gap = Math.max(0, options.gap ?? 0);
  const slot = width / bins.length;
  const barWidth = Math.max(1, slot - gap);
  const ratio = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  const playedUpTo = ratio * bins.length;

  return bins.map((bin, index) => {
    const scaled = (Math.max(0, Math.min(100, bin)) / 100) * height;
    const barHeight = Math.max(minHeight, Math.min(height, scaled));
    return {
      x: index * slot,
      y: height - barHeight,
      width: barWidth,
      height: barHeight,
      played: index + 0.5 < playedUpTo,
    };
  });
}
