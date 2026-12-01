/**
 * A credit line is a list of people, and each of them has a page.
 *
 * Mirrors the server's splitter (`apps/api/src/credits.ts`): the app must not send
 * "A, B & C" to a single artist page, because that page belongs to A only.
 */
const SPLIT_RE = /\s*(?:,|،|&|\+|;|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b|\bو\b)\s*/gi;
const X_RE = /\s+x\s+/gi;
const NOT_A_NAME = /[\\<>{}[\]|]/;

const clean = (name: string): string =>
  name
    .replace(/^[\s\-–—.,&+]+/, '')
    .replace(/[\s\-–—.,&+]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

export function splitCreditLine(credit: string | null | undefined): string[] {
  const normalised = clean((credit ?? '').replace(/\bpresents\b/gi, ' '));
  if (!normalised) return [];

  const parts = normalised
    .replace(X_RE, ' / ')
    .split(SPLIT_RE)
    .map(clean)
    .filter((part) => part.length > 1 && part.length < 60 && /[\p{L}]/u.test(part) && !NOT_A_NAME.test(part));

  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(part);
  }
  return out.length > 0 ? out : [normalised];
}
