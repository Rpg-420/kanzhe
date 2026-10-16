/**
 * Search corpus normaliser for the Movie catalogue — THE one implementation.
 *
 * Deliberately ONE copy in TypeScript, and the backfill runs it through `tsx`
 * (apps/api/scripts/backfill-search-text.ts) rather than keeping a second bare-node
 * copy: two Persian normalisers drift silently — search starts returning zero
 * instead of erroring.
 *
 * This is the SEARCH canonical form, which deliberately differs from the display
 * normaliser (packages/shared-types/src/persian-normalizer.ts): there, ZWNJ joins
 * words (می‌شود); here it FOLDS TO A SPACE, because a query "می شود" and a stored
 * "می‌شود" must compare equal as prose. Two purposes, two forms — one module each.
 */

// Visually-equivalent Persian/Arabic variants → one code point.
const LETTER_FOLD = {
  'ي': 'ی',
  'ى': 'ی',
  'ئ': 'ی',
  'ك': 'ک',
  'ك\u0301': 'ک',
  'ة': 'ه',
  'ۀ': 'ه',
  'ؤ': 'و',
  'إ': 'ا',
  'أ': 'ا',
  'آ': 'ا',
  'ٱ': 'ا',
  'ء': '',
};

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const DIACRITICS = /[\u064B-\u0652\u0670\u0640]/g;

const HTML_TAGS = /<[^>]*>/g;

/** Persian/Arabic → Latin phonetic letters (consonants only), for the skeleton arm. */
const FA_TO_LATIN: Record<string, string> = {
  'ب': 'b', 'پ': 'p', 'ت': 't', 'ث': 's', 'ج': 'j', 'چ': 'c', 'ح': 'h', 'خ': 'h',
  'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z', 'ژ': 'j', 'س': 's', 'ش': 'c', 'ص': 's',
  'ض': 'z', 'ط': 't', 'ظ': 'z', 'غ': 'g', 'ف': 'f', 'ق': 'q', 'ک': 'k', 'ك': 'k',
  'گ': 'g', 'ل': 'l', 'م': 'm', 'ن': 'n', 'و': 'v', 'ه': 'h', 'ی': 'i', 'ي': 'i',
  'ى': 'i', 'ئ': 'i', 'ا': 'a', 'آ': 'a',
};

/** Latin → Persian phonetic letters, longest sound first. 'e' → '' (mostly silent). */
const LATIN_TO_FA = [
  ['sch', 'ش'], ['sh', 'ش'], ['ch', 'چ'], ['kh', 'خ'], ['gh', 'ق'], ['th', 'ث'],
  ['ph', 'ف'], ['ck', 'ک'], ['qu', 'ک'], ['kn', 'ن'],
  ['ee', 'ی'], ['oo', 'و'], ['ea', 'ی'], ['ie', 'ی'], ['ou', 'و'], ['au', 'و'],
  ['ai', 'ای'], ['ay', 'ای'], ['ey', 'ای'], ['oi', 'وی'],
  ['a', 'ا'], ['b', 'ب'], ['c', 'ک'], ['d', 'د'], ['e', ''], ['f', 'ف'], ['g', 'گ'],
  ['h', 'ه'], ['i', 'ی'], ['j', 'ج'], ['k', 'ک'], ['l', 'ل'], ['m', 'م'], ['n', 'ن'],
  ['o', 'و'], ['p', 'پ'], ['q', 'ق'], ['r', 'ر'], ['s', 'س'], ['t', 'ت'], ['u', 'و'],
  ['v', 'و'], ['w', 'و'], ['x', 'کس'], ['y', 'ی'], ['z', 'ز'],
];

