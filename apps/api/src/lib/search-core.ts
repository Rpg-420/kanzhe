/**
 * Persian search normaliser for the Kanzhe Radio catalogue — THE one implementation.
 *
 * Deliberately ONE copy in TypeScript, and the backfill runs it through `tsx`
 * (apps/api/scripts/backfill-search-text.ts) rather than keeping a second bare-node
 * copy: two Persian normalisers drift silently — search starts returning zero
 * instead of erroring.
 *
 * This is the SEARCH canonical form, which differs from a *display* normaliser:
 * here ZWNJ FOLDS TO A SPACE, because a query "می شود" and a stored "می‌شود" must
 * compare equal as prose. One module, one behaviour.
 */
import type { Prisma } from '@prisma/client';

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
 * The `OR` arms for a catalogue query — ONE definition, shared by
 * `GET /api/v1/tracks?q=` and the Telegram bot (`/search`, `/queue`).
 *
 * The folded query and its consonant skeleton match the precomputed,
 * trigram-indexed `searchText` column, so matching happens in Postgres rather
 * than by walking the table. The two callers used to carry their own copy of
 * this; a bot that folded differently silently answered "nothing found".
 */

/**
 * Consonant skeleton that both scripts fold to.
 *
 * `searchText` pairs Latin text with a *Persian respelling*, and that respelling
 * is a naive letter map — "Moein" became "موین", so the query "معین" matched
 * nothing. A consonant-only form removes the vowels that differ between the two
 * spellings (m-n is m-n for مویین, معین and Moein) and survives doubled letters,
 * so one arm matches both scripts without a name dictionary.
 */
const PERSIAN_CONSONANTS: Record<string, string> = {
  'ا': '', 'آ': '', 'أ': '', 'إ': '', 'ء': '', 'ع': '', 'و': '', 'ی': '', 'ي': '', 'ئ': '',
  'ب': 'b', 'پ': 'p', 'ت': 't', 'ث': 's', 'ج': 'j', 'چ': 'ch', 'ح': 'h', 'خ': 'kh',
  'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z', 'ژ': 'zh', 'س': 's', 'ش': 'sh', 'ص': 's',
  'ض': 'z', 'ط': 't', 'ظ': 'z', 'غ': 'gh', 'ف': 'f', 'ق': 'gh', 'ک': 'k', 'ك': 'k',
  'گ': 'g', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h',
};

export function foldConsonants(text: string): string {
  let mapped = '';
  for (const ch of text.toLowerCase()) {
    const persian = PERSIAN_CONSONANTS[ch];
    if (persian !== undefined) mapped += persian;
    else if (/[a-z]/.test(ch)) mapped += ch;
    else mapped += ' ';
  }
  return mapped
    .split(/\s+/)
    .map((word) => word.replace(/[aeiouy]/g, '').replace(/(.)\1+/g, '$1'))
    .filter((word) => word.length > 0)
    .join(' ');
}

/**
 * Word-by-word consonant fallback for Finglish / noisy multi-word queries.
 *
 * A whole-query skeleton fails when the user splits a compound name differently
 * ("amir abbas golab" vs the stored "Amirabbas Golab") or mistypes one letter
 * ("abas" vs "abbas"). Requiring each word's consonant fold to appear in the
 * stored searchFold string resolves both without a name dictionary. Used only
 * as a LAST tier after strict and whole-query loose arms find nothing.
 */
export function wordFoldArm(raw: string): Prisma.TrackWhereInput | null {
  const tokens = String(raw || '')
    .toLowerCase()
    .split(/\s+/)
    .map((token) => foldConsonants(token))
    .filter((token) => token.length >= 2);
  const unique = [...new Set(tokens)];
  if (unique.length < 2) return null;
  return { AND: unique.slice(0, 6).map((token) => ({ searchFold: { contains: token } })) };
}

export function trackSearchArms(raw: string, mode: 'strict' | 'loose' = 'loose'): Prisma.TrackWhereInput[] {
  const qNorm = normalizeFa(raw);
  const qSkel = skeleton(raw);
  const qLatin = skeleton(latinToPersian(raw));
  const or: Prisma.TrackWhereInput[] = [
    { searchText: { contains: qNorm } },
    { title: { contains: raw, mode: 'insensitive' } },
    { artistName: { contains: raw, mode: 'insensitive' } },
  ];
  // `strict` stops here. The phonetic/skeleton arms below are the reason a
  // Persian query for «باران» used to surface «Sabrina Carpenter»: they match
  // by consonant shape, which is right for recall and wrong for relevance. The
  // route runs strict first and only falls back to the loose arms when strict
  // found nothing — recall is preserved without letting noise outrank hits.
  if (mode === 'strict') return or;
  // A 2-char skeleton matches half the table; the trigram index needs 3.
  if (qSkel.length >= 3) or.push({ searchText: { contains: qSkel } });
  if (qLatin.length >= 3 && qLatin !== qSkel) or.push({ searchText: { contains: qLatin } });
  // Cross-script: "معین" and "Moein" both fold to "mn".
  const qFold = foldConsonants(raw);
  // "معین" folds to "mn": short, but it is the whole point of the arm.
  if (qFold.length >= 2) or.push({ searchFold: { contains: qFold } });
  return or;
}

/**
 * The search corpus for one Track row — a single indexed `searchText` string that
 * holds the folded title+artist, its Persian respelling of any Latin text, and its
 * consonant skeleton. The `/tracks` search matches a folded query as a plain
 * substring of this column (trigram-indexed), so Persian↔Latin and short-vowel
 * differences still land.
 *
 * CAPPED at 600 chars. CACHE, NOT SOURCE: any change to this normaliser invalidates
 * every row, so rebuild with `npx tsx scripts/backfill-search-text.ts` after touching it.
 */
const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Relevance for a row Postgres already matched. The trigram arms decide *whether*
 * a row matches; they cannot say how well, so "Jack Beats" and an artist literally
 * named BTS match the same skeleton arm and used to come back in insertion order.
 * Ranking happens on the bounded result page, so it costs nothing extra.
 */
export function searchScore(row: { title: string; artistName: string }, raw: string): number {
  const q = normalizeFa(raw ?? '').toLowerCase().trim();
  if (!q) return 9;
  const title = normalizeFa(row.title ?? '').toLowerCase();
  const artist = normalizeFa(row.artistName ?? '').toLowerCase();
  if (title === q) return 0;
  if (artist === q) return 0.5;
  if (title.startsWith(q)) return 1;
  if (artist.startsWith(q)) return 1.5;
  if (new RegExp(`(^|\\s)${escapeRe(q)}`).test(title)) return 2;
  if (title.includes(q)) return 3;
  if (artist.includes(q)) return 3.5;
  return 9; // only the folded skeleton matched
}

/** Stable relevance sort: equal scores keep the caller's order. */
export function rankSearchResults<T extends { title: string; artistName: string }>(rows: T[], raw: string): T[] {
  return rows
    .map((row, index) => ({ row, index, score: searchScore(row, raw) }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((entry) => entry.row);
}

export const buildTrackSearchText = (title: string, artistName: string): string => {
  const corpus = `${cleanFragment(title)} ${cleanFragment(artistName)}`.trim();
  const parts = [normalizeFa(corpus), latinToPersian(corpus), skeleton(corpus)];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    if (!part || seen.has(part)) continue;
    seen.add(part);
    out.push(part);
  }
  return out.join(' ｜ ').slice(0, 600);
};

