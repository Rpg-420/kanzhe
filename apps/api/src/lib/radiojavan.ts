/**
 * RadioJavan private desktop API (rj-deskcloud.com/api2) helpers.
 *
 * The HTML site sits behind a Cloudflare challenge for Iranian clients, but the
 * app API answers directly from Iran with the desktop client headers. These
 * helpers are the single source of truth for host checks, lyric conversion and
 * the small pure field mapping used by the resolver/enrichment/crawler scripts.
 */
export const RJ_API2_BASE = 'https://rj-deskcloud.com/api2';
export const RJ_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) RadioJavan/5.2.0 Chrome/130.0.6723.118 Electron/33.2.0 Safari/537.36';
export const RJ_API2_HEADERS: Record<string, string> = {
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US',
  'x-rj-user-agent': 'Radio Javan/5.2.0 (Desktop) com.radioJavan.rj.desktop',
  'User-Agent': RJ_USER_AGENT,
};

export interface RjApi2Track {
  id?: number | string;
  title?: string;
  artist?: string;
  song?: string;
  link?: string;
  photo?: string;
  thumbnail?: string;
  duration?: number;
  permlink?: string;
  share_link?: string;
  album_album?: string;
  album?: string | { id?: number; album?: string; artist?: string };
  release_year?: number | string;
  date?: string;
  lyric?: string;
  lyric_synced?: Array<{ time?: number; text?: string }> | unknown;
  explicit?: boolean;
  [key: string]: unknown;
}

export async function fetchRjApi2Sized<T = unknown>(
  endpoint: string,
  params: Record<string, string | number> = {},
  timeoutMs = 8000,
): Promise<{ data: T; bytes: number }> {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  const res = await fetch(`${RJ_API2_BASE}/${endpoint.replace(/^\//, '')}${qs ? `?${qs}` : ''}`, {
    headers: RJ_API2_HEADERS,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`rj api2 ${endpoint} ${res.status}`);
  const text = await res.text();
  const bytes = new TextEncoder().encode(text).byteLength;
  return { data: JSON.parse(text) as T, bytes };
}

export async function fetchRjApi2<T = unknown>(
  endpoint: string,
  params: Record<string, string | number> = {},
  timeoutMs = 8000,
): Promise<T> {
  return (await fetchRjApi2Sized<T>(endpoint, params, timeoutMs)).data;
}

/** Both the legacy mirror and the current `rjmda-ircontent.app` mirror. */
export function isRadioJavanMediaUrl(url: unknown): url is string {
  return typeof url === 'string'
    && /^https:\/\/host[12]\.(?:rjmedia-content|rjmda-ircontent|mediacon-rj)\.(?:app)\//.test(url);
}

/** Numeric RadioJavan song id from `/media/mp3/mp3-256/9304-hash.mp3` style URLs. */
export function extractRjTrackId(url: unknown): number | null {
  if (typeof url !== 'string') return null;
  const m = /\/(?:mp3-256|aac-256|aac-128)\/(\d+)-[A-Za-z0-9]+\.(?:mp3|m4a)/.exec(url)
    || /\/mp3\/(\d+)-[A-Za-z0-9]+\.(?:mp3|m4a)/.exec(url);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function lrcStamp(seconds: number): string {
  const totalCs = Math.max(0, Math.round(seconds * 100));
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60);
  return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`;
}

/** Convert `lyric_synced` rows to an LRC document; null when unusable. */
export function rjSyncedLyricsToLrc(rows: unknown): string | null {
  if (!Array.isArray(rows)) return null;
  const lines = rows
    .map((row) => row as { time?: unknown; text?: unknown })
    .filter((row) => typeof row?.time === 'number' && Number.isFinite(row.time) && typeof row.text === 'string' && row.text.trim())
    .map((row) => ({ time: row.time as number, text: (row.text as string).trim() }))
    .sort((a, b) => a.time - b.time);
  if (lines.length === 0) return null;
  return lines.map((line) => `${lrcStamp(line.time)}${line.text}`).join('\n');
}

/** Prefer timed LRC; fall back to the plain lyric field the app also returns. */
export function rjLyricsFromSong(data: unknown): string | null {
  const d = data as RjApi2Track | null;
  const synced = rjSyncedLyricsToLrc(d?.lyric_synced);
  if (synced) return synced;
  if (typeof d?.lyric === 'string' && d.lyric.trim()) return d.lyric.trim();
  return null;
}

export interface RjEnrichment {
  duration?: number;
  albumTitle?: string;
  releaseYear?: number;
  coverUrl?: string;
  syncedLyrics?: string;
  qualityBitrate?: number;
  sourceUrl?: string;
}

function parseYear(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 1800 && value < 2200 ? Math.round(value) : null;
  if (typeof value === 'string') {
    const m = /\b(19\d{2}|20\d{2})\b/.exec(value);
    return m ? Number(m[1]) : null;
  }
  return null;
}

/** Map the useful subset of an API2 song response to Track fields. */
export function rjEnrichmentFromSong(data: unknown): RjEnrichment {
  const d = (data ?? {}) as RjApi2Track;
  const out: RjEnrichment = {};
  const duration = Number(d.duration);
  if (Number.isFinite(duration) && duration > 0) out.duration = Math.round(duration);
  const album = typeof d.album_album === 'string' ? d.album_album
    : typeof d.album === 'string' ? d.album
      : d.album && typeof d.album === 'object' ? d.album.album : undefined;
  if (typeof album === 'string' && album.trim()) out.albumTitle = album.trim();
  const year = parseYear(d.release_year) ?? parseYear(d.date) ?? parseYear((d as { created_at?: string }).created_at);
  if (year) out.releaseYear = year;
  const photo = typeof d.photo === 'string' && d.photo ? d.photo : typeof d.thumbnail === 'string' ? d.thumbnail : null;
  if (photo && /^https:\/\//.test(photo)) out.coverUrl = photo;
  const lyrics = rjLyricsFromSong(d);
  if (lyrics) out.syncedLyrics = lyrics;
  if (typeof d.link === 'string' && /\/mp3-256\//.test(d.link)) out.qualityBitrate = 256;
  if (typeof d.share_link === 'string' && /^https:\/\//.test(d.share_link)) out.sourceUrl = d.share_link;
  return out;
}