export const normalizeFa = (text: string): string => {
  let res = String(text || '');
  for (const [from, to] of Object.entries(LETTER_FOLD)) {
    if (res.includes(from)) res = res.split(from).join(to);
  }
  for (let i = 0; i < 10; i += 1) {
    if (res.includes(PERSIAN_DIGITS[i])) res = res.split(PERSIAN_DIGITS[i]).join(String(i));
    if (res.includes(ARABIC_DIGITS[i])) res = res.split(ARABIC_DIGITS[i]).join(String(i));
  }
  res = res.replace(DIACRITICS, '');
  // ZWNJ folds to a space: "می‌شود" and "می شود" are one searchable string.
  res = res.replace(/[\u200B\u200D-\u200F\u202A-\u202E\uFEFF]/g, '');
  const withoutZwnj = res.replace(/\u200C/g, ' ');
  return withoutZwnj.toLowerCase().replace(/\s+/g, ' ').trim();
};

/** A Persian respelling of a Latin title, so a Persian query can land on romaji. */
export const latinToPersian = (text: string): string => {
  const lower = String(text || '').toLowerCase();
  let out = '';
  let i = 0;
  while (i < lower.length) {
    let matched = false;
    for (const [latin, fa] of LATIN_TO_FA) {
      if (lower.startsWith(latin, i)) {
        out += fa;
        i += latin.length;
        matched = true;
        break;
      }
    }
    if (!matched) {
      out += lower[i];
      i += 1;
    }
  }
  return out;
};

/** Consonant skeleton: survives the short-vowel disagreement between scripts. */
export const skeleton = (text: string): string => {
  const latinized = latinToPersian(normalizeFa(text));
  let out = '';
  for (const ch of latinized) {
    const fa = FA_TO_LATIN[ch];
    out += fa !== undefined ? fa : ch;
  }
  // Short vowels are exactly what the two scripts disagree on — drop them and keep
  // only the consonant run ('Tantei' → 'tnt', 'تانتی' → 'tnt').
  return out.replace(/[^a-z]/g, '').replace(/[aeiouy]/g, '');
};

/** any source text that is not worth indexing (markup, junk punctuation). */
const cleanFragment = (text: string | null | undefined): string =>
  String(text || '').replace(HTML_TAGS, ' ').replace(/\s+/g, ' ').trim();

/**
 * The search corpus for one Movie row.
 *
 * Every name a user might type: the display title twice (spaced AND ZWNJ-collapsed,
 * its two renderings), the original/Latin title twice, the PERSIAN SHADOW of any
 * Latin title (a Persian query then matches romaji with a plain substring), and the
 * consonant skeletons of both. A short head of the synopsis indexes prose queries;
 * tags go in stripped.
 *
 * CAPPED at 600 chars — this column feeds a trigram index. CACHE, NOT SOURCE: any
 * change to this normaliser invalidates every row, so rebuild with
 * apps/api/scripts/backfill-search-text.ts after touching it.
 */
export const buildSearchText = (fields: { title: string; originalTitle?: string | null; genres?: string[] | null; overview?: string | null }): string => {
  const parts = [];
  const push = (value: string) => {
    const folded = normalizeFa(value);
    if (folded) parts.push(folded);
  };

  const title = cleanFragment(fields.title);
  const originalTitle = cleanFragment(fields.originalTitle || '');

  push(title);
  push(title.replace(/ /g, '\u200c'));
  push(originalTitle);
  push(originalTitle.replace(/ /g, '\u200c'));
  if (originalTitle) {
    push(latinToPersian(originalTitle));
    push(skeleton(originalTitle));
    push(skeleton(title));
  }
  if (Array.isArray(fields.genres)) fields.genres.forEach((genre) => push(genre));

  const overviewHead = cleanFragment(fields.overview || '').slice(0, 250);
  if (overviewHead) parts.push(normalizeFa(overviewHead));

  const seen = new Set();
  const out = [];
  for (const part of parts) {
    if (!part || seen.has(part)) continue;
    seen.add(part);
    out.push(part);
  }
  return out.join(' ｜ ').slice(0, 600);
};

