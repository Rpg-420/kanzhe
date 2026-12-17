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
  /** Optional fast fallback URLs (e.g. RSS/feed) tried if listUrl fails/times out. */
  fallbackListUrls?: string[];
  strategy: 'inline' | 'posts';
  postLinkFilter?: RegExp;
  /** Whether WordPress-style `/page/N/` pagination is supported on listUrl. */
  paginate?: boolean;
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
    paginate: true,
  },
  {
    key: 'mifamusic',
    label: 'میفا موزیک (mifa-music.ir)',
    baseUrl: 'https://mifa-music.ir',
    listUrl: 'https://mifa-music.ir/',
    fallbackListUrls: ['https://mifa-music.ir/feed/'],
    strategy: 'inline',
  },
  {
    // A plain WordPress listing with real <audio src> files: the mp3 name already
    // carries "Artist - Title" (Arown - A Vaghti Rafti.mp3), which is the same
    // shape tehranmusic uses. /page/2/ returns the first page again and the feed
    // answers 500, so this source is one listing deep by design.
    key: 'sahandmusic',
    label: 'سهند موزیک (sahand-music.ir)',
    baseUrl: 'https://sahand-music.ir',
    listUrl: 'https://sahand-music.ir/',
    strategy: 'inline',
  },
  {
    key: 'nex1music',
    label: 'نکس وان موزیک (nex1music.com)',
    baseUrl: 'https://nex1music.com',
    listUrl: 'https://nex1music.com/',
    fallbackListUrls: ['https://nex1music.com/feed/'],
    strategy: 'posts',
    postLinkFilter: /nex1music\.com\/(?!category\/|tag\/|page\/|music\/?$|album\/?$|music-video\/?$|contact\/?$|about\/?$|dmca\/?$).+\/$/,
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

/** Podcast audio lives under the same media host, in its own namespace. */
export const rjPodcastStream = (slug: string): string => {
  if (!isValidSlug(slug)) throw new TypeError(`invalid RadioJavan podcast slug: ${JSON.stringify(slug)}`);
  return `https://host2.rjmedia-content.app/media/podcast/${slug}/mp3_320.mp3`;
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

/**
 * Drop quality/year decorations such as `[128]`, `(2024)` or `(320 kbps)` and
 * collapse space. Version words — `(Live)`, `(Remix)`, `(feat. X)` — are kept:
 * stripping every bracket made a studio track and its live version share one
 * songKey, so ingest silently dropped one of them.
 */
const QUALITY_BRACKET_RE = /\s*[[(](?:\s*(?:(?:19|20)\d{2}|\d{2,3}\s*kbps?|\d{2,3})\s*)[\])]/gi;
export const stripQuality = (s: string): string =>
  s.replace(QUALITY_BRACKET_RE, ' ').replace(/\s+/g, ' ').trim();

/** Filename without extension or quality tag, preserving original case (display). */
export const displayKey = (u: string): string =>
  stripQuality(fileNameOf(u).replace(/\.mp3$/i, ''));

/** The identity of a track as it appears in a media filename, quality stripped. */
export const songKey = (u: string): string => displayKey(u).toLowerCase();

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

export interface InlineTrackHint {
  url: string;
  coverUrl?: string;
  artist?: string;
  title?: string;
}

const ICON_OR_LOGO_RE = /(?:favicon|logo|icon|avatar|emoji|theme\/image|playic|arrow|banner|\.svg(?:[?#]|$)|-\d{2}x\d{2}\.)/i;
const IMG_ATTR_RE = /(?:data-image|data-src|src)\s*=\s*(?:"(https?:\/\/[^"<>]+\.(?:jpe?g|png|webp)(?:[?#][^"<>]*)?)"|'(https?:\/\/[^'<>]+\.(?:jpe?g|png|webp)(?:[?#][^'<>]*)?)')/gi;

function readAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attrs);
  const raw = (m?.[1] ?? m?.[2] ?? '').trim();
  // Attribute values arrive HTML-escaped (`Ali &amp; Samir`); decode once here so
  // every consumer of readAttr gets the real text/URL.
  const val = raw ? decodeEntities(raw) : '';
  return val || undefined;
}

function pickNearestCover(snippet: string): string | undefined {
  let lastGood: string | undefined;
  let m: RegExpExecArray | null;
  IMG_ATTR_RE.lastIndex = 0;
  while ((m = IMG_ATTR_RE.exec(snippet))) {
    const candidate = m[1] ?? m[2];
    if (candidate && !ICON_OR_LOGO_RE.test(candidate)) {
      lastGood = candidate;
    }
  }
  return lastGood;
}

/**
 * Extract inline MP3 URLs along with any cover image, artist, and track title
 * hints present in player elements (`data-music`, `data-image`, `data-artist`,
 * `data-track`) or nearby `<img>` tags in the surrounding HTML/RSS markup.
 */
export function extractInlineTracks(html: string): InlineTrackHint[] {
  const byUrl = new Map<string, InlineTrackHint>();

  // 1. Rich player elements (e.g. tehranmusic `.mcpplay`) carry structured attributes.
  const tagRe = /<([a-z0-9]+)\b([^>]*\bdata-music\s*=[^>]*)>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRe.exec(html))) {
    const attrs = tagMatch[2];
    const url = readAttr(attrs, 'data-music');
    if (!url || !/\.mp3(?:[?#]|$)/i.test(url)) continue;
    const cover = readAttr(attrs, 'data-image');
    const artist = readAttr(attrs, 'data-artist');
    const title = readAttr(attrs, 'data-track');
    byUrl.set(url, {
      url,
      ...(cover && !ICON_OR_LOGO_RE.test(cover) ? { coverUrl: cover } : {}),
      ...(artist ? { artist } : {}),
      ...(title ? { title } : {}),
    });
  }

  // 2. Fallback scan for every MP3 URL on the page, attaching nearby cover art.
  const mp3Re = new RegExp(MP3_RE.source, 'gi');
  let mp3Match: RegExpExecArray | null;
  while ((mp3Match = mp3Re.exec(html))) {
    const url = mp3Match[0];
    const existing = byUrl.get(url);
    if (existing?.coverUrl) continue;
    const start = Math.max(0, mp3Match.index - 1500);
    const windowHtml = html.slice(start, mp3Match.index);
    const coverUrl = pickNearestCover(windowHtml);
    if (existing) {
      if (coverUrl) existing.coverUrl = coverUrl;
    } else {
      byUrl.set(url, coverUrl ? { url, coverUrl } : { url });
    }
  }

  return [...byUrl.values()];
}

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
  const re = /(?:href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))|<link>([^<]+)<\/link>)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const href = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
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
  /** The album the song belongs to, when the page publishes one. */
  albumTitle?: string;
  albumArtist?: string;
  albumCover?: string;
}

/** Read a <meta> by property/name in either order and either quote style. */
/**
 * Decode the handful of HTML entities that reach us through OpenGraph content and
 * inline attributes. Radio Javan for example serves `by Navan &amp; Leila Milki`,
 * which used to be stored as a literal "&amp;" in the artist field.
 */
export const decodeEntities = (input: string): string =>
  input
    .replace(/&#x([0-9a-f]+);/gi, (full, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    })
    .replace(/&#(\d+);/g, (full, dec: string) => {
      const cp = Number(dec);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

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

/** The schema.org MusicAlbum block of a song page, when present. */
export function parseRadioJavanAlbum(html: string): { title?: string; artist?: string; cover?: string } {
  for (const block of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    const body = block[1];
    if (!body || !body.includes('MusicAlbum')) continue;
    try {
      const parsed = JSON.parse(body) as {
        '@type'?: string;
        name?: string;
        image?: string;
        byArtist?: { name?: string };
      };
      if (parsed['@type'] !== 'MusicAlbum') continue;
      const title = parsed.name ? decodeEntities(parsed.name) : '';
      return {
        ...(title ? { title } : {}),
        ...(parsed.byArtist?.name ? { artist: decodeEntities(parsed.byArtist.name) } : {}),
        ...(parsed.image ? { cover: parsed.image } : {}),
      };
    } catch {
      /* a malformed block must not cost us the song */
    }
  }
  return {};
}

/**
 * Pull a RadioJavan song page's identity from its URL + OpenGraph tags. Returns
 * `null` when the URL is not a song page (the caller skips it).
 */
export const parseRadioJavanPost = (html: string, postUrl: string): RadioJavanPost | null => {
  const m = /\/song\/([A-Za-z0-9_-]+)/i.exec(postUrl);
  if (!m) return null;
  const slug = m[1];
  const ogTitle = decodeEntities(metaContent(html, 'title') ?? slug);
  // Split on the LAST " by " so a title that itself contains "by" is not cut
  // in the wrong place; strip the optional "- Single|EP|Remix" suffix after.
  const by = /^(.*)\s+by\s+(.+)$/i.exec(ogTitle);
  const title = (by ? by[1] : ogTitle)
    .replace(/\s*-\s*(?:Single|EP|Remix)\s*$/i, '')
    .trim();
  // The artist link arrives as `/artist/ali+pishtaz+&amp;+samir`: the `&` is the
  // very character the old class excluded, so the capture stopped mid-name and a
  // literal "&amp;" plus URL plus-signs ended up in the catalogue. Capture the
  // whole segment, then turn `+` into a space and decode the entity.
  const artistSegment = /play\.radiojavan\.com\/artist\/(?!radio)([^"'\\/]+)/.exec(html)?.[1] ?? '';
  const artist =
    (by
      ? by[2].trim()
      : safeDecode(decodeEntities(artistSegment.replace(/\+/g, ' '))).trim()) || 'Unknown Artist';
  const cover = metaContent(html, 'image');
  // The page also publishes a schema.org MusicAlbum block. It is the only place
  // the album *title* appears (the URL only carries a slug), and without it every
  // imported song was an album-less orphan — which is why the album archive looked
  // empty while the tracks were all there.
  const album = parseRadioJavanAlbum(html);
  return {
    slug,
    // ogTitle and artist were already decoded above; decoding them a second time
    // turned a literal `&amp;lt;` into `<`.
    title,
    artist,
    cover,
    ...(album.title ? { albumTitle: album.title } : {}),
    ...(album.artist ? { albumArtist: album.artist } : {}),
    ...(album.cover ? { albumCover: album.cover } : {}),
  };
};

/* ── Radio Javan podcasts ─────────────────────────────────────────────────
 * A show page lists its episodes as plain links; an episode page carries the
 * title and artwork. Neither embeds the audio URL (the client builds it), so the
 * stream is derived from the slug the same way a song's stream is.
 */

/** Quality tokens that look like slugs but are player options, not episodes. */
const RJ_PODCAST_NOISE = /^(?:mp3|aac|preview|podcast-hls|hls)/i;

/** Episode slugs linked from a show page, in page order. */
export const extractRadioJavanEpisodeSlugs = (html: string): string[] => {
  const out = new Set<string>();
  const patterns = [
    /href="\/podcast\/(?!show\/)([A-Za-z0-9_-]{2,80})"/g,
    /href="\\\/podcast\\\/(?!show\\\/)([A-Za-z0-9_-]{2,80})"/g,
  ];
  for (const re of patterns) {
    for (const m of html.matchAll(re)) {
      const slug = m[1];
      if (slug && !RJ_PODCAST_NOISE.test(slug)) out.add(slug);
    }
  }
  return [...out];
};

export interface RadioJavanShow {
  slug: string;
  title: string;
  cover?: string;
  description?: string;
  episodeSlugs: string[];
}

/** Identity + artwork of a `/podcast/show/<slug>` page. */
export const parseRadioJavanShow = (html: string, url: string): RadioJavanShow | null => {
  const m = /\/podcast\/show\/([A-Za-z0-9_-]+)/i.exec(url);
  if (!m) return null;
  const slug = m[1] as string;
  // og:title reads "Time Lapse Podcasts on Radio Javan" — strip that tail so the
  // catalogue shows the show, not the marketing sentence.
  const rawTitle = decodeEntities(metaContent(html, 'title') ?? slug);
  const title = rawTitle.replace(/\s+Podcasts? on Radio Javan\s*$/i, '').trim() || slug;
  // OG description reads "Listen to ViewPoint podcasts on Radio Javan. Show · 1
  // episodes." — marketing boilerplate and a stale count, not a description.
  const rawDescription = decodeEntities(metaContent(html, 'description') ?? '').trim();
  const description = /^Listen to .* on Radio Javan\b/i.test(rawDescription) ? '' : rawDescription;
  const cover = metaContent(html, 'image');
  return {
    slug,
    title,
    ...(cover ? { cover } : {}),
    ...(description ? { description } : {}),
    episodeSlugs: extractRadioJavanEpisodeSlugs(html),
  };
};

export interface RadioJavanEpisode {
  slug: string;
  title: string;
  host?: string;
  cover?: string;
}

/** Identity + artwork of a `/podcast/<episode>` page. */
export const parseRadioJavanEpisode = (html: string, url: string): RadioJavanEpisode | null => {
  const m = /\/podcast\/(?!show\/)([A-Za-z0-9_-]+)/i.exec(url);
  if (!m) return null;
  const slug = m[1] as string;
  const ogTitle = decodeEntities(metaContent(html, 'title') ?? slug);
  // "Time Lapse 21 - Podcast by DJ Taahaa"
  const by = /^(.*?)\s*-\s*Podcast by\s+(.+)$/i.exec(ogTitle);
  const title = (by?.[1] ?? ogTitle).trim();
  const host = by?.[2]?.trim();
  const cover = metaContent(html, 'image');
  return { slug, title, ...(host ? { host } : {}), ...(cover ? { cover } : {}) };
};

/** The OpenGraph image of a page, if any. */
export const ogImage = (html: string): string | undefined => metaContent(html, 'image');

/* ── External stream aggregators (JioSaavn & Deezer) ────────────────────── */

export interface ExternalStreamTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration: number;
  streamUrl: string;
  coverUrl?: string;
  bitrate: number;
  source: 'jiosaavn' | 'deezer';
}

/**
 * JioSaavn API response parser (compatible with saavn.dev and standard JioSaavn schemas).
 * Extracts high-bitrate stream URLs (up to 320kbps) and rich artwork without authentication.
 */
export function parseJioSaavnItem(item: unknown): ExternalStreamTrack | null {
  if (typeof item !== 'object' || item === null) return null;
  const obj = item as Record<string, unknown>;
  const id = String(obj.id ?? '');
  const title = String(obj.name ?? obj.title ?? '').trim();
  if (!id || !title) return null;

  let artist = 'Unknown Artist';
  if (typeof obj.primaryArtists === 'string' && obj.primaryArtists.trim()) {
    artist = obj.primaryArtists.trim();
  } else if (typeof obj.artist === 'string' && obj.artist.trim()) {
    artist = obj.artist.trim();
  }

  let coverUrl: string | undefined;
  if (Array.isArray(obj.image) && obj.image.length > 0) {
    const last = obj.image[obj.image.length - 1];
    if (typeof last === 'object' && last !== null && 'url' in last) {
      const value = (last as { url: unknown }).url;
      if (typeof value === 'string' && value.trim()) coverUrl = value.trim();
    } else if (typeof last === 'string' && last.trim()) {
      coverUrl = last.trim();
    }
  } else if (typeof obj.image === 'string' && obj.image.trim()) {
    coverUrl = obj.image.trim();
  }

  let streamUrl = '';
  let bitrate = 320;
  if (Array.isArray(obj.downloadUrl) && obj.downloadUrl.length > 0) {
    // Pick the highest advertised bitrate instead of trusting the array order;
    // and never turn a missing `url` into the literal string "undefined".
    let best: { url: string; bitrate: number } | null = null;
    for (const entry of obj.downloadUrl) {
      let url = '';
      let qualityStr = '';
      if (typeof entry === 'string') {
        url = entry.trim();
      } else if (typeof entry === 'object' && entry !== null) {
        const urlValue = (entry as { url?: unknown }).url;
        if (typeof urlValue === 'string') url = urlValue.trim();
        qualityStr = String((entry as { quality?: unknown }).quality ?? '');
      }
      if (!url) continue;
      const qMatch = /(\d{2,3})/.exec(qualityStr);
      const entryBitrate = qMatch ? Number(qMatch[1]) : 320;
      if (!best || entryBitrate > best.bitrate) best = { url, bitrate: entryBitrate };
    }
    if (best) {
      streamUrl = best.url;
      bitrate = best.bitrate;
    }
  } else if (typeof obj.streamUrl === 'string') {
    streamUrl = obj.streamUrl.trim();
  } else if (typeof obj.media_url === 'string') {
    streamUrl = obj.media_url.trim();
  }

  if (!streamUrl) return null;

  const duration = Math.max(0, Math.round(Number(obj.duration) || 0));
  const album = typeof obj.album === 'object' && obj.album !== null && 'name' in obj.album
    ? String((obj.album as { name: unknown }).name)
    : typeof obj.album === 'string' ? obj.album : undefined;

  return {
    id,
    title,
    artist,
    album,
    duration,
    streamUrl,
    coverUrl,
    bitrate,
    source: 'jiosaavn',
  };
}

/**
 * Deezer search API item parser for rapid track preview & metadata discovery.
 */
export function parseDeezerItem(item: unknown): ExternalStreamTrack | null {
  if (typeof item !== 'object' || item === null) return null;
  const obj = item as Record<string, unknown>;
  const id = String(obj.id ?? '');
  const title = String(obj.title ?? '').trim();
  if (!id || !title) return null;

  const artistObj = typeof obj.artist === 'object' && obj.artist !== null ? (obj.artist as Record<string, unknown>) : null;
  const artist = String(artistObj?.name ?? 'Unknown Artist').trim();

  const albumObj = typeof obj.album === 'object' && obj.album !== null ? (obj.album as Record<string, unknown>) : null;
  const album = albumObj?.title ? String(albumObj.title).trim() : undefined;
  const coverUrl = albumObj?.cover_xl ? String(albumObj.cover_xl) : albumObj?.cover_medium ? String(albumObj.cover_medium) : undefined;

  const preview = typeof obj.preview === 'string' ? obj.preview.trim() : '';
  // A Deezer result without a preview URL cannot play: returning a non-null row
  // with streamUrl '' put unplayable tracks in the catalogue.
  if (!preview) return null;
  const fullDuration = Math.max(0, Math.round(Number(obj.duration) || 0));
  // The stream is Deezer's 30-second preview; advertising the full length made
  // the progress bar jump at 0:30.
  const duration = fullDuration > 0 ? Math.min(30, fullDuration) : 30;

  return {
    id,
    title,
    artist,
    album,
    duration,
    streamUrl: preview,
    coverUrl,
    bitrate: 128,
    source: 'deezer',
  };
}

/* ── per-source circuit breaker ────────────────────────────────────────────
 * Additive re-export only: `SOURCES`, `SourceDef` and every parser above keep
 * their existing shape, so current consumers are unaffected.
 */
export { CircuitBreaker, CircuitBreakerRegistry, CircuitOpenError } from './circuit-breaker';
export type { CircuitState, CircuitBreakerOptions, CircuitSnapshot } from './circuit-breaker';
