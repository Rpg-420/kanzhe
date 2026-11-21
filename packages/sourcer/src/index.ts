/**
 * sourcer — the source registry and the pure parsing helpers behind it.
 *
 * Framework-free and database-free on purpose. The *what* (which sites we
 * understand and how their markup maps to a track) is shared knowledge, so it
 * lives here — a worker, a CLI or the API can all agree on it — while the *side
 * effects* (probe the stream, persist the row, write the ledger) stay in the app
 * that owns the database. Measured patterns are recorded in
 * docs/SOURCE-EXTRACTION-PLAYBOOK.md:
 *
 *   - tehranmusic: homepage ships ~38 direct MP3s  (inline)
 *   - mifamusic:   homepage + 3,661-page archive    (inline)
 *   - nex1music:   post pages with 320/128/64       (posts)
 *   - irmusic:     genre listing -> posts -> 128/full (posts)
 *   - radiojavan:  song pages + deterministic 320 URL (posts + pattern)
 */

export interface SourceDef {
  key: string;
  label: string;
  baseUrl: string;
  listUrl: string;
  strategy: 'inline' | 'posts';
  postLinkFilter?: RegExp;
}

/** The one User-Agent every source is known to accept. */
export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36';

/**
 * Matches a media URL anywhere in a page. Global on purpose for `match()`; call
 * `extractMp3s` rather than reusing the regex with `exec`, which would leak
 * `lastIndex` between calls. The path deliberately excludes `?` and `#` so a
 * query string containing a nested `http://` cannot make the match jump to a
 * later `.mp3` that is not part of this URL; any `?`/`#` suffix is consumed
 * only *after* the `.mp3` was found in the real path.
 */
