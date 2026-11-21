/**
 * "Did you mean" for Persian search. When a query matches nothing, suggest the
 * closest title from a bounded candidate set using normalised edit distance.
 * The response stays honest: a suggestion is never presented as a result.
 */
import { normalizeFa } from './lib/search-core';

/** Levenshtein distance with a two-row buffer; inputs are already normalised. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(
        next[j - 1] + 1,
        prev[j] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = next;
  }
  return prev[b.length];
}

/**
 * Closest candidate within a forgiving threshold, or null. Short queries need
 * a tighter bound or every title would look similar.
 */
export function suggestCorrection(query: string, candidates: readonly string[]): string | null {
  const needle = normalizeFa(query).trim();
  if (needle.length < 3) return null;
  // Forgiving for short typos, but the absolute budget is 3: a longer query
  // must not drift into unrelated titles just because 35% of it grows.
  const limit = Math.min(3, Math.max(1, Math.ceil(needle.length * 0.35)));
  let best: { title: string; distance: number } | null = null;
  for (const raw of candidates) {
    const title = normalizeFa(raw).trim();
    if (!title || title === needle) continue;
    const distance = editDistance(needle, title);
    if (distance <= limit && (!best || distance < best.distance)) best = { title: raw.trim(), distance };
  }
  return best?.title ?? null;
}
