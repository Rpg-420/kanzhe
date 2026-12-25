/**
 * Metadata enrichment helpers — LRCLIB lyrics and MusicBrainz-style release
 * fields. Pure and dependency-light: every function is deterministic for a
 * given input, and the two network helpers take an injectable `fetch`, so
 * callers (and tests) can supply the SSRF-safe `safeFetch` wrapper or a fake.
 *
 * Nothing here writes to the database or reads global state. The API/C worker
 * decides when to call these and what to persist.
 *
 * The network helpers never throw: a rejected fetch, an aborted request, a body
 * over `safeFetch`'s byte budget or a malformed payload all resolve to the same
 * typed "not found" (`NO_LYRICS` / `null`) as an upstream 404.
 */
import { safeFetch } from './lib/safe-fetch';

export const LRCLIB_ENDPOINT = 'https://lrclib.net/api/get';
export const LRCLIB_SEARCH_ENDPOINT = 'https://lrclib.net/api/search';
export const LYRICS_OVH_ENDPOINT = 'https://api.lyrics.ovh/v1';
export const MUSICBRAINZ_ENDPOINT = 'https://musicbrainz.org/ws/2/release/';
export const MUSICBRAINZ_RECORDING_ENDPOINT = 'https://musicbrainz.org/ws/2/recording/';

const LRCLIB_UA = 'KanzheRadio/0.1 (https://github.com/)';
// MusicBrainz requires a contactable User-Agent on every request.
const MUSICBRAINZ_UA = 'KanzheRadio/0.1 ( https://github.com/ )';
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

export const NO_LYRICS: LyricsResult = { syncedLyrics: null, plainLyrics: null, lyrics: null, found: false };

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

/** Build the LRCLIB search query URL when exact match misses. */
export function buildLrclibSearchUrl(params: LyricsParams): string {
  const url = new URL(LRCLIB_SEARCH_ENDPOINT);
  url.searchParams.set('q', `${params.artistName} ${params.trackName}`.trim());
  return url.toString();
}

/** Build the lyrics.ovh free public API URL for plain lyrics fallback. */
export function buildLyricsOvhUrl(params: LyricsParams): string {
  return `${LYRICS_OVH_ENDPOINT}/${encodeURIComponent(params.artistName.trim())}/${encodeURIComponent(params.trackName.trim())}`;
}

/** Parse a response from lyrics.ovh (`{ lyrics: string }`). */
export function parseLyricsOvhJson(data: unknown): LyricsResult {
  const body = asObject(data);
  if (!body) return { ...NO_LYRICS };
  const lyrics = asString(body.lyrics);
  if (!lyrics) return { ...NO_LYRICS };
  const cleaned = lyrics.trim();
  return {
    syncedLyrics: null,
    plainLyrics: cleaned,
    lyrics: cleaned,
    found: cleaned.length > 0,
  };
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

// `[mm:ss.xx]` and `[hh:mm:ss.xx]` (the latter emitted by several LRC writers).
// Hours are listed first so the three-field alternative wins on `[hh:mm:ss]`.
const TIME_TAG = /\[(\d{1,3}):(\d{1,2}):(\d{1,2}(?:\.\d+)?)\]|\[(\d+):(\d{1,2}(?:\.\d+)?)\]/g;
const WORD_TAG = /<\d{1,2}:\d{1,2}(?:\.\d+)?>/g;
const BRACKET_TAG = /\[[^\]]*\]/g;

/**
 * Parse an LRC string into time-ordered cues. Non-timestamp metadata tags
 * (`[ar:…]`) are ignored, multiple timestamps on one line each produce a cue,
 * and Apple/QQ-style `<mm:ss.cc>` word cues are stripped from the text.
 * An optional hours field (`[01:02:03.00]`) is expanded into seconds.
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
      const at = time[1] !== undefined
        ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3])
        : Number(time[4]) * 60 + Number(time[5]);
      cues.push({ at, text });
    }
  }
  return cues.sort((a, b) => a.at - b.at);
}

/**
 * Fetch lyrics through a multi-tier cascade (inspired by unstream):
 * 1. Primary: LRCLIB exact get (synced LRC)
 * 2. Fallback 1: LRCLIB search query (synced or plain)
 * 3. Fallback 2: lyrics.ovh free public API (plain text)
 * Every failure mode resolves gracefully to the typed "not found" result.
 */
