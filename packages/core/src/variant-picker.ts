/**
 * Adaptive bitrate — choose a quality rung from what the browser knows about
 * the network.
 *
 * The API stores every probed stream a source resolved as a `TrackVariant`
 * (docs/ROADMAP.md — "multi-bitrate ladder"). Picking one is a pure decision:
 * given the list and a network hint, the same answer always comes back, so the
 * player can call it on every track change without a second thought. The
 * impure part — reading `navigator.connection` and fetching the list — stays in
 * the app.
 */

/** The shape of one entry of `GET /api/v1/tracks/:id/variants`. */
export interface StreamVariantLike {
  id: string;
  url?: string;
  bitrate: number;
  format?: string | null;
  source?: string;
}

/** The slice of `navigator.connection` this decision uses. */
export interface NetworkHint {
  /** `slow-2g` | `2g` | `3g` | `4g` (Chromium; absent elsewhere). */
  effectiveType?: string | null;
  /** The listener asked to save data — always the cheapest stream. */
  saveData?: boolean | null;
}

export type QualityRung = 'low' | 'middle' | 'high';

/**
 * Map a connection description to a rung.
 *
 * Every unknown shape falls to `high`: an unmeasurable network is not evidence
 * of a slow one, and a browser without the API (Safari, Firefox) should hear
 * what it asked for. `saveData` is an explicit request and outranks the
 * estimate.
 */
export function qualityRung(hint?: NetworkHint | null): QualityRung {
  if (!hint) return 'high';
  if (hint.saveData === true) return 'low';
  const type = typeof hint.effectiveType === 'string' ? hint.effectiveType.trim().toLowerCase() : '';
  if (type === 'slow-2g' || type === '2g') return 'low';
  if (type === '3g') return 'middle';
  return 'high';
}

/** A row we can actually play: a non-empty id and a real bitrate. */
function isPlayable(value: unknown): value is StreamVariantLike {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === 'string'
    && row.id.trim().length > 0
    && typeof row.bitrate === 'number'
    && Number.isFinite(row.bitrate)
    && row.bitrate >= 0;
}

/**
 * The variant to play for `hint`, or `null` when there is nothing to play.
 *
 * Never throws and never mutates: the list may be absent, `null`, or full of
 * half-loaded rows from an old deploy. Ordering is total — bitrate first
 * (highest wins), id as the tiebreak — so equal bitrates still give one stable
 * answer.
 */
export function pickVariant(
  variants: readonly StreamVariantLike[] | null | undefined,
  hint?: NetworkHint | null,
): StreamVariantLike | null {
  if (!Array.isArray(variants)) return null;
  const ordered = variants
    .filter(isPlayable)
    .slice()
    .sort((a, b) => (b.bitrate - a.bitrate) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (ordered.length === 0) return null;

  const rung = qualityRung(hint);
  const index = rung === 'high' ? 0 : rung === 'low' ? ordered.length - 1 : Math.floor(ordered.length / 2);
  return ordered[index] ?? null;
}