export const MP3_RE = /https?:\/\/[^\s"'<>?#]+\.mp3(?:[?#][^\s"'<>]*)?/gi;

/** The sites the ingest pipeline understands today. */
export const SOURCES: SourceDef[] = [
  {
    key: 'tehranmusic',
    label: 'تهران موزیک (mytehranmusic.com)',
    baseUrl: 'https://mytehranmusic.com',
    listUrl: 'https://mytehranmusic.com/',
    strategy: 'inline',
  },
  {
    key: 'mifamusic',
    label: 'میفا موزیک (mifa-music.ir)',
    baseUrl: 'https://mifa-music.ir',
    listUrl: 'https://mifa-music.ir/',
    strategy: 'inline',
  },
  {
    key: 'nex1music',
    label: 'نکس وان موزیک (nex1music.com)',
    baseUrl: 'https://nex1music.com',
    listUrl: 'https://nex1music.com/',
    strategy: 'posts',
    postLinkFilter: /nex1music\.com\/.+\/$/,
  },
  {
    key: 'irmusic',
    label: 'آی آر موزیک (ir-music.ir)',
    baseUrl: 'https://ir-music.ir',
    listUrl: 'https://ir-music.ir/download/pop-music/',
    strategy: 'posts',
    postLinkFilter: /ir-music\.ir\/\d+\//,
  },
  {
    key: 'radiojavan',
    label: 'رادیو جوان (play.radiojavan.com)',
    baseUrl: 'https://play.radiojavan.com',
    listUrl: 'https://play.radiojavan.com/',
    strategy: 'posts',
    postLinkFilter: /play\.radiojavan\.com\/song\//,
  },
];

/** RadioJavan slugs: alphanumeric words joined by single `-`/`_` separators. */
const SLUG_RE = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/;

/** Guard against path traversal / injection when a slug becomes a URL segment. */
export const isValidSlug = (slug: string): boolean => SLUG_RE.test(slug);

/** RadioJavan's measured deterministic 320 kbps URL (HTTP 206 verified). */
export const rjStream = (slug: string): string => {
  if (!isValidSlug(slug)) throw new TypeError(`invalid RadioJavan slug: ${JSON.stringify(slug)}`);
  return `https://host2.rjmedia-content.app/media/mp3/${slug}/mp3_320.mp3`;
};

/* ── pure parsing helpers ── */

/**
 * Percent-decode that never throws. Real-world filenames carry literal `%`
 * ("100%.mp3") or broken escapes; `decodeURIComponent` would abort the whole
 * ingest batch over one bad URL, so fall back to the raw string instead.
 */
export const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** The decoded filename of a media URL: last path segment, any `?`/`#` dropped. */
const fileNameOf = (u: string): string =>
  safeDecode((u.split('/').pop() || '').split(/[?#]/)[0]);

/** Drop `[...]` and `(...)` decorations (quality tags, years) and collapse space. */
export const stripQuality = (s: string): string =>
  s.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();

/** The identity of a track as it appears in a media filename, quality stripped. */
export const songKey = (u: string): string =>
  stripQuality(fileNameOf(u).replace(/\.mp3$/i, '')).toLowerCase();

/** Bitrate implied by a filename; unknown defaults to 320 (the best we assume). */
export const bitrateOf = (u: string): number => {
  // Scan only the filename: a `128`/`64` in the host or a query token is not a
  // quality tag. `fileNameOf` shares the exact extraction used by `songKey`.
  const d = fileNameOf(u);
  if (/(?:^|[^0-9])64(?![0-9])|\(64\)|\[64\]/.test(d)) return 64;
  if (/(?:^|[^0-9])128(?![0-9])|\(128\)|\[128\]/.test(d)) return 128;
  return 320;
};

/** `Artist - Title` when the dash is present, otherwise the whole key is the title. */
export const splitArtistTitle = (key: string): { artist: string; title: string } => {
  const cleaned = stripQuality(key);
  const d = cleaned.indexOf(' - ');
  if (d > 0) return { artist: cleaned.slice(0, d).trim(), title: cleaned.slice(d + 3).trim() };
  return { artist: 'Unknown Artist', title: cleaned };
};

/** Every distinct media URL on a page, in first-seen order. */
export const extractMp3s = (html: string): string[] => [...new Set(html.match(MP3_RE) || [])];

/** Same-origin, filter-matching, non-asset links from a page's `href`s. */
export const extractPostLinks = (
  html: string,
  filter: RegExp | undefined,
  baseUrl: string,
): string[] => {
  const out = new Set<string>();
  // `RegExp.test` is stateful for global/sticky regexes (it mutates lastIndex),
  // which would make a shared `postLinkFilter` skip every other link. Use a
  // stateless clone so a caller's regex is never mutated either.
  const statelessFilter = filter
    ? new RegExp(filter.source, filter.flags.replace(/[gy]/g, ''))
    : undefined;
  const re = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const href = m[1] ?? m[2] ?? m[3];
    if (!href) continue;
    let url: URL;
    try { url = new URL(href, baseUrl); } catch { continue; }
    let base: URL;
    try { base = new URL(baseUrl); } catch { continue; }
    // A string prefix would accept https://site.example.attacker.com or userinfo tricks.
    if (url.origin !== base.origin) continue;
    if (statelessFilter && !statelessFilter.test(url.toString())) continue;
    if (/\.(jpg|jpeg|png|webp|css|js|ico|svg|woff2?)(\?|$)/i.test(url.pathname)) continue;
    out.add(`${url.origin}${url.pathname}`);
  }
  return [...out];
};

/** Container extension of a media URL, defaulting to `mp3`. */
export const guessFormat = (url: string): string => {
  const m = url.split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i);
  return m ? m[1].toLowerCase() : 'mp3';
};

/** The highest-bitrate URL among a page's candidates, or `null` when empty. */
export const pickBestVariant = (urls: string[]): { url: string; bitrate: number } | null => {
  let best: string | undefined;
  let bestRate = -1;
  for (const url of urls) {
    const rate = bitrateOf(url); // reuse the filename-scoped bitrate extraction
    if (rate > bestRate) {
      bestRate = rate;
      best = url;
    }
  }
  return best === undefined ? null : { url: best, bitrate: bestRate };
};

export interface RadioJavanPost {
  slug: string;
  title: string;
  artist: string;
  cover?: string;
}

/** Read a <meta> by property/name in either order and either quote style. */
function metaContent(html: string, key: string): string | undefined {
  const re = /<meta\b([^>]*)>/gi;
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const keyPattern = new RegExp(
      `(?:property|name)\\s*=\\s*(["'])(?:og:)?${escapedKey}\\1`,
      'i',
    );
    if (!keyPattern.test(attrs)) continue;
    const content = /content\s*=\s*(["'])(.*?)\1/i.exec(attrs);
    if (content?.[2]) return content[2];
  }
  return undefined;
}

/**
 * Pull a RadioJavan song page's identity from its URL + OpenGraph tags. Returns
 * `null` when the URL is not a song page (the caller skips it).
 */
export const parseRadioJavanPost = (html: string, postUrl: string): RadioJavanPost | null => {
  const m = /\/song\/([A-Za-z0-9_-]+)/i.exec(postUrl);
  if (!m) return null;
  const slug = m[1];
  const ogTitle = metaContent(html, 'title') ?? slug;
  // Split on the LAST " by " so a title that itself contains "by" is not cut
  // in the wrong place; strip the optional "- Single|EP|Remix" suffix after.
  const by = /^(.*)\s+by\s+(.+)$/i.exec(ogTitle);
  const title = (by ? by[1] : ogTitle)
    .replace(/\s*-\s*(?:Single|EP|Remix)\s*$/i, '')
    .trim();
  const artist =
    (by
      ? by[2].trim()
      : safeDecode(
          (/play\.radiojavan\.com\/artist\/(?!radio)([^"'&/]+)/.exec(html)?.[1] ?? '').replace(
            /\+/g,
            ' ',
          ),
        ).trim()) || 'Unknown Artist';
  const cover = metaContent(html, 'image');
  return { slug, title, artist, cover };
};

/** The OpenGraph image of a page, if any. */
export const ogImage = (html: string): string | undefined => metaContent(html, 'image');

/* ── per-source circuit breaker ────────────────────────────────────────────
 * Additive re-export only: `SOURCES`, `SourceDef` and every parser above keep
 * their existing shape, so current consumers are unaffected.
 */
export { CircuitBreaker, CircuitBreakerRegistry, CircuitOpenError } from './circuit-breaker';
export type { CircuitState, CircuitBreakerOptions, CircuitSnapshot } from './circuit-breaker';
