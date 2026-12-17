/**
 * A credit line is not an artist.
 *
 * Sources print collaborations as one string — "Sina Alam, Homayoun Nasiri &
 * Afshin Babaei" — and storing that string as an artist gave three people a page
 * that is not theirs (and hid all three from search). This splits a credit line
 * into the people on it, so each one is a real artist with their own page.
 */

export interface Credit {
  name: string;
  role: 'primary' | 'featured';
  position: number;
}

/** Separators sources actually use, including the Persian comma, "و" and "/". */
const SPLIT_RE = /\s*(?:,|،|&|\+|;|\/|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b)\s*|\s+و\s+/gi;
/** A fragment carrying any of these is not a person's name — a bad split. */
const NOT_A_NAME = /[\\<>{}[\]|]/;
/** "A x B" is a collaboration in hip-hop credits, but "Xaniar" must survive. */
const X_RE = /\s+x\s+/gi;

const clean = (name: string): string =>
  name
    .replace(/^[\s\-–—.,&+]+/, '')
    .replace(/[\s\-–—.,&+]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

/** True when the string is one credit and not a list of them. */
export function isMultiCredit(credit: string): boolean {
  return splitCreditLine(credit).length > 1;
}

export function splitCreditLine(credit: string): Credit[] {
  const normalised = clean(credit.replace(/\bpresents\b/gi, ' '));
  if (!normalised) return [];

  const parts = normalised
    .replace(X_RE, ' / ')
    .split(SPLIT_RE)
    .map(clean)
    .filter((part) => part.length >= 1 && part.length < 60 && /[\p{L}]/u.test(part) && !NOT_A_NAME.test(part));

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(part);
  }

  if (unique.length === 0) return [{ name: normalised, role: 'primary', position: 0 }];
  return unique.map((name, index) => ({
    name,
    role: index === 0 ? 'primary' : 'featured',
    position: index,
  }));
}
