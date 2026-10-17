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
 * `lastIndex` between calls.
 */
export const MP3_RE = /https?:\/\/[^\s"'<>]+\.mp3/gi;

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

/** RadioJavan's measured deterministic 320 kbps URL (HTTP 206 verified). */
export const rjStream = (slug: string): string =>
  `https://host2.rjmedia-content.app/media/mp3/${slug}/mp3_320.mp3`;

/* ── pure parsing helpers ── */

/** Drop `[...]` and `(...)` decorations (quality tags, years) and collapse space. */
export const stripQuality = (s: string): string =>
  s.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();

/** The identity of a track as it appears in a media filename, quality stripped. */
export const songKey = (u: string): string =>
  stripQuality(
    decodeURIComponent((u.split('/').pop() || '').replace(/\.mp3$/i, '')),
  ).toLowerCase();

/** Bitrate implied by a filename; unknown defaults to 320 (the best we assume). */
export const bitrateOf = (u: string): number => {
  const d = decodeURIComponent(u);
  if (/\b64\]|\(64\)|-64\./i.test(d)) return 64;
  if (/128/.test(d)) return 128;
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
  const re = /href="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    let url = m[1];
    if (!url.startsWith('http')) url = `${baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
    if (!url.startsWith(baseUrl)) continue;
    if (filter && !filter.test(url)) continue;
    if (/\.(jpg|jpeg|png|webp|css|js|ico|svg|woff2?)(\?|$)/i.test(url)) continue;
    out.add(url.split('#')[0]);
  }
  return [...out];
};

/** Container extension of a media URL, defaulting to `mp3`. */
export const guessFormat = (url: string): string => {
  const m = url.split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
  return m ? m[1].toLowerCase() : 'mp3';
};

/** The highest-bitrate URL among a page's candidates, or `null` when empty. */
export const pickBestVariant = (urls: string[]): { url: string; bitrate: number } | null => {
  const best = [...urls].sort((x, y) => bitrateOf(y) - bitrateOf(x))[0];
  return best ? { url: best, bitrate: bitrateOf(best) } : null;
};

export interface RadioJavanPost {
  slug: string;
  title: string;
  artist: string;
  cover?: string;
}

/**
 * Pull a RadioJavan song page's identity from its URL + OpenGraph tags. Returns
 * `null` when the URL is not a song page (the caller skips it).
 */
export const parseRadioJavanPost = (html: string, postUrl: string): RadioJavanPost | null => {
  const m = /\/song\/([a-z0-9-]+)/.exec(postUrl);
  if (!m) return null;
  const slug = m[1];
  const ogTitle = /<meta property="og:title" content="([^"]+)"/.exec(html)?.[1] ?? slug;
  const by = /^(.*?)\s*(?:-\s*(?:Single|EP|Remix))?\s+by\s+(.+)$/i.exec(ogTitle);
  const title = (by ? by[1] : ogTitle).trim();
  const artist =
    (by
      ? by[2].trim()
      : decodeURIComponent(
          (/play\.radiojavan\.com\/artist\/(?!radio)([^"'&/]+)/.exec(html)?.[1] ?? '').replace(
            /\+/g,
            ' ',
          ),
        ).trim()) || 'Unknown Artist';
  const cover = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1];
  return { slug, title, artist, cover };
};

/** The OpenGraph image of a page, if any. */
export const ogImage = (html: string): string | undefined =>
  /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1];
