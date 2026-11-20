/**
 * Metadata enrichment helpers — LRCLIB lyrics and MusicBrainz-style release
 * fields. Pure and dependency-light: every function is deterministic for a
 * given input, and the two network helpers take an injectable `fetch`, so
 * callers (and tests) can supply the SSRF-safe `safeFetch` wrapper or a fake.
 *
 * Nothing here writes to the database or reads global state. The API/C worker
 * decides when to call these and what to persist.
 */
import { safeFetch } from './lib/safe-fetch';

export const LRCLIB_ENDPOINT = 'https://lrclib.net/api/get';
export const MUSICBRAINZ_ENDPOINT = 'https://musicbrainz.org/ws/2/release/';

const LRCLIB_UA = 'JamioMusic/0.1 (https://github.com/)';
// MusicBrainz requires a contactable User-Agent on every request.
const MUSICBRAINZ_UA = 'JamioMusic/0.1 ( https://github.com/ )';
const TIMEOUT_MS = 12_000;

/** Structural type compatible with global `fetch` and with `safeFetch`. */
export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface FetchDeps {
  /** Inject a fetch implementation; defaults to the SSRF-safe wrapper. */
  fetch?: FetchLike;
  /** Override the User-Agent header. */
  userAgent?: string;
}

/* ── small, shared guards ────────────────────────────────────────────────── */

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/* ── LRCLIB lyrics ───────────────────────────────────────────────────────── */

export interface LyricsParams {
  artistName: string;
  trackName: string;
  albumName?: string;
  /** Track length in seconds; sent as LRCLIB's `duration` parameter. */
  duration?: number;
}

export interface LyricsResult {
  syncedLyrics: string | null;
  plainLyrics: string | null;
  /** Best available lyrics: synced first, plain as fallback, else null. */
  lyrics: string | null;
  found: boolean;
}

const NO_LYRICS: LyricsResult = { syncedLyrics: null, plainLyrics: null, lyrics: null, found: false };

/** Build the documented `GET /api/get` URL, omitting absent optional fields. */
export function buildLrclibUrl(params: LyricsParams): string {
  const url = new URL(LRCLIB_ENDPOINT);
  url.searchParams.set('track_name', params.trackName);
  url.searchParams.set('artist_name', params.artistName);
  if (params.albumName) url.searchParams.set('album_name', params.albumName);
  if (typeof params.duration === 'number' && Number.isFinite(params.duration)) {
    url.searchParams.set('duration', String(Math.round(params.duration)));
  }
  return url.toString();
}

/** Normalize a parsed LRCLIB response (single object or search-style array). */
export function parseLrclibJson(data: unknown): LyricsResult {
  const first = Array.isArray(data) ? data[0] : data;
  const body = asObject(first);
  if (!body) return { ...NO_LYRICS };
  const syncedLyrics = asString(body.syncedLyrics);
  const plainLyrics = asString(body.plainLyrics);
  const lyrics = syncedLyrics ?? plainLyrics;
  return { syncedLyrics, plainLyrics, lyrics, found: lyrics !== null };
}

export interface LrcCue {
  /** Cue time in seconds. */
  at: number;
  text: string;
}

const TIME_TAG = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
const WORD_TAG = /<\d{1,2}:\d{1,2}(?:\.\d+)?>/g;
const BRACKET_TAG = /\[[^\]]*\]/g;

/**
 * Parse an LRC string into time-ordered cues. Non-timestamp metadata tags
 * (`[ar:…]`) are ignored, multiple timestamps on one line each produce a cue,
 * and Apple/QQ-style `<mm:ss.cc>` word cues are stripped from the text.
 * Plain (untagged) lyrics yield no cues.
 */