export async function fetchLyrics(params: LyricsParams, deps: FetchDeps = {}): Promise<LyricsResult> {
  const fetcher = deps.fetch ?? safeFetch;
  const headers = { 'User-Agent': deps.userAgent ?? LRCLIB_UA };

  // Tier 1: LRCLIB exact get
  try {
    const res = await fetcher(buildLrclibUrl(params), {
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const data: unknown = await res.json();
      const parsed = parseLrclibJson(data);
      if (parsed.found) return parsed;
    } else {
      await res.body?.cancel().catch(() => undefined);
    }
  } catch {
    // Proceed to tier 2
  }

  // Tier 2: LRCLIB search query
  try {
    const res = await fetcher(buildLrclibSearchUrl(params), {
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const data: unknown = await res.json();
      const parsed = parseLrclibJson(data);
      if (parsed.found) return parsed;
    } else {
      await res.body?.cancel().catch(() => undefined);
    }
  } catch {
    // Proceed to tier 3
  }

  // Tier 3: lyrics.ovh fallback
  try {
    const res = await fetcher(buildLyricsOvhUrl(params), {
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const data: unknown = await res.json();
      const parsed = parseLyricsOvhJson(data);
      if (parsed.found) return parsed;
    } else {
      await res.body?.cancel().catch(() => undefined);
    }
  } catch {
    // All tiers exhausted
  }

  return { ...NO_LYRICS };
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

/**
 * Every Lucene metacharacter, including the doubled `&&` / `||` operators (both
 * characters are escaped individually, which also covers them when doubled).
 */
const LUCENE_SPECIAL = /[\\+\-!(){}[\]^"~*?:&|/]/g;

/** Escape all Lucene specials so user-supplied text is a literal phrase/term. */
export function escapeLucene(value: string): string {
  return value.replace(LUCENE_SPECIAL, '\\$&');
}

/** MusicBrainz IDs are UUIDs; nothing else may reach a cover-art URL. */
const MBID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Build a MusicBrainz `release` search URL (JSON, single result). */
export function buildMusicBrainzUrl(params: ReleaseParams): string {
  const parts: string[] = [];
  if (params.artist) parts.push(`artist:"${escapeLucene(params.artist)}"`);
  if (params.title) parts.push(`release:"${escapeLucene(params.title)}"`);
  if (params.barcode) parts.push(`barcode:${escapeLucene(params.barcode)}`);
  const url = new URL(MUSICBRAINZ_ENDPOINT);
  url.searchParams.set('query', parts.join(' AND ') || '*:*');
  url.searchParams.set('fmt', 'json');
  url.searchParams.set('limit', '1');
  return url.toString();
}

/** Build a MusicBrainz `recording` search URL (JSON, single result). */
export function buildMusicBrainzRecordingUrl(params: ReleaseParams): string {
  const parts: string[] = [];
  if (params.artist) parts.push(`artist:"${escapeLucene(params.artist)}"`);
  if (params.title) parts.push(`recording:"${escapeLucene(params.title)}"`);
  const url = new URL(MUSICBRAINZ_RECORDING_ENDPOINT);
  url.searchParams.set('query', parts.join(' AND ') || '*:*');
  url.searchParams.set('fmt', 'json');
  url.searchParams.set('limit', '1');
  return url.toString();
}

/**
 * Normalize a MusicBrainz release (or a `{ releases: [...] }` search response)
 * into a flat shape the app can store. Returns `null` for empty/invalid input,
 * including a release whose `id` is not a UUID-shaped MBID.
 */
export function parseMusicBrainzRelease(data: unknown): MusicRelease | null {
  const top = asObject(data);
  let source = top && Array.isArray(top.releases) ? top.releases[0] : data;
  if (!source && top && Array.isArray(top.recordings) && top.recordings[0]) {
    const rec = asObject(top.recordings[0]);
    if (rec && Array.isArray(rec.releases) && rec.releases[0]) {
      source = rec.releases[0];
    }
  }
  const release = asObject(source);
  if (!release || (!release.id && !release.title)) return null;

  const mbid = asString(release.id);
  if (!mbid || !MBID_RE.test(mbid)) return null;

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

  const cover = asObject(release['cover-art-archive']);
  const coverArtUrl =
    cover?.front === true ? `https://coverartarchive.org/release/${mbid}/front` : null;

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

/**
 * Fetch and parse the first MusicBrainz release result. `null` on no match or
 * on any fetch/parse failure (transport, timeout, byte budget, bad JSON).
 */
export async function fetchRelease(params: ReleaseParams, deps: FetchDeps = {}): Promise<MusicRelease | null> {
  const doFetch = deps.fetch ?? safeFetch;
  const headers = { 'User-Agent': deps.userAgent ?? MUSICBRAINZ_UA };
  try {
    const res = await doFetch(buildMusicBrainzUrl(params), {
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const data: unknown = await res.json();
      const parsed = parseMusicBrainzRelease(data);
      if (parsed) return parsed;
    } else {
      await res.body?.cancel().catch(() => undefined);
    }
  } catch {
    // Release lookup failed; attempt fallback below
  }

  // Fallback: search as a recording if release title did not match an album
  if (params.title) {
    try {
      const recRes = await doFetch(buildMusicBrainzRecordingUrl(params), {
        headers,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (recRes.ok) {
        const data: unknown = await recRes.json();
        return parseMusicBrainzRelease(data);
      }
      await recRes.body?.cancel().catch(() => undefined);
    } catch {
      return null;
    }
  }

  return null;
}
