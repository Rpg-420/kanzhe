import type { Prisma } from '@prisma/client';
import { getPlaybackSnapshot } from './config';
import { playbackUrlFromReplica } from './storage/serve';
import { assertPublicUrl } from './lib/url-guard';
import { safeFetch } from './lib/safe-fetch';

/** Shared helpers: slugs + the archive-first stream probe (Phase-1 port). */
export function slugify(input: string, prefix = ''): string {
  const base = input
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '') || 'x';
  return prefix ? `${prefix}-${base}` : base;
}

/**
 * Collapse a thrown value into a one-line reason. Prisma errors are multi-line
 * (they embed the failing call and a boxed message), which is unreadable once a
 * repeating sweep logs it every tick — so callers log this instead of the raw
 * error. Never throws, and tolerates non-Error throws.
 */
export function why(err: unknown): string {
  const message = (err as { message?: unknown } | null)?.message;
  const text = typeof message === 'string' ? message : String(err);
  const first = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  return first.length > 200 ? `${first.slice(0, 197)}…` : first;
}

/**
 * Coerce a JSON body value to a boolean. `Boolean('false')` is `true`, so the
 * naive cast published private playlists (`isPublic: Boolean(body.isPublic)`),
 * enabled sources and switched kid mode ON when the client sent the string
 * "false". Only real booleans and the literal strings/numbers count; anything
 * else falls back to the declared default.
 */
export function asBool(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : fallback;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === '1') return true;
    if (text === 'false' || text === '0') return false;
  }
  return fallback;
}

/**
 * Track columns that are server-internal and must never leave the API:
 * `sourceUrl` is a filesystem path for locally imported tracks, `searchText` is
 * the folded search corpus, `sourceId` is the upstream id and `syncedLyrics` is
 * served separately by `GET /tracks/:id/lyrics`. Every public track payload goes
 * through `publicTrack`/`publicTracks` — `GET /tracks` already selected a subset,
 * but the detail/rails/artist/playlist routes returned the raw row.
 *
 * `gainDb`/`peak` are intentionally NOT here: a player needs them to normalise
 * loudness, and they describe the audio, not the server.
 *
 * `waveform` IS here: 200 peak columns per row would bloat every detail/list
 * payload, and it has its own endpoint (`GET /tracks/:id/waveform`), so the
 * public track shape is unchanged by the profile being cached.
 */
export const TRACK_SECRET_KEYS = [
  'sourceUrl',
  'searchText',
  'sourceId',
  'syncedLyrics',
  'waveform',
  // Quarantine bookkeeping: a client never needs to know a row is hidden.
  'hiddenFromPublic',
  'hiddenReason',
  // Storage internals: only the derived `playbackUrl` / rewritten coverUrl leave.
  'mediaObject',
  'coverMediaObject',
] as const;

export function publicTrack<T extends object>(track: T): T {
  const copy = { ...track } as Record<string, unknown>;
  // Derived playbackUrl/coverUrl are built from READY Hot replicas before the
  // internal relations are stripped. Off by default (`preferHot` false), so
  // existing payloads are unchanged unless an operator turns the bridge on.
  const media = (copy.mediaObject as { replicas?: Array<{ key?: string }> } | null | undefined) ?? null;
  const coverMedia = (copy.coverMediaObject as { replicas?: Array<{ key?: string }> } | null | undefined) ?? null;
  for (const key of TRACK_SECRET_KEYS) delete copy[key];
  const snapshot = getPlaybackSnapshot();
  if (snapshot.preferHot) {
    const playback = playbackUrlFromReplica(snapshot.hotBase, media?.replicas?.[0]?.key);
    if (playback) copy.playbackUrl = playback;
    // Rewrite the cover only when this track's cover object has a READY Hot
    // replica: a configured coverBase with no uploaded covers must never turn
    // every cover into a 404. Rows without a cover replica keep the API URL.
    const coverReplicaKey = coverMedia?.replicas?.[0]?.key;
    if (
      snapshot.coverBase && coverReplicaKey?.startsWith('covers/v1/')
      && typeof copy.coverUrl === 'string' && copy.coverUrl.startsWith('/api/v1/covers/')
    ) {
      const rewritten = playbackUrlFromReplica(snapshot.coverBase, coverReplicaKey);
      if (rewritten) copy.coverUrl = rewritten;
    }
  }
  return copy as T;
}

/**
 * A quarantined row is filtered, not deleted: the metadata is still true, the file
 * behind it is not. Every public list goes through here, so one check covers the
 * rails, search, artist pages, playlists and radio.
 */
export function publicTracks<T extends object>(tracks: T[]): T[] {
  return tracks
    .filter((track) => (track as { hiddenFromPublic?: boolean }).hiddenFromPublic !== true)
    .map((track) => publicTrack(track));
}

/** The subset of a Track row any client may receive (same keys publicTrack keeps). */
export const TRACK_PUBLIC_SELECT = {
  id: true,
  /** Fetched so publicTracks() can drop it, then stripped by publicTrack(). */
  hiddenFromPublic: true,
  slug: true,
  title: true,
  artistName: true,
  artistId: true,
  albumTitle: true,
  genre: true,
  releaseYear: true,
  coverUrl: true,
  streamUrl: true,
  duration: true,
  qualityBitrate: true,
  source: true,
  isrc: true,
  hasMeasuredStream: true,
  isFeatured: true,
  /**
   * Latest READY Hot replica, so publicTrack() can derive `playbackUrl` when
   * the Hot bridge is switched on. Stripped from every payload right after.
   */
  mediaObject: {
    select: {
      replicas: {
        where: { status: 'READY', backend: 'ftp-hot' },
        select: { key: true },
        orderBy: { verifiedAt: 'desc' },
        take: 1,
      },
    },
  },
  /**
   * Latest READY Hot replica of the cover object, so publicTrack() can rewrite
   * coverUrl to the Hot base only when the cover bytes are actually uploaded.
   */
  coverMediaObject: {
    select: {
      replicas: {
        where: { status: 'READY', backend: 'ftp-hot' },
        select: { key: true },
        orderBy: { verifiedAt: 'desc' },
        take: 1,
      },
    },
  },
  /** Loudness normalisation inputs (lib/loudness.ts turns them into a factor). */
  gainDb: true,
  peak: true,
  createdAt: true,
} satisfies Prisma.TrackSelect;