export function parseLrcLines(raw: string | null | undefined): LrcCue[] {
  if (!raw || !/\[\d+:\d+/.test(raw)) return [];
  const cues: LrcCue[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const times = [...line.matchAll(TIME_TAG)];
    if (times.length === 0) continue;
    const text = line
      .replace(TIME_TAG, '')
      .replace(WORD_TAG, '')
      .replace(BRACKET_TAG, '')
      .trim();
    if (!text) continue;
    for (const time of times) {
      cues.push({ at: Number(time[1]) * 60 + Number(time[2]), text });
    }
  }
  return cues.sort((a, b) => a.at - b.at);
}

/** Fetch and parse LRCLIB lyrics. Non-ok/malformed responses mean "not found". */
export async function fetchLyrics(params: LyricsParams, deps: FetchDeps = {}): Promise<LyricsResult> {
  const doFetch = deps.fetch ?? safeFetch;
  const res = await doFetch(buildLrclibUrl(params), {
    headers: { 'User-Agent': deps.userAgent ?? LRCLIB_UA },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return { ...NO_LYRICS };
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return { ...NO_LYRICS };
  }
  return parseLrclibJson(data);
}

/* ── MusicBrainz-style release fields ────────────────────────────────────── */

export interface ReleaseParams {
  artist?: string;
  title?: string;
  barcode?: string;
}

export interface MusicRelease {
  mbid: string;
  title: string;
  artist: string;
  releaseDate: string | null;
  year: number | null;
  country: string | null;
  barcode: string | null;
  trackCount: number | null;
  format: string | null;
  coverArtUrl: string | null;
}

/** Build a MusicBrainz `release` search URL (JSON, single result). */
export function buildMusicBrainzUrl(params: ReleaseParams): string {
  const quote = (s: string): string => s.replace(/"/g, '');
  const parts: string[] = [];
  if (params.artist) parts.push(`artist:"${quote(params.artist)}"`);
  if (params.title) parts.push(`release:"${quote(params.title)}"`);
  if (params.barcode) parts.push(`barcode:${quote(params.barcode)}`);
  const url = new URL(MUSICBRAINZ_ENDPOINT);
  url.searchParams.set('query', parts.join(' AND ') || '*:*');
  url.searchParams.set('fmt', 'json');
  url.searchParams.set('limit', '1');
  return url.toString();
}

/**
 * Normalize a MusicBrainz release (or a `{ releases: [...] }` search response)
 * into a flat shape the app can store. Returns `null` for empty/invalid input.
 */
export function parseMusicBrainzRelease(data: unknown): MusicRelease | null {
  const top = asObject(data);
  const source = top && Array.isArray(top.releases) ? top.releases[0] : data;
  const release = asObject(source);
  if (!release || (!release.id && !release.title)) return null;

  const credits = Array.isArray(release['artist-credit']) ? release['artist-credit'] : [];
  let artist = '';
  credits.forEach((entry, i) => {
    const credit = asObject(entry);
    const name = asString(credit?.name);
    if (!name) return;
    if (artist) {
      // MusicBrainz normally puts `joinphrase` on the credit *before* the
      // phrase; some mirrors attach it to the following credit. Accept both.
      const previous = asObject(credits[i - 1]);
      const join = asString(previous?.joinphrase) ?? asString(credit?.joinphrase) ?? ' & ';
      artist += join;
    }
    artist += name;
  });

  const releaseDate = asString(release.date);
  const yearMatch = releaseDate ? /^\d{4}/.exec(releaseDate) : null;

  let trackCount: number | null = null;
  let format: string | null = null;
  const media = Array.isArray(release.media) ? release.media : [];
  for (const entry of media) {
    const medium = asObject(entry);
    if (!medium) continue;
    const count = medium['track-count'];
    if (typeof count === 'number' && Number.isFinite(count)) trackCount = (trackCount ?? 0) + count;
    if (format === null) format = asString(medium.format);
  }

  const mbid = asString(release.id) ?? '';
  const cover = asObject(release['cover-art-archive']);
  const coverArtUrl =
    mbid && cover?.front === true ? `https://coverartarchive.org/release/${mbid}/front` : null;

  return {
    mbid,
    title: asString(release.title) ?? '',
    artist: artist || 'Unknown Artist',
    releaseDate,
    year: yearMatch ? Number(yearMatch[0]) : null,
    country: asString(release.country),
    barcode: asString(release.barcode),
    trackCount,
    format,
    coverArtUrl,
  };
}

/** Fetch and parse the first MusicBrainz release result. `null` on no match. */
export async function fetchRelease(params: ReleaseParams, deps: FetchDeps = {}): Promise<MusicRelease | null> {
  const doFetch = deps.fetch ?? safeFetch;
  const res = await doFetch(buildMusicBrainzUrl(params), {
    headers: { 'User-Agent': deps.userAgent ?? MUSICBRAINZ_UA },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return null;
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return null;
  }
  return parseMusicBrainzRelease(data);
}