/**
 * Archive-first gate: a stream URL is only trustworthy if a live Range request
 * answered 2xx/206 AND the bytes are actually audio. A 200 that returns an HTML
 * error/login page is not a stream — reject it (docs/ARCHITECTURE.md).
 *
 * Redirects are followed by hand (max 3) and re-checked through `assertPublicUrl`
 * so a public URL cannot bounce the probe into the internal network.
 */
/** Read at most `max` bytes, then cancel the body — a server that ignores Range must not stream a whole album. */
async function readHead(res: Response, max = 512): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < max) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const slice = value.subarray(0, max - total);
      chunks.push(slice);
      total += slice.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

/** Magic bytes for the containers a browser can actually play. */
function looksLikeAudio(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  const ascii = (start: number, len: number) => String.fromCharCode(...bytes.subarray(start, start + len));
  if (ascii(0, 3) === 'ID3') return true; // MP3 with an ID3 tag
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return true; // MPEG audio frame
  if (ascii(0, 4) === 'fLaC' || ascii(0, 4) === 'OggS' || ascii(0, 4) === 'RIFF') return true;
  if (ascii(4, 4) === 'ftyp') return true; // MP4/M4A
  if (ascii(0, 7) === '#EXTM3U') return true; // HLS playlist
  return false;
}

export interface StreamProbe {
  ok: boolean;
  /** Total object size when the server reports it (Content-Range/Content-Length). */
  totalBytes: number | null;
}

/** Total size from a 206 (`bytes 0-511/4412561`) or a 200 (`Content-Length`). */
function totalBytesFrom(res: Response): number | null {
  const range = res.headers.get('content-range') ?? '';
  const fromRange = /\/(\d+)\s*$/.exec(range);
  if (fromRange) {
    const parsed = Number(fromRange[1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const length = Number(res.headers.get('content-length'));
  return Number.isFinite(length) && length > 0 ? length : null;
}

/**
 * Probe plus what the probe incidentally learned. The size matters: a crawler
 * rarely knows a track's length, and `bytes / (bitrate/8)` is an exact duration
 * for a constant-bitrate MP3, which is what those sources serve.
 */
/**
 * Probe a stream URL. With `{ headOnly: true }` the probe stops after a HEAD
 * (status + content-type, no audio bytes read) — for callers that only need to
 * know the Hot/CDN URL answers without pulling media through the origin. The
 * default keeps the archive-first rule (a body prefix must look like audio).
 */
export async function probeStreamDetails(url: string, options: { headOnly?: boolean } = {}): Promise<StreamProbe> {
  try {
    let current = await assertPublicUrl(url);
    for (let hop = 0; hop < 4; hop += 1) {
      const res = options.headOnly
        ? await safeFetch(current, {
            method: 'HEAD',
            redirect: 'manual',
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            signal: AbortSignal.timeout(15000),
          })
        : await safeFetch(current, {
            redirect: 'manual',
            headers: { Range: 'bytes=0-511', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            signal: AbortSignal.timeout(15000),
          });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!location) return { ok: false, totalBytes: null };
        current = await assertPublicUrl(new URL(location, current).toString());
        continue;
      }
      if (res.status !== 200 && res.status !== 206) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, totalBytes: null };
      }
      const type = (res.headers.get('content-type') ?? '').toLowerCase();
      if (type.includes('text/html') || type.includes('application/json')) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, totalBytes: null }; // error page / JSON API, not audio
      }
      const totalBytes = totalBytesFrom(res);
      if (options.headOnly) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: true, totalBytes };
      }
      // A content-type is client-controlled; the archive-first rule says the bytes
      // themselves must be audio. The old order accepted `audio/*` without ever
      // looking at the body, so a page served as `audio/mpeg` entered the archive.
      const head = await readHead(res);
      return { ok: looksLikeAudio(head), totalBytes };
    }
    return { ok: false, totalBytes: null }; // too many redirects
  } catch {
    return { ok: false, totalBytes: null };
  }
}

export async function probeStream(url: string): Promise<boolean> {
  return (await probeStreamDetails(url)).ok;
}

/**
 * CSV cell: RFC-4180 quoting plus the spreadsheet formula-injection guard
 * (a cell starting with = + - @ or a control tab/CR is prefixed with a quote).
 */
/** Ceiling for list `offset` values: deep OFFSET scans on a big catalogue are
 *  the slowest way to page and nothing in the product needs more than this. */
export const MAX_PAGE_OFFSET = 10_000;

/** Normalise a query `offset` (string or number) to a safe page skip in
 *  [0, MAX_PAGE_OFFSET]. Non-numeric, negative and past-the-cap values clamp
 *  instead of reaching Prisma as NaN or an enormous OFFSET. */
export function pageOffset(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(Math.floor(parsed), MAX_PAGE_OFFSET);
}

export function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  const safe = /^\s*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}
