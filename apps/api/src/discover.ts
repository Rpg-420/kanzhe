/**
 * Discovery — charts, search and importing (docs/FEATURES.md).
 *
 * Two hard rules:
 *   1. Never store a demo. Deezer and Apple only publish a 30-second clip, so
 *      their audio is never archived: the metadata is kept and the stream is
 *      resolved by our own chain, which returns the full track.
 *   2. Never store an unverified direct URL. A crawler/import URL is probed
 *      before it becomes a Track; a resolver URL cannot be probed up front, so
 *      it is stored unmeasured and the stream-health patrol verifies it later.
 */
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import type { FastifyInstance } from 'fastify';
import { SOURCES, extractMp3s, parseJioSaavnItem, parseDeezerItem, USER_AGENT, type ExternalStreamTrack } from '@kanzhe/sourcer';
import { prisma } from './db';
import { audioCachePath, ensureCachedAudio, serveCachedAudio, warmDirectAudioCache } from './audio-cache';
import { GENRES, GENRE_LANGS, FINGLISH_LABELS, genreLabel, genrePages, genreQueries } from './genres';
import { enqueueWarm } from './warm-queue';
import { mirrorCover, resolveAndMirrorCover } from './covers';
import { slugify, probeStream, publicTrack, why } from './lib';
import { buildTrackSearchText, foldConsonants, normalizeFa } from './lib/search-core';
import { fetchRjApi2, isRadioJavanMediaUrl, type RjApi2Track } from './lib/radiojavan';
import { userFromRequest } from './auth';
import { requirePermission } from './acl';
import { resolveOrCreateArtist } from './lib/artist-match';
import { safeFetch } from './lib/safe-fetch';
import { localizeAudioInput } from './lib/local-audio-input';
import { assertPublicRedirect, assertPublicUrl } from './lib/url-guard';
import { fetchSyncedLyricsFromLrclib } from './lyrics-lrclib';
import { backfillLyrics } from './lyrics-backfill';
import { backfillCovers } from './catalogue-health';
import { generateSmartCatalogPlaylists } from './playlists-auto';
import {
  TELEGRAM_CRAWL_SOURCES,
  crawlTelegramSource,
  parseTelegramUsername,
  searchTelegramPresets,
} from './telegram-crawler';
import {
  fetchItunesAlbumTracks,
  fetchSpotifyEntity,
  parseSpotifyUrl,
  searchDiscographyMetadata,
} from './spotify-crawler';
import {
  InvalidMediaUrlError,
  YtdlpUnavailableError,
  listChannelOrPlaylistWithYtdlp,
  resolveMediaWithYtdlp,
  resolveSearchMediaWithYtdlp,
  searchYtdlp,
} from './ytdlp-worker';

export type { ExternalStreamTrack };

export interface DiscoveredAlbum {
  id: string;
  title: string;
  artist: string;
  coverUrl?: string;
  trackCount?: number;
  year?: string;
  source: 'JIOSAAVN' | 'DEEZER' | 'AUDIUS';
}

/**
 * True when a URL can only ever be a short demo clip. Deezer serves its 30-second
 * preview from `*.dzcdn.net`, Apple from `audio-ssl.itunes.com` / `mzstatic`
 * (`...-preview.m4a`), and any provider may use a `/preview/` path segment.
 *
 * The duration rule is the last line of defence: a source that lies about the
 * track length but hands back a 30-second file still gets caught by it.
 */
export function isPreviewDemoUrl(url: string, durationSeconds?: number): boolean {
  let host = '';
  let path = '';
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    path = parsed.pathname.toLowerCase();
  } catch {
    // Not a parseable URL: the string checks below still apply.
  }
  if (/(^|\.)dzcdn\.net$/.test(host)) return true;
  if (/(^|\.)audio-ssl\.itunes\.com$/.test(host) || /(^|\.)itunes\.apple\.com$/.test(host)) return true;
  if (/(^|\.)mzstatic\.com$/.test(host) && /preview|\.m4a$/.test(path)) return true;
  if (/cdnt-preview/i.test(url)) return true;
  if (/\/(preview|previews|demo)\//i.test(url)) return true;
  // The crawler sources serve whole files, so a 40-second interlude from one of
  // them is a real track, not a demo. Only "short" from an unknown host is
  // treated as a clip.
  if (isFullAudioHost(host)) return false;
  if (typeof durationSeconds === 'number' && durationSeconds > 0 && durationSeconds < 45) return true;
  return false;
}

/** Hosts whose offered files are always the complete track (from SOURCES). */
const FULL_AUDIO_HOSTS = SOURCES.map((source) => {
  try {
    return new URL(source.baseUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}).filter(Boolean);

/** Base host or any subdomain of it (the MP3s usually live on `dl.`). */
function isFullAudioHost(host: string): boolean {
  if (!host) return false;
  return FULL_AUDIO_HOSTS.some((base) => host === base || host.endsWith(`.${base}`));
}

/**
 * Providers whose catalogue is metadata + a 30-second clip. Their audio is never
 * archived: the metadata is kept and the stream is resolved by our own chain,
 * which returns the full track (SoundCloud/YouTube/…).
 */
export const PREVIEW_ONLY_SOURCES = new Set(['DEEZER', 'ITUNES']);

/** The stream URL we store for a track we cannot take audio from directly. */
export function resolverStreamUrl(artist: string, title: string): string {
  return `/api/v1/discover/yt-search/${encodeURIComponent(`${artist} - ${title}`.trim())}`;
}

/**
 * One source → `sourceId` prefix map. A single `saavn-` prefix for JioSaavn,
 * Audius and Apple rows made ids collide ACROSS providers and stamped Audius /
 * iTunes imports as JioSaavn ones. Every writer of `sourceId` — the importer,
 * the album/artist crawlers and the stream patrol — goes through here so they
 * all agree on the same key.
 */
export function sourceIdPrefix(source: string): string {
  switch (String(source ?? '').trim().toUpperCase()) {
    case 'DEEZER': return 'deezer';
    case 'AUDIUS': return 'audius';
    case 'ITUNES': return 'itunes';
    case 'SPOTIFY': return 'spalb';
    case 'YOUTUBE': return 'youtube';
    case 'JIOSAAVN': return 'saavn';
    default: return String(source ?? '').trim().toLowerCase().slice(0, 6) || 'crawl';
  }
}

/** Provider result with a case-preserving provider source tag (e.g. 'audius'). */
export type DiscoverStreamTrack = Omit<ExternalStreamTrack, 'source'> & { source: string };

/** Legacy/short id prefixes a discovery result may already carry, per source. */
const SOURCE_ID_ALIASES: Record<string, string[]> = {
  JIOSAAVN: ['saavn'],
  AUDIUS: ['audius'],
  DEEZER: ['deezer'],
  ITUNES: ['itunes'],
  SPOTIFY: ['spalb', 'sp'],
  YOUTUBE: ['youtube', 'yt'],
  SOUNDCLOUD: ['soundcloud', 'soundc', 'sc'],
};

/**
 * Stable dedupe key for an imported discovery item.
 *
 * A `Date.now()` suffix made every batch row look new, so the `findUnique`
 * dedupe check could never hit. The id is `prefix + upstream id` when we have
 * an upstream id (stripping any provider prefix the preview already added, so
 * `yt-…` normalises to `youtube-…`); the random suffix is only a fallback for
 * items with no id at all.
 */
export function sourceIdForItem(source: string, itemId?: string | null): string {
  const sourceUpper = String(source ?? '').trim().toUpperCase();
  const prefix = sourceIdPrefix(sourceUpper);
  let raw = typeof itemId === 'string' ? itemId.trim() : '';
  if (raw) {
    const aliases = new Set([prefix, ...(SOURCE_ID_ALIASES[sourceUpper] ?? [])]);
    for (const alias of aliases) {
      if (!alias) continue;
      if (raw.toLowerCase().startsWith(`${alias.toLowerCase()}-`)) {
        raw = raw.slice(alias.length + 1);
        break;
      }
    }
  }
  if (raw) return `${prefix}-${raw}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Hosts the Persian-site preview branch is allowed to fetch.
 *
 * Matching must be EXACT (a `www.` prefix aside): the regex this replaced only
 * anchored the start of the string, so `nex1music.com.attacker.example` — and
 * any host whose name merely began with an allowed domain — passed, and the
 * request then went out through the global `fetch`, outside the SSRF guard that
 * the rest of the codebase funnels every user-supplied URL through.
 */
const PERSIAN_SITE_HOSTS = ['mytehranmusic.com', 'mifa-music.ir', 'nex1music.com', 'ir-music.ir'] as const;

/** True only for an http(s) URL whose host IS one of the Persian sites. */
function isPersianSiteUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    return PERSIAN_SITE_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

export interface DiscoveredItem {
  title: string;
  artist: string;
  kind: 'track' | 'podcast';
  source: 'DEEZER' | 'ITUNES';
  externalId: string;
  coverUrl?: string;
  /** Podcast feed URL, when the provider exposes one. */
  feedUrl?: string;
}

/**
 * JSON from a music API, with the EU relay as the fallback transport.
 *
 * Audius answers 403 (Cloudflare) and JioSaavn/Deezer/iTunes simply never
 * connect from an Iranian host — so every one of those catalogue sources was
 * silently returning [] and a genre crawl could only ever find YouTube repeats.
 * The relay was built for this exact wall; retry the call through it.
 */
async function getJson<T>(url: string): Promise<T> {
  const headers = { 'User-Agent': 'KanzheRadio/0.6 (+self-hosted)' };
  const relayBase = process.env.EU_RELAY_URL?.trim().replace(/\/relay\/?$/, '');
  const relaySecret = process.env.EU_RELAY_SECRET?.trim();
  const relayCall = async (): Promise<T> => {
    if (!relayBase || !relaySecret) throw new Error('relay not configured');
    const res = await fetch(`${relayBase}/relay?url=${encodeURIComponent(url)}`, {
      headers: { ...headers, 'x-relay-secret': relaySecret },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`relay ${res.status}`);
    return (await res.json()) as T;
  };
  const directCall = async (ms: number): Promise<T> => {
    const res = await fetch(url, { signal: AbortSignal.timeout(ms), headers });
    if (!res.ok) throw new Error(`upstream ${res.status}`);
    return (await res.json()) as T;
  };
  // Cloudflare-gated / geo-blocked hosts waste the whole direct timeout before
  // the relay; go through the edge worker (DO alarm egress) first.
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { /* keep empty */ }
  const relayFirst = host === 'play.radiojavan.com'
    || host === 'api.audius.co' || host.endsWith('.audius.co')
    || host === 'api.deezer.com' || host.endsWith('.deezer.com')
    || host === 'saavn.dev' || host.endsWith('.saavn.dev');
  if (relayFirst && relayBase && relaySecret) {
    try { return await relayCall(); } catch { /* fall back to direct */ }
    return directCall(15_000);
  }
  try {
    return await directCall(15_000);
  } catch (err) {
    if (!relayBase || !relaySecret) throw err;
    return relayCall();
  }
}

/** Deezer global top tracks — a discovery rail, not a library. */
export async function fetchDeezerChart(limit = 30): Promise<DiscoveredItem[]> {
  const data = await getJson<{
    data?: Array<{ id: number; title: string; artist?: { name: string }; album?: { cover_medium?: string } }>;
  }>(`https://api.deezer.com/chart/0/tracks?limit=${Math.min(Math.max(limit, 1), 100)}`);
  return (data.data ?? []).map((t) => ({
    title: t.title,
    artist: t.artist?.name ?? 'Unknown Artist',
    kind: 'track' as const,
    source: 'DEEZER' as const,
    externalId: String(t.id),
    coverUrl: t.album?.cover_medium,
  }));
}

/** iTunes podcast search (Persian-friendly — pass a Persian term). */
export async function searchItunesPodcasts(term: string, limit = 20): Promise<DiscoveredItem[]> {
  const url = `https://itunes.apple.com/search?media=podcast&term=${encodeURIComponent(term)}&limit=${Math.min(Math.max(limit, 1), 50)}`;
  const data = await getJson<{
    results?: Array<{ collectionId: number; collectionName: string; artistName: string; artworkUrl100?: string; feedUrl?: string }>;
  }>(url);
  return (data.results ?? []).map((p) => ({
    title: p.collectionName,
    artist: p.artistName,
    kind: 'podcast' as const,
    source: 'ITUNES' as const,
    externalId: String(p.collectionId),
    coverUrl: p.artworkUrl100,
    feedUrl: p.feedUrl,
  }));
}

/** Search JioSaavn API for high-bitrate (320kbps) streamable tracks. */
/**
 * Run a provider call with a hard ceiling.
 *
 * A preview fans out to five providers; before this, the slowest one owned the
 * whole request (a dead Deezer hop held the panel for 11 s, and a genre crawl
 * with a stalled provider reached 22 s). Every provider now has its own budget,
 * so the response is bounded by the SLOWEST HEALTHY provider instead of the
 * slowest failing one, and a timeout degrades to "this source found nothing".
 */
/**
 * A probe with a budget, for bulk paths.
 *
 * `probeStream` allows four redirect hops at 15 s each, which is right for a
 * one-off import and wrong inside a batch: fifty rows × one slow host turned a
 * 30-second import into minutes. In a batch a stream that has not answered in
 * eight seconds is treated as dead — the health patrol re-checks it later.
 */
async function probeStreamWithin(url: string, ms: number): Promise<boolean> {
  return providerTimeout(probeStream(url).catch(() => false), ms, false);
}

function providerTimeout<T>(promise: Promise<T>, ms: number, fallback: T, onTimeout?: () => void): Promise<T> {
  return new Promise<T>((resolve) => {
    if (onTimeout) {
      // A cancellable child (yt-dlp): abort at the deadline and wait for the
      // process to actually exit so the shared slot is not released while the
      // old child is still running.
      const timer = setTimeout(() => { onTimeout(); }, ms);
      promise.then(
        (v) => { clearTimeout(timer); resolve(v); },
        () => { clearTimeout(timer); resolve(fallback); },
      );
      return;
    }
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      () => { clearTimeout(timer); resolve(fallback); },
    );
  });
}

/** Kick the smart-playlist rebuild off the request path; failures are logged, never fatal. */
function scheduleSmartPlaylists(): void {
  void generateSmartCatalogPlaylists().catch((err) => {
    console.warn(`[discover] smart catalog playlists failed: ${why(err)}`);
    return [];
  });
}

export async function searchJioSaavn(query: string, limit = 20): Promise<ExternalStreamTrack[]> {
  const url = `https://saavn.dev/api/search/songs?query=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit, 1), 50)}`;
  try {
    const data = await getJson<{ data?: { results?: unknown[] } }>(url);
    const results = data.data?.results ?? [];
    return results.map(parseJioSaavnItem).filter((t): t is ExternalStreamTrack => t !== null);
  } catch {
    return [];
  }
}

/** Search Audius for FULL-LENGTH keyless MP3/AAC tracks (no 30s demo cap). */
export async function searchAudius(query: string, limit = 20): Promise<DiscoverStreamTrack[]> {
  const url = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit, 1), 40)}&app_name=KanzheRadio`;
  try {
    const data = await getJson<{
      data?: Array<{
        id?: string;
        title?: string;
        duration?: number;
        genre?: string;
        artwork?: { '480x480'?: string; '1000x1000'?: string; '150x150'?: string };
        user?: { name?: string };
      }>;
    }>(url);
    return (data.data ?? [])
      .filter((t) => Boolean(t.id && t.title && (!t.duration || t.duration >= 45)))
      .map((t) => ({
        id: String(t.id),
        title: String(t.title ?? '').trim(),
        artist: t.user?.name?.trim() || 'Unknown Artist',
        streamUrl: `https://api.audius.co/v1/tracks/${encodeURIComponent(String(t.id))}/stream?app_name=KanzheRadio`,
        coverUrl: t.artwork?.['480x480'] ?? t.artwork?.['1000x1000'] ?? t.artwork?.['150x150'],
        duration: Math.max(0, Math.round(Number(t.duration) || 0)),
        bitrate: 320,
        source: 'audius',
      }));
  } catch {
    return [];
  }
}

/** Search Audius for full albums / playlists. */
export async function searchAudiusAlbums(query: string, limit = 15): Promise<DiscoveredAlbum[]> {
  const url = `https://api.audius.co/v1/playlists/search?query=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit, 1), 30)}&app_name=KanzheRadio`;
  try {
    const data = await getJson<{
      data?: Array<{
        id?: string;
        playlist_name?: string;
        is_album?: boolean;
        artwork?: { '480x480'?: string; '150x150'?: string };
        user?: { name?: string };
        playlist_contents?: unknown[];
      }>;
    }>(url);
    return (data.data ?? [])
      .filter((p) => Boolean(p.id && p.playlist_name))
      .map((p) => ({
        id: String(p.id),
        title: String(p.playlist_name ?? '').trim(),
        artist: p.user?.name?.trim() || 'Unknown Artist',
        coverUrl: p.artwork?.['480x480'] ?? p.artwork?.['150x150'],
        trackCount: Array.isArray(p.playlist_contents) ? p.playlist_contents.length : undefined,
        source: 'AUDIUS' as const,
      }));
  } catch {
    return [];
  }
}

/**
 * Playlist candidates for a genre.
 *
 * "Crawl by genre" only ever produced loose tracks; the albums/playlists that
 * actually hold a scene were invisible. These helpers ask each source for
 * playlists (not tracks) so the admin can see a 60-track «رپ فارسی» list and
 * pull it in, instead of hand-picking singles one by one.
 */
export interface DiscoveredPlaylist {
  id: string;
  title: string;
  owner: string;
  coverUrl?: string;
  trackCount?: number;
  source: string;
  /** Query to hand the normal preview crawler if the admin wants its tracks. */
  importQuery: string;
  deepLink?: string;
}

async function searchJioSaavnPlaylists(query: string, limit = 12): Promise<DiscoveredPlaylist[]> {
  const url = `https://saavn.dev/api/search/playlists?query=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit, 1), 30)}`;
  try {
    const data = await getJson<{
      data?: { results?: Array<{ id?: string; name?: string; songCount?: number; image?: Array<{ url?: string }>; url?: string }> };
    }>(url);
    return (data.data?.results ?? [])
      .filter((p) => Boolean(p.id && p.name))
      .map((p) => ({
        id: String(p.id),
        title: String(p.name).trim(),
        owner: 'JioSaavn',
        coverUrl: p.image?.[p.image.length - 1]?.url ?? p.image?.[0]?.url,
        trackCount: typeof p.songCount === 'number' ? p.songCount : undefined,
        source: 'JIOSAAVN',
        importQuery: String(p.name).trim(),
        deepLink: p.url,
      }));
  } catch {
    return [];
  }
}

async function searchDeezerPlaylists(query: string, limit = 12): Promise<DiscoveredPlaylist[]> {
  const url = `https://api.deezer.com/search/playlist?q=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit, 1), 40)}`;
  try {
    const data = await getJson<{
      data?: Array<{ id?: number; title?: string; nb_tracks?: number; picture_medium?: string; link?: string; user?: { name?: string } }>;
    }>(url);
    return (data.data ?? [])
      .filter((p) => Boolean(p.id && p.title))
      .map((p) => ({
        id: String(p.id),
        title: String(p.title).trim(),
        owner: p.user?.name?.trim() || 'Deezer',
        coverUrl: p.picture_medium,
        trackCount: typeof p.nb_tracks === 'number' ? p.nb_tracks : undefined,
        source: 'DEEZER',
        importQuery: String(p.title).trim(),
        deepLink: p.link,
      }));
  } catch {
    return [];
  }
}

/** Search Deezer API for preview streams and track metadata. */
export async function searchDeezer(query: string, limit = 20): Promise<ExternalStreamTrack[]> {
  const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit, 1), 50)}`;
  try {
    const data = await getJson<{ data?: unknown[] }>(url);
    const results = data.data ?? [];
    return results.map(parseDeezerItem).filter((t): t is ExternalStreamTrack => t !== null);
  } catch {
    return [];
  }
}

/** Search JioSaavn API for full albums. */
export async function searchJioSaavnAlbums(query: string, limit = 15): Promise<DiscoveredAlbum[]> {
  const url = `https://saavn.dev/api/search/albums?query=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit, 1), 30)}`;
  try {
    const data = await getJson<{
      data?: {
        results?: Array<{
          id?: string;
          name?: string;
          title?: string;
          year?: string | number;
          songCount?: number | string;
          image?: Array<{ url?: string; link?: string }>;
          artists?: { primary?: Array<{ name?: string }> };
        }>;
      };
    }>(url);
    return (data.data?.results ?? [])
      .filter((a) => Boolean(a.id && (a.name || a.title)))
      .map((a) => {
        const imgs = Array.isArray(a.image) ? a.image : [];
        const bestImg = imgs[imgs.length - 1];
        return {
          id: String(a.id),
          title: String(a.name ?? a.title ?? '').trim(),
          artist: a.artists?.primary?.[0]?.name?.trim() || 'Unknown Artist',
          coverUrl: bestImg?.url ?? bestImg?.link,
          trackCount: Number(a.songCount) || undefined,
          year: a.year ? String(a.year) : undefined,
          source: 'JIOSAAVN' as const,
        };
      });
  } catch {
    return [];
  }
}

/** Search Deezer API for full albums. */
export async function searchDeezerAlbums(query: string, limit = 15): Promise<DiscoveredAlbum[]> {
  const url = `https://api.deezer.com/search/album?q=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit, 1), 30)}`;
  try {
    const data = await getJson<{
      data?: Array<{
        id?: number;
        title?: string;
        cover_xl?: string;
        cover_medium?: string;
        nb_tracks?: number;
        artist?: { name?: string };
      }>;
    }>(url);
    return (data.data ?? [])
      .filter((a) => Boolean(a.id && a.title))
      .map((a) => ({
        id: String(a.id),
        title: String(a.title ?? '').trim(),
        artist: a.artist?.name?.trim() || 'Unknown Artist',
        coverUrl: a.cover_xl ?? a.cover_medium,
        trackCount: Number(a.nb_tracks) || undefined,
        source: 'DEEZER' as const,
      }));
  } catch {
    return [];
  }
}

/** Fetch all tracks inside a discovered JioSaavn or Deezer album. */
export async function fetchAlbumTracks(
  albumId: string,
  source: 'JIOSAAVN' | 'DEEZER' | 'AUDIUS',
): Promise<{ albumTitle?: string; artist?: string; coverUrl?: string; tracks: DiscoverStreamTrack[] }> {
  if (source === 'AUDIUS') {
    const url = `https://api.audius.co/v1/playlists/${encodeURIComponent(albumId)}/tracks?app_name=KanzheRadio`;
    const data = await getJson<{
      data?: Array<{
        id?: string;
        title?: string;
        duration?: number;
        artwork?: { '480x480'?: string; '150x150'?: string };
        user?: { name?: string };
      }>;
    }>(url);
    const tracks: DiscoverStreamTrack[] = (data.data ?? [])
      .filter((t) => Boolean(t.id && t.title && (!t.duration || t.duration >= 45)))
      .map((t) => ({
        id: String(t.id),
        title: String(t.title ?? '').trim(),
        artist: t.user?.name?.trim() || 'Unknown Artist',
        streamUrl: `https://api.audius.co/v1/tracks/${encodeURIComponent(String(t.id))}/stream?app_name=KanzheRadio`,
        coverUrl: t.artwork?.['480x480'] ?? t.artwork?.['150x150'],
        duration: Math.max(0, Math.round(Number(t.duration) || 0)),
        bitrate: 320,
        source: 'audius',
      }));
    return {
      artist: tracks[0]?.artist,
      coverUrl: tracks[0]?.coverUrl,
      tracks,
    };
  }

  if (source === 'JIOSAAVN') {
    const url = `https://saavn.dev/api/albums?id=${encodeURIComponent(albumId)}`;
    const data = await getJson<{
      data?: {
        name?: string;
        image?: Array<{ url?: string; link?: string }>;
        artists?: { primary?: Array<{ name?: string }> };
        songs?: unknown[];
      };
    }>(url);
    const imgs = Array.isArray(data.data?.image) ? data.data.image : [];
    const coverUrl = imgs[imgs.length - 1]?.url ?? imgs[imgs.length - 1]?.link;
    const tracks = (data.data?.songs ?? [])
      .map(parseJioSaavnItem)
      .filter((t): t is ExternalStreamTrack => t !== null);
    return {
      albumTitle: data.data?.name,
      artist: data.data?.artists?.primary?.[0]?.name,
      coverUrl,
      tracks,
    };
  }

  const url = `https://api.deezer.com/album/${encodeURIComponent(albumId)}`;
  const data = await getJson<{
    title?: string;
    cover_xl?: string;
    cover_medium?: string;
    artist?: { name?: string };
    tracks?: { data?: Array<Record<string, unknown>> };
  }>(url);
  const albumTitle = data.title;
  const coverUrl = data.cover_xl ?? data.cover_medium;
  const tracks = (data.tracks?.data ?? [])
    .map((item) =>
      parseDeezerItem({
        ...item,
        album: { title: albumTitle, cover_xl: coverUrl, cover_medium: coverUrl },
      }),
    )
    .filter((t): t is ExternalStreamTrack => t !== null);
  return {
    albumTitle,
    artist: data.artist?.name,
    coverUrl,
    tracks,
  };
}

/**
 * Ordered, de-duplicated fallback candidates for one query. Only absolute http(s)
 * URLs survive: a scraper that returns a relative path or an empty string must
 * not stop the next source from being tried (it used to).
 */
export function pickStreamCandidates(...urls: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const url of urls) {
    if (typeof url !== 'string') continue;
    const trimmed = url.trim();
    if (!/^https?:\/\//i.test(trimmed)) continue;
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

/**
 * JioSaavn through saavn.dev, with a cooldown.
 *
 * The mirror answered `http=000` from some networks. Every resolve still waited
 * for that socket to fail, which is pure latency on a path the user is staring at
 * (measured: a cold resolve took ~37 s). One failure parks it for ten minutes, so
 * the chain goes straight to the source that works.
 */
/**
 * YouTube on a flagged network answers a search and then refuses the audio
 * ("confirm you're not a bot"). The search costs 15-20 s and its result is thrown
 * away, so once that has happened twice in a row the resolver stops asking for a
 * while and goes straight to the chain that actually serves. A success clears it.
 */
let ytDownUntil = 0;
let ytRefusals = 0;
const YT_COOLDOWN_MS = 15 * 60_000;

function _youTubeCoolingDown(): boolean {
  return Date.now() < ytDownUntil;
}

function _noteYouTubeRefusal(): void {
  ytRefusals += 1;
  if (ytRefusals >= 2) ytDownUntil = Date.now() + YT_COOLDOWN_MS;
}

function _noteYouTubeSuccess(): void {
  ytRefusals = 0;
  ytDownUntil = 0;
}

let saavnDownUntil = 0;

async function searchJioSaavnRaw(query: string): Promise<Awaited<ReturnType<typeof undiciFetch>> | null> {
  if (Date.now() < saavnDownUntil) return null;
  try {
    const res = await undiciFetch(
      `https://saavn.dev/api/search/songs?query=${encodeURIComponent(query)}&limit=1`,
      { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(6_000) },
    );
    if (res.status >= 500) saavnDownUntil = Date.now() + 10 * 60_000;
    return res;
  } catch {
    saavnDownUntil = Date.now() + 10 * 60_000;
    return null;
  }
}

export const ytQueueStats = { queued: 0, inflight: 0, maxQueue: 24, maxInflight: 6 };

export async function registerDiscoverRoutes(
  app: FastifyInstance,
  options?: { streamFetch?: (url: string, headers: Record<string, string>) => Promise<Response | null> },
) {
  app.get('/api/v1/discover/tracks', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { limit } = (req.query ?? {}) as { limit?: string };
    try {
      return { items: await fetchDeezerChart(Number(limit) || 30) };
    } catch (err) {
      // Public route: the upstream reason (proxy host, network detail) stays in the
  // server log; the client gets the stable message only.
  console.warn(`[discover] deezer chart failed: ${why(err)}`);
  return reply.code(502).send({ error: 'دریافت چارت Deezer نشد' });
    }
  });

  app.get('/api/v1/discover/podcasts', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { q, limit } = (req.query ?? {}) as { q?: string; limit?: string };
    if (!q?.trim()) return reply.code(400).send({ error: 'پارامتر q لازم است' });
    try {
      return { items: await searchItunesPodcasts(q.trim(), Number(limit) || 20) };
    } catch (err) {
      console.warn(`[discover] itunes podcast search failed: ${why(err)}`);
  return reply.code(502).send({ error: 'جستوجوی iTunes نشد' });
    }
  });

  /** Search external providers (JioSaavn / Deezer) for keyless streams and discovery. */
  app.get('/api/v1/discover/search', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { q, source, limit } = (req.query ?? {}) as { q?: string; source?: string; limit?: string };
    if (!q?.trim()) return reply.code(400).send({ error: 'پارامتر q لازم است' });
    const count = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const term = q.trim();
    const src = typeof source === 'string' ? source.trim().toLowerCase() : '';

    try {
      if (src === 'jiosaavn') {
        return { items: await searchJioSaavn(term, count) };
      }
      if (src === 'deezer') {
        return { items: await searchDeezer(term, count) };
      }
      if (src === 'youtube' || src === 'youtube_music') {
        const ytResult = await withYtSlot(req.ip, () => searchYtdlp(`${term} audio`, count), { waitMs: 0 });
        if (ytResult === 'rate-limited') {
          return reply.code(429).send({ error: 'درخواست‌های یوتیوب بیش از حد مجاز است.' });
        }
        const yt = ytResult;
        return {
          items: yt.map((e) => ({
            id: `yt-${e.id}`,
            title: e.title ?? term,
            artist: e.artist ?? 'YouTube Music',
            streamUrl: '',
            resolveUrl: e.url,
            coverUrl: e.coverUrl,
            duration: e.duration ?? 0,
            source: 'YOUTUBE',
          })),
        };
      }
      if (src === 'spotify') {
        const sp = parseSpotifyUrl(term)
          ? await fetchSpotifyEntity(term)
          : await searchDiscographyMetadata(term, count);
        return {
          items: sp.tracks.map((t) => ({
            id: `sp-${t.id}`,
            title: t.title,
            artist: t.artist,
            album: t.album,
            genre: t.genre,
            streamUrl: '',
            coverUrl: t.coverUrl,
            duration: t.duration,
            source: 'SPOTIFY',
          })),
        };
      }

      // Default: parallel search across full-length providers (Audius + JioSaavn)
      const [audiusRes, saavnRes] = await Promise.allSettled([
        searchAudius(term, count),
        searchJioSaavn(term, count),
      ]);
      const audiusItems = audiusRes.status === 'fulfilled' ? audiusRes.value : [];
      const saavnItems = saavnRes.status === 'fulfilled' ? saavnRes.value : [];

      return { items: [...audiusItems, ...saavnItems] };
    } catch (err) {
      console.warn(`[discover] external search failed: ${why(err)}`);
  return reply.code(502).send({ error: 'جستجوی خارجی ناموفق بود' });
    }
  });

  /** One-click external stream ingestion into the catalog (probe-gated). */
  app.post('/api/v1/discover/import', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    if (!(await requirePermission(req, 'sources', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }

    const body = req.body as {
      id?: string;
      title?: string;
      artist?: string;
      album?: string;
      streamUrl?: string;
      coverUrl?: string;
      duration?: number;
      source?: string;
      bitrate?: number;
    } | null;

    if (!body || typeof body !== 'object') return reply.code(400).send({ error: 'بدنه درخواست نامعتبر است' });

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const artist = typeof body.artist === 'string' ? body.artist.trim() : '';
    const streamUrl = typeof body.streamUrl === 'string' ? body.streamUrl.trim() : '';

    if (!title || !artist || !streamUrl || !/^https?:\/\//i.test(streamUrl)) {
      return reply.code(400).send({ error: 'title, artist و streamUrl معتبر (http/https) الزامی هستند' });
    }
    const declaredDuration = Number(body.duration) || undefined;
    const requestedSource = typeof body.source === 'string' ? body.source.trim().toUpperCase() : 'JIOSAAVN';
    // Deezer and Apple only publish a 30-second clip. Refusing the import made
    // their whole catalogue a dead end; storing the clip would put a demo in the
    // archive. So keep their metadata and resolve the audio ourselves — the
    // resolver returns the full track.
    const previewOnly = PREVIEW_ONLY_SOURCES.has(requestedSource) || isPreviewDemoUrl(streamUrl, declaredDuration);
    let finalStreamUrl = streamUrl;
    if (previewOnly) {
      finalStreamUrl = resolverStreamUrl(artist, title);
    }

    const a = await resolveOrCreateArtist(artist);
    if (!a) return reply.code(500).send({ error: 'خطا در ثبت آرتیست' });

    const existing = await prisma.track.findFirst({
      where: {
        title: { equals: title, mode: 'insensitive' },
        OR: [{ artistName: { equals: artist, mode: 'insensitive' } }, { artistName: { equals: a.name, mode: 'insensitive' } }],
      },
    });
    if (existing) {
      return { ok: true, existing: true, track: publicTrack(existing) };
    }

    // Archive-first invariant: a direct URL is probed before it is stored. A
    // resolver URL cannot be probed here (it resolves at play time), so those
    // rows are stored unmeasured and the stream-health patrol verifies them.
    // A direct URL that refuses us is still a track we know about: store it with
    // our resolver as the stream instead of refusing the whole import. The health
    // patrol re-probes measured rows, so nothing silently claims to be verified.
    let storeStreamUrl = finalStreamUrl;
    let measured = !previewOnly;
    if (!previewOnly) {
      const isLive = await probeStreamWithin(streamUrl, 10000);
      if (!isLive) {
        // Audius is Cloudflare-blocked from Iran, so this probe lies for it:
        // the stream route reaches it through the EU relay. Downgrading it to
        // a YouTube search is what left 2,732 Audius rows resolving to a
        // random YouTube match instead of the track.
        if (requestedSource === 'AUDIUS') {
          measured = false;
        } else {
          storeStreamUrl = resolverStreamUrl(artist, title);
          measured = false;
        }
      }
    }

    const isDeezer = requestedSource === 'DEEZER';
    const prefix = sourceIdPrefix(requestedSource);
    const baseSlug = slugify(`${artist}-${title}`, prefix);
    const rawCoverUrl = typeof body.coverUrl === 'string' && body.coverUrl.startsWith('http') ? body.coverUrl : '/icon.svg';
    const mirroredCover = rawCoverUrl.startsWith('http') ? await mirrorCover(rawCoverUrl, 6000).catch(() => null) : null;
    const coverUrl = mirroredCover?.url ?? rawCoverUrl;
    const duration = Math.max(0, Math.round(Number(body.duration) || 0));
    const qualityBitrate = Number(body.bitrate) || (isDeezer ? 128 : 320);
    const searchText = buildTrackSearchText(title, artist);
    // A discovery hit already carries its prefixed id (`saavn-123`), so strip it
    // before re-prefixing: importing a search result used to store
    // `saavn-saavn-123`, and every re-import added another duplicate row.
    const candidateSourceId = sourceIdForItem(requestedSource, typeof body.id === 'string' ? body.id : undefined);

    const bySourceId = await prisma.track.findUnique({ where: { sourceId: candidateSourceId } });
    if (bySourceId) {
      return { ok: true, existing: true, track: publicTrack(bySourceId) };
    }

    const lrc = await fetchSyncedLyricsFromLrclib(a.name, title).catch(() => null);
    const track = await prisma.track.create({
      data: {
        slug: `${baseSlug}-${Date.now().toString(36)}`,
        title,
        artistName: a.name,
        artistId: a.id,
        albumTitle: typeof body.album === 'string' && body.album.trim() ? body.album.trim() : null,
        coverUrl,
        streamUrl: storeStreamUrl,
        duration,
        qualityBitrate,
        source: ['DEEZER', 'AUDIUS', 'JIOSAAVN', 'YOUTUBE', 'SPOTIFY', 'SOUNDCLOUD', 'ITUNES'].includes(requestedSource) ? requestedSource : 'JIOSAAVN',
        sourceId: candidateSourceId,
        hasMeasuredStream: measured,
        syncedLyrics: lrc?.syncedLyrics ?? null,
        searchText,
        searchFold: foldConsonants(`${title} ${artist}`),
      },
    });

    return { ok: true, track: publicTrack(track) };
  });

  /** Search external providers for full albums. */
  app.get('/api/v1/discover/albums', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { q, source, limit } = (req.query ?? {}) as { q?: string; source?: string; limit?: string };
    if (!q?.trim()) return reply.code(400).send({ error: 'پارامتر q لازم است' });
    const count = Math.min(Math.max(Number(limit) || 15, 1), 30);
    const term = q.trim();
    const src = typeof source === 'string' ? source.trim().toLowerCase() : '';

    if (src === 'jiosaavn') return { albums: await searchJioSaavnAlbums(term, count) };
    if (src === 'audius') return { albums: await searchAudiusAlbums(term, count) };
    if (src === 'deezer') return { albums: await searchDeezerAlbums(term, count) };

    const [audiusRes, saavnRes] = await Promise.allSettled([
      searchAudiusAlbums(term, count),
      searchJioSaavnAlbums(term, count),
    ]);
    return {
      albums: [
        ...(audiusRes.status === 'fulfilled' ? audiusRes.value : []),
        ...(saavnRes.status === 'fulfilled' ? saavnRes.value : []),
      ],
    };
  });

  /** Fetch tracks inside a discovered album. */
  app.get('/api/v1/discover/albums/:source/:id', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { source, id } = req.params as { source: string; id: string };
    const norm = source.trim().toUpperCase();
    if (norm !== 'JIOSAAVN' && norm !== 'DEEZER' && norm !== 'AUDIUS') {
      return reply.code(400).send({ error: 'منبع آلبوم باید audius، jiosaavn یا deezer باشد' });
    }
    try {
      return await fetchAlbumTracks(id, norm);
    } catch (err) {
      console.warn(`[discover] album tracks fetch failed (${norm}:${id}): ${why(err)}`);
      return reply.code(502).send({ error: 'دریافت ترک‌های آلبوم ناموفق بود' });
    }
  });

  /** Crawl and ingest all live tracks of an external album into the archive. */
  app.post('/api/v1/discover/import-album', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    if (!(await requirePermission(req, 'sources', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }

    const body = req.body as { id?: string; source?: string } | null;
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    const norm = typeof body?.source === 'string' ? body.source.trim().toUpperCase() : '';
    if (!id || (norm !== 'JIOSAAVN' && norm !== 'DEEZER' && norm !== 'AUDIUS' && norm !== 'SPOTIFY' && norm !== 'ITUNES')) {
      return reply.code(400).send({ error: 'id و source معتبر لازم است' });
    }

    let fetched: {
      albumTitle?: string;
      coverUrl?: string;
      tracks: Array<{ id: string; title: string; artist: string; album?: string; genre?: string; streamUrl: string; coverUrl?: string; duration: number; bitrate?: number; resolvedStream?: boolean }>;
    };
    try {
      if (norm === 'SPOTIFY' || norm === 'ITUNES') {
        const meta = id.startsWith('itunes-alb-')
          ? await fetchItunesAlbumTracks(id)
          : await fetchSpotifyEntity(`https://open.spotify.com/album/${id}`);
        const resolvedAlbumTitle = 'albumTitle' in meta ? meta.albumTitle : meta.title;
        const resolvedTracks: typeof fetched.tracks = meta.tracks.slice(0, 60).map((t) => ({
          id: t.id,
          title: t.title,
          artist: t.artist,
          album: resolvedAlbumTitle,
          genre: t.genre,
          streamUrl: `/api/v1/discover/yt-search/${encodeURIComponent(`${t.artist} - ${t.title}`)}`,
          coverUrl: t.coverUrl ?? meta.coverUrl,
          duration: t.duration || 0,
          bitrate: 192,
        }));
        fetched = {
          albumTitle: resolvedAlbumTitle ?? 'Album',
          coverUrl: meta.coverUrl,
          tracks: resolvedTracks,
        };
      } else {
        fetched = await fetchAlbumTracks(id, norm);
      }
    } catch (err) {
      console.warn(`[discover] album fetch failed (${norm}:${id}): ${why(err)}`);
      return reply.code(502).send({ error: 'دریافت آلبوم ناموفق بود' });
    }

    let imported = 0;
    let skipped = 0;
    let failed = 0;
    const savedTracks: Array<ReturnType<typeof publicTrack>> = [];

    async function processAlbumItem(item: (typeof fetched.tracks)[number]) {
    const title = item.title.trim();
    const artist = item.artist.trim();
    if (!title || !artist || !item.streamUrl) {
      failed += 1;
      return;
    }
    // Same rule as /discover/import: a provider that only ships clips still
    // contributes its metadata, and we resolve full audio ourselves. Skipping
    // these made every Deezer/Apple album import as "0 saved".
    const previewOnly = PREVIEW_ONLY_SOURCES.has(norm) || isPreviewDemoUrl(item.streamUrl, item.duration);
    const albumStreamUrl = previewOnly ? resolverStreamUrl(artist, title) : item.streamUrl;

    const artistRow = await resolveOrCreateArtist(artist);
    if (!artistRow) { failed += 1; return; }

    const existing = await prisma.track.findUnique({
      where: { title_artistName: { title, artistName: artistRow.name } },
    });
    if (existing) { skipped += 1; savedTracks.push(publicTrack(existing)); return; }

    // Only a URL pointing at somebody else's server can be measured here. Our
    // own resolver URL (/api/v1/discover/…) says nothing about the audio, and a
    // provider's flag is a claim, not a measurement: importing a Spotify album
    // used to store `hasMeasuredStream: true` for a stream never probed.
    const externalStream = /^https?:\/\//i.test(item.streamUrl);
    let albumStream = albumStreamUrl;
    // A row that fell back to our resolver has not been measured, whatever the
    // provider claimed; the health patrol is what turns that into a real answer.
    let albumMeasured = !previewOnly && externalStream;
    if (!previewOnly && externalStream) {
      const isLive = await probeStreamWithin(item.streamUrl, 8000);
      if (!isLive) {
        // Audius / JioSaavn audio is unreachable from this host (their CDNs answer
        // 403/503 here). Discarding the row threw away metadata we already had and
        // made every such album import as "0 saved"; resolve the audio ourselves
        // instead, exactly as a Deezer preview row does.
        albumStream = resolverStreamUrl(artistRow.name, title);
        albumMeasured = false;
      }
    }

    const prefix = sourceIdPrefix(norm);
    const candidateSourceId = sourceIdForItem(norm, item.id);
    const bySourceId = await prisma.track.findUnique({ where: { sourceId: candidateSourceId } });
    if (bySourceId) { skipped += 1; savedTracks.push(publicTrack(bySourceId)); return; }

    const mirroredAlbCover = await resolveAndMirrorCover(item.coverUrl || fetched.coverUrl, artistRow.name, title, 5000).catch(() => null);
    const created = await prisma.track.create({
      data: {
        slug: `${slugify(`${artistRow.name}-${title}`, prefix)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        title,
        artistName: artistRow.name,
        artistId: artistRow.id,
        albumTitle: fetched.albumTitle ?? item.album ?? null,
        genre: ('genre' in item ? item.genre : undefined) ?? null,
        coverUrl: mirroredAlbCover ?? item.coverUrl ?? fetched.coverUrl ?? '/icon.svg',
        streamUrl: albumStream,
        duration: Math.max(0, Math.round(Number(item.duration) || 0)),
        qualityBitrate: Number(item.bitrate) || (norm === 'DEEZER' ? 128 : 320),
        source: norm,
        sourceId: candidateSourceId,
        hasMeasuredStream: albumMeasured,
        searchText: buildTrackSearchText(title, artistRow.name),
        searchFold: foldConsonants(`${title} ${artistRow.name}`),
      },
    }).catch((err: { code?: string }) => {
      // Two workers (or two concurrent imports) can pass the find-then-create
      // check together; P2002 means the row already exists, not a failed import.
      if (err?.code === 'P2002') { skipped += 1; return null; }
      failed += 1;
      console.warn(`[discover] album item failed for "${title}": ${why(err)}`);
      return null;
    });
    if (!created) return;
    imported += 1;
    savedTracks.push(publicTrack(created));
    void fetchSyncedLyricsFromLrclib(artistRow.name, title)
      .then((lrc) => {
        const text = lrc?.syncedLyrics ?? null;
        if (text) return prisma.track.update({ where: { id: created.id }, data: { syncedLyrics: text } });
        return null;
      })
      .catch(() => null);
      }

    // A 30-track album used to take minutes: every row probed its stream and
    // mirrored its cover one after another. Five in flight keeps the same order
    // of magnitude per row as a single import, at a fifth of the wall clock.
    const ALBUM_CONCURRENCY = 5;
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(ALBUM_CONCURRENCY, fetched.tracks.length) }, async () => {
        while (cursor < fetched.tracks.length) {
          const item = fetched.tracks[cursor++];
          if (!item) continue;
          try {
            await processAlbumItem(item);
          } catch (err) {
            failed += 1;
            console.warn(`[discover] album item crashed for "${item.title}": ${why(err)}`);
          }
        }
      }),
    );

    scheduleSmartPlaylists();
    return { ok: true, albumTitle: fetched.albumTitle, imported, skipped, failed, tracks: savedTracks };
  });

  /** Crawl an artist's albums AND singles, unifying Persian/Finglish artist identity. */
  app.post('/api/v1/discover/import-artist', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    if (!(await requirePermission(req, 'sources', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const body = req.body as { artist?: string; albumLimit?: number; songLimit?: number } | null;
    const query = typeof body?.artist === 'string' ? body.artist.trim() : '';
    if (!query) return reply.code(400).send({ error: 'نام هنرمند لازم است' });

    const canonicalArtist = await resolveOrCreateArtist(query);
    if (!canonicalArtist) return reply.code(500).send({ error: 'خطا در ثبت آرتیست' });

    const albumLimit = Math.min(Math.max(Number(body?.albumLimit) || 3, 1), 6);
    const songLimit = Math.min(Math.max(Number(body?.songLimit) || 8, 1), 20);
    // Bound the work one request can create: fetchAlbumTracks returns whole
    // tracklists, and probing every candidate serially could hold the request for
    // minutes. Cap the candidate list and stop starting new work past the budget.
    const ARTIST_IMPORT_MAX_CANDIDATES = 80;
    const ARTIST_IMPORT_BUDGET_MS = 45_000;
    const startedAt = Date.now();

    const [audiusAlbums, saavnAlbums, audiusSongs, saavnSongs] = await Promise.all([
      searchAudiusAlbums(query, albumLimit),
      searchJioSaavnAlbums(query, albumLimit),
      searchAudius(query, songLimit),
      searchJioSaavn(query, songLimit),
    ]);

    const albumTracks: DiscoverStreamTrack[] = [];
    for (const alb of [...audiusAlbums, ...saavnAlbums].slice(0, albumLimit)) {
      if (Date.now() - startedAt > ARTIST_IMPORT_BUDGET_MS) break;
      try {
        const fetched = await fetchAlbumTracks(alb.id, alb.source);
        for (const t of fetched.tracks.slice(0, 25)) {
          albumTracks.push({ ...t, album: fetched.albumTitle ?? alb.title });
        }
      } catch (err) {
        console.warn(`[discover] artist album fetch failed (${alb.source}:${alb.id}): ${why(err)}`);
      }
    }

    const candidates = [...albumTracks, ...audiusSongs, ...saavnSongs].slice(0, ARTIST_IMPORT_MAX_CANDIDATES);
    let imported = 0;
    let skipped = 0;
    const seenTitles = new Set<string>();
    for (const item of candidates) {
      if (Date.now() - startedAt > ARTIST_IMPORT_BUDGET_MS) break;
      const title = item.title.trim();
      if (!title || !item.streamUrl || isPreviewDemoUrl(item.streamUrl, item.duration)) continue;
      const titleKey = title.toLowerCase();
      if (seenTitles.has(titleKey)) { skipped += 1; continue; }
      seenTitles.add(titleKey);

      try {
        const existing = await prisma.track.findUnique({
          where: { title_artistName: { title, artistName: canonicalArtist.name } },
        });
        if (existing) { skipped += 1; continue; }

        const srcUpper = String(item.source ?? '').toUpperCase();
        const prefix = sourceIdPrefix(srcUpper);
        const candidateSourceId = sourceIdForItem(srcUpper, item.id);
        const bySourceId = await prisma.track.findUnique({ where: { sourceId: candidateSourceId } });
        if (bySourceId) { skipped += 1; continue; }

        const isLive = await probeStreamWithin(item.streamUrl, 8000);
        if (!isLive) continue;

        const mirroredAutoCover = await resolveAndMirrorCover(item.coverUrl, canonicalArtist.name, title, 5000).catch(() => null);
        const sourceLabel = ['DEEZER', 'AUDIUS', 'JIOSAAVN', 'YOUTUBE', 'SPOTIFY', 'SOUNDCLOUD', 'ITUNES'].includes(srcUpper)
          ? srcUpper
          : 'JIOSAAVN';
        await prisma.track.create({
          data: {
            slug: `${slugify(`${canonicalArtist.name}-${title}`, prefix)}-${Date.now().toString(36)}`,
            title,
            artistName: canonicalArtist.name,
            artistId: canonicalArtist.id,
            albumTitle: item.album ?? null,
            coverUrl: mirroredAutoCover ?? item.coverUrl ?? '/icon.svg',
            streamUrl: item.streamUrl,
            duration: Math.max(0, Math.round(Number(item.duration) || 0)),
            qualityBitrate: Number(item.bitrate) || (srcUpper === 'DEEZER' ? 128 : 320),
            source: sourceLabel,
            sourceId: candidateSourceId,
            hasMeasuredStream: true,
            searchText: buildTrackSearchText(title, canonicalArtist.name),
            searchFold: foldConsonants(`${title} ${canonicalArtist.name}`),
          },
        });
        imported += 1;
      } catch (err) {
        if ((err as { code?: string })?.code === 'P2002') {
          skipped += 1;
        } else {
          console.warn(`[discover] artist import item failed for "${title}": ${why(err)}`);
        }
      }
    }

    scheduleSmartPlaylists();
    return { ok: true, artist: canonicalArtist, imported, skipped, smartPlaylists: 0 };
  });

  /** Crawl a YouTube / YouTube Music channel or playlist URL via yt-dlp. */
  app.post('/api/v1/discover/import-channel', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    if (!(await requirePermission(req, 'sources', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const body = req.body as { url?: string; limit?: number } | null;
    const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
    if (!rawUrl) return reply.code(400).send({ error: 'لینک کانال یا پلی‌لیست لازم است' });

    let listed;
    try {
      const listResult = await withYtSlot(
        req.ip,
        () => listChannelOrPlaylistWithYtdlp(rawUrl, Math.min(Math.max(Number(body?.limit) || 50, 1), 150)),
        { waitMs: 15_000 },
      );
      if (listResult === 'rate-limited') {
        return reply.code(429).send({ error: 'درخواست‌های یوتیوب بیش از حد مجاز است.' });
      }
      listed = listResult;
    } catch (err) {
      if (err instanceof InvalidMediaUrlError) return reply.code(400).send({ error: err.message });
      if (err instanceof YtdlpUnavailableError) return reply.code(503).send({ error: 'yt-dlp روی سرور نصب نیست' });
      console.warn(`[discover] import-channel failed: ${why(err)}`);
      return reply.code(502).send({ error: 'خطا در خواندن کانال' });
    }

    let imported = 0;
    let skipped = 0;
    let failed = 0;
    for (const entry of listed.entries) {
      try {
        const title = (entry.title ?? 'Untitled').trim();
        const artistNameRaw = (entry.artist ?? listed.channelTitle ?? 'YouTube').trim();
        const artistRow = await resolveOrCreateArtist(artistNameRaw);
        if (!artistRow) { failed += 1; continue; }

        const existing = await prisma.track.findUnique({
          where: { title_artistName: { title, artistName: artistRow.name } },
        });
        if (existing) { skipped += 1; continue; }

        const candidateSourceId = sourceIdForItem('YOUTUBE', entry.id);
        const bySourceId = await prisma.track.findUnique({ where: { sourceId: candidateSourceId } });
        if (bySourceId) { skipped += 1; continue; }

        const mirroredYtCover = await resolveAndMirrorCover(entry.coverUrl, artistRow.name, title, 5000).catch(() => null);
        await prisma.track.create({
          data: {
            slug: `${slugify(`${artistRow.name}-${title}`, 'yt')}-${Date.now().toString(36)}`,
            title,
            artistName: artistRow.name,
            artistId: artistRow.id,
            albumTitle: listed.channelTitle ?? null,
            coverUrl: mirroredYtCover ?? entry.coverUrl ?? '/icon.svg',
            streamUrl: `/api/v1/discover/yt-stream/${encodeURIComponent(entry.id)}`,
            duration: entry.duration ?? 0,
            qualityBitrate: 192,
            source: 'YOUTUBE',
            sourceId: candidateSourceId,
            hasMeasuredStream: false,
            searchText: buildTrackSearchText(title, artistRow.name),
            searchFold: foldConsonants(`${title} ${artistRow.name}`),
          },
        });
        imported += 1;
      } catch (err) {
        if ((err as { code?: string })?.code === 'P2002') skipped += 1;
        else failed += 1;
      }
    }

    scheduleSmartPlaylists();
    return {
      ok: true,
      channel: listed.channelTitle,
      found: listed.entries.length,
      imported,
      skipped,
      failed,
      smartPlaylists: 0,
    };
  });

  /** Backfill missing synced/plain lyrics via LRCLIB for existing archive tracks. */
  app.post('/api/v1/admin/lyrics/backfill', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const body = (req.body ?? {}) as { limit?: number } | null;
    const take = Math.min(Math.max(Number(body?.limit) || 20, 1), 50);
    // Delegate to the shared job: it skips quarantined rows, rotates by
    // lyricsCheckedAt (so unfillable rows do not block the queue) and remembers
    // recent misses. The response keeps `scanned`/`updated` for the admin UI.
    const r = await backfillLyrics({ limit: take });
    return { ok: true, scanned: r.scanned, updated: r.filled, missed: r.missed, finished: r.finished };
  });

  /**
   * Preset Telegram channels & groups supported by the crawler.
   */
  app.get('/api/v1/discover/telegram-sources', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    if (!(await requirePermission(req, 'sources', 'read'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    return { sources: TELEGRAM_CRAWL_SOURCES };
  });

  /** The genre taxonomy the crawler understands, with live catalogue counts. */
  app.get('/api/v1/discover/genres', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const grouped = await prisma.track.groupBy({
      by: ['genre'],
      _count: { _all: true },
      where: { genre: { not: null } },
    }).catch(() => [] as Array<{ genre: string | null; _count: { _all: number } }>);
    const byGenre = new Map<string, number>();
    for (const row of grouped) {
      const key = (row.genre ?? '').trim().toLowerCase();
      if (!key) continue;
      byGenre.set(key, (byGenre.get(key) ?? 0) + row._count._all);
    }
    const items = GENRES.map((g) => ({
      id: g.id,
      fa: g.fa,
      en: g.en,
      pages: genrePages(g.fa, 'fa'),
      pagesByLang: { fa: genrePages(g.fa, 'fa'), en: genrePages(g.fa, 'en'), finglish: genrePages(g.fa, 'finglish') },
      queries: g.queries,
      // Chip text per tab: fa / en / finglish, so the three tabs read as three
      // different languages instead of the same Persian list three times.
      labels: { fa: genreLabel(g, 'fa'), en: genreLabel(g, 'en'), finglish: FINGLISH_LABELS[g.id] ?? g.en },
      catalogCount: byGenre.get(g.fa.toLowerCase()) ?? 0,
    }));
    return { ok: true, languages: GENRE_LANGS, genres: items };
  });

  /** Playlist discovery for a genre: what lists exist for this scene right now. */
  app.get('/api/v1/discover/genre-playlists', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const { genre, page: pageRaw, limit: limitRaw, lang: langRaw } = (req.query ?? {}) as { genre?: string; page?: string; limit?: string; lang?: string };
    const input = (genre ?? '').trim();
    if (!input) return reply.code(400).send({ error: 'ژانر الزامی است' });
    const page = Math.min(Math.max(Math.floor(Number(pageRaw) || 1), 1), 40);
    const limit = Math.min(Math.max(Number(limitRaw) || 12, 1), 30);
    const lang = langRaw === 'en' || langRaw === 'finglish' ? langRaw : 'fa';
    const queries = genreQueries(input, page, lang, 2);
    const results = await Promise.all(
      queries.flatMap((q) => [
        searchAudiusAlbums(q, limit).then((rows) => rows.map((r) => ({ ...r, source: 'AUDIUS' as string, importQuery: r.title, deepLink: undefined as string | undefined, owner: r.artist }))),
        searchJioSaavnPlaylists(q, limit),
        searchDeezerPlaylists(q, limit),
      ]),
    );
    const seen = new Set<string>();
    const playlists: DiscoveredPlaylist[] = [];
    for (const row of results.flat()) {
      const key = `${row.source}:${row.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      playlists.push({
        id: row.id,
        title: row.title,
        owner: 'owner' in row && row.owner ? String(row.owner) : 'Playlist',
        coverUrl: row.coverUrl,
        trackCount: row.trackCount,
        source: row.source,
        importQuery: 'importQuery' in row && row.importQuery ? String(row.importQuery) : row.title,
        deepLink: row.deepLink,
      });
    }
    // Richest lists first: a 40-track playlist is more useful than a 3-track one.
    playlists.sort((a, b) => (b.trackCount ?? 0) - (a.trackCount ?? 0));
    return {
      ok: true,
      genre: input,
      page,
      totalPages: genrePages(input, lang),
      queries,
      playlists,
    };
  });

  /**
   * Preview-First Multi-Source Crawler (`artist`, `genre`, `channel`, `spotify`, `telegram`, `search`).
   * Scans sources in parallel and checks existing DB duplicates WITHOUT importing anything.
   */
  app.post('/api/v1/discover/preview', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    if (!(await requirePermission(req, 'sources', 'read'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }

    const body = (req.body ?? {}) as {
      mode?: 'artist' | 'genre' | 'channel' | 'spotify' | 'telegram' | 'search';
      query?: string;
      sources?: string[];
      limit?: number;
      /** 1-based crawl page: each page searches the next phrase of the genre. */
      page?: number;
      /** Drop rows the catalogue already holds (default: on for genre crawls). */
      onlyNew?: boolean;
      /** Search language for genre phrases: fa | en | finglish. */
      lang?: 'fa' | 'en' | 'finglish';
    };
    const mode = body.mode ?? 'artist';
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query) return reply.code(400).send({ error: 'عبارت جستجو یا لینک الزامی است' });
    const page = Math.min(Math.max(Math.floor(Number(body.page) || 1), 1), 40);
    const onlyNew = typeof body.onlyNew === 'boolean' ? body.onlyNew : mode === 'genre';
    // A genre crawl rotates through the taxonomy's phrases, so a second scan of
    // «پاپ فارسی» searches «Iranian pop music» instead of repeating the first
    // query and reporting nothing but duplicates.
    const lang = body.lang === 'en' || body.lang === 'finglish' ? body.lang : 'fa';
    const searchQueries = mode === 'genre' ? genreQueries(query, page, lang) : [query];

    const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 150);
    const activeSources = new Set(
      Array.isArray(body.sources) && body.sources.length > 0
        ? body.sources.map((s) => s.toLowerCase())
        : ['audius', 'jiosaavn', 'youtube_music', 'spotify', 'persian'],
    );

    interface PreviewAlbum {
      id: string;
      title: string;
      artist: string;
      trackCount?: number;
      year?: string;
      genre?: string;
      coverUrl?: string;
      source: string;
      canImportDirect: boolean;
    }

    interface PreviewTrack {
      id: string;
      title: string;
      artist: string;
      album?: string;
      genre?: string;
      duration: number;
      coverUrl?: string;
      streamUrl: string;
      resolveUrl?: string;
      source: string;
      bitrate?: number;
      alreadyExists: boolean;
    }

    const albums: PreviewAlbum[] = [];
    const tracks: PreviewTrack[] = [];
    const sourcesChecked: string[] = [];
    /**
     * Why a source found nothing, per source.
     *
     * From this box JioSaavn's API does not answer at all and Audius answers 403
     * unless the EU relay is up. Swallowing that into an empty list is what made
     * the crawler look broken ("it finds nothing"); the panel needs to say which
     * provider is down rather than imply the catalogue has no such music.
     */
    const sourceErrors: Record<string, string> = {};
    const noteSourceError = (name: string, err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      console.warn(`[discover] preview source ${name} failed: ${msg.slice(0, 300) || 'unknown error'}`);
      sourceErrors[name] = 'منبع پاسخ نداد — جزئیات در لاگ سرور';
    };
    let notice: string | undefined;

    try {
      if (mode === 'telegram' || /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\//i.test(query)) {
        sourcesChecked.push('TELEGRAM');
        const tgUser = parseTelegramUsername(query);
        if (tgUser) {
          const tg = await crawlTelegramSource(tgUser, limit);
          if (tg.notice) notice = tg.notice;
          for (const t of tg.tracks) {
            tracks.push({
              ...t,
              duration: 0,
              alreadyExists: false,
            });
          }
        } else {
          const tgHits = await providerTimeout(searchTelegramPresets(query, Math.min(limit, 20)).catch(() => []), 6000, []);
          for (const t of tgHits) {
            tracks.push({
              ...t,
              duration: 0,
              alreadyExists: false,
            });
          }
        }
      } else if (/^https?:\/\/(?:www\.|m\.)?soundcloud\.com\//i.test(query)) {
        sourcesChecked.push('SOUNDCLOUD');
        const listResult = await withYtSlot(req.ip, () => listChannelOrPlaylistWithYtdlp(query, limit), { waitMs: 0 });
        if (listResult === 'rate-limited') {
          return reply.code(429).send({ error: 'درخواست‌های یوتیوب بیش از حد مجاز است.' });
        }
        const listed = listResult;
        for (const e of listed.entries) {
          tracks.push({
            id: `sc-${e.id}`,
            title: e.title ?? 'SoundCloud Track',
            artist: e.artist ?? 'SoundCloud',
            duration: e.duration ?? 0,
            coverUrl: e.coverUrl,
            streamUrl: '',
            resolveUrl: e.url,
            source: 'SOUNDCLOUD',
            bitrate: 192,
            alreadyExists: false,
          });
        }
      } else if (isPersianSiteUrl(query)) {
        sourcesChecked.push('PERSIAN_URL');
        const res = await safeFetch(query, {
          headers: { 'user-agent': USER_AGENT },
          signal: AbortSignal.timeout(12_000),
        });
        if (res.ok) {
          const html = await res.text();
          const mp3s = extractMp3s(html);
          const uniqueUrls = [...new Set(mp3s)].slice(0, limit);
          for (const mp3 of uniqueUrls) {
            const filename = decodeURIComponent(mp3.split('/').pop()?.split('?')[0] ?? 'Track').replace(/\.mp3$/i, '').replace(/[_-]+/g, ' ').trim();
            const parts = filename.split(/\s+[-–]\s+/);
            const artist = parts.length > 1 ? parts[0]!.trim() : 'Persian Artist';
            const title = parts.length > 1 ? parts.slice(1).join(' - ').trim() : filename;
            tracks.push({
              id: `pweb-${Buffer.from(mp3).toString('base64url').slice(0, 12)}`,
              title: title || 'Unknown Track',
              artist,
              duration: 0,
              streamUrl: mp3,
              source: 'PERSIAN_SITE',
              bitrate: /320/i.test(mp3) ? 320 : 128,
              alreadyExists: false,
            });
          }
        }
      } else if (mode === 'channel') {
        sourcesChecked.push('YOUTUBE');
        const listResult = await withYtSlot(req.ip, () => listChannelOrPlaylistWithYtdlp(query, limit), { waitMs: 0 });
        if (listResult === 'rate-limited') {
          return reply.code(429).send({ error: 'درخواست‌های یوتیوب بیش از حد مجاز است.' });
        }
        const listed = listResult;
        for (const e of listed.entries) {
          tracks.push({
            id: `yt-${e.id}`,
            title: e.title ?? e.id,
            artist: e.artist ?? listed.channelTitle ?? 'YouTube',
            duration: e.duration ?? 0,
            coverUrl: e.coverUrl,
            streamUrl: '',
            resolveUrl: e.url,
            source: 'YOUTUBE',
            bitrate: 192,
            alreadyExists: false,
          });
        }
      } else if (parseSpotifyUrl(query)) {
        sourcesChecked.push('SPOTIFY');
        const entity = await fetchSpotifyEntity(query);
        for (const alb of entity.albums) {
          albums.push({
            id: alb.id,
            title: alb.title,
            artist: alb.artist,
            trackCount: alb.trackCount,
            year: alb.year,
            genre: alb.genre,
            coverUrl: alb.coverUrl,
            source: 'SPOTIFY',
            canImportDirect: alb.id.startsWith('itunes-alb-'),
          });
        }
        for (const t of entity.tracks) {
          tracks.push({
            id: `sp-${t.id}`,
            title: t.title,
            artist: t.artist,
            album: t.album,
            genre: t.genre,
            duration: t.duration,
            coverUrl: t.coverUrl,
            streamUrl: '',
            source: 'SPOTIFY',
            bitrate: 192,
            alreadyExists: false,
          });
        }
      } else {
        const tasks: Array<Promise<void>> = [];
        // One fan-out per phrase this page selected: a genre crawl must not ask
        // every source the exact same question it asked last time.
        const perLimit = Math.max(8, Math.floor(limit / searchQueries.length));
        for (const term of searchQueries) {

        if (activeSources.has('audius')) {
          sourcesChecked.push('AUDIUS');
          tasks.push((async () => {
            const [albs, trks] = await Promise.all([
              providerTimeout(searchAudiusAlbums(term, Math.min(perLimit, 12)).catch((e) => { noteSourceError('AUDIUS', e); return []; }), 7000, []),
              providerTimeout(searchAudius(term, perLimit).catch((e) => { noteSourceError('AUDIUS', e); return []; }), 7000, []),
            ]);
            for (const a of albs) {
              albums.push({ ...a, canImportDirect: true });
            }
            for (const t of trks) {
              if (isPreviewDemoUrl(t.streamUrl, t.duration)) continue;
              tracks.push({
                id: `audius-${t.id}`,
                title: t.title,
                artist: t.artist,
                album: t.album,
                genre: mode === 'genre' ? query : undefined,
                duration: t.duration ?? 0,
                coverUrl: t.coverUrl,
                streamUrl: t.streamUrl,
                source: 'AUDIUS',
                bitrate: t.bitrate ?? 320,
                alreadyExists: false,
              });
            }
          })());
        }

        if (activeSources.has('jiosaavn')) {
          sourcesChecked.push('JIOSAAVN');
          tasks.push((async () => {
            const [albs, trks] = await Promise.all([
              providerTimeout(searchJioSaavnAlbums(term, Math.min(perLimit, 10)).catch((e) => { noteSourceError('JIOSAAVN', e); return []; }), 7000, []),
              providerTimeout(searchJioSaavn(term, perLimit).catch((e) => { noteSourceError('JIOSAAVN', e); return []; }), 7000, []),
            ]);
            for (const a of albs) {
              albums.push({ ...a, canImportDirect: true });
            }
            for (const t of trks) {
              if (isPreviewDemoUrl(t.streamUrl, t.duration)) continue;
              tracks.push({
                id: `saavn-${t.id}`,
                title: t.title,
                artist: t.artist,
                album: t.album,
                genre: mode === 'genre' ? query : undefined,
                duration: t.duration ?? 0,
                coverUrl: t.coverUrl,
                streamUrl: t.streamUrl,
                source: 'JIOSAAVN',
                bitrate: t.bitrate ?? 320,
                alreadyExists: false,
              });
            }
          })());
        }

        if (activeSources.has('youtube_music') || mode === 'search') {
          sourcesChecked.push('YOUTUBE_MUSIC');
          tasks.push((async () => {
            const ytAbort = new AbortController();
            const yt = await withYtSlot(
              req.ip,
              () => providerTimeout(
                searchYtdlp(`${term} official audio`, Math.min(perLimit, 18), ytAbort.signal).catch((e) => { noteSourceError('YOUTUBE', e); return []; }),
                7000,
                [] as Awaited<ReturnType<typeof searchYtdlp>>,
                () => ytAbort.abort(),
              ),
              { waitMs: 0 },
            );
            if (yt === 'rate-limited') {
              noteSourceError('YOUTUBE', new Error('rate-limited'));
              return;
            }
            for (const e of yt) {
              tracks.push({
                id: `yt-${e.id}`,
                title: e.title ?? query,
                artist: e.artist ?? query,
                genre: mode === 'genre' ? query : undefined,
                duration: e.duration ?? 0,
                coverUrl: e.coverUrl,
                streamUrl: '',
                resolveUrl: e.url,
                source: 'YOUTUBE',
                bitrate: 192,
                alreadyExists: false,
              });
            }
          })());
        }

        if (activeSources.has('spotify')) {
          sourcesChecked.push('SPOTIFY_META');
          tasks.push((async () => {
            const meta = await providerTimeout(searchDiscographyMetadata(term, Math.min(perLimit, 25)).catch((e) => { noteSourceError('SPOTIFY', e); return { albums: [], tracks: [] }; }), 5000, { albums: [], tracks: [] });
            for (const a of meta.albums) {
              albums.push({
                id: a.id,
                title: a.title,
                artist: a.artist,
                trackCount: a.trackCount,
                year: a.year,
                genre: a.genre,
                coverUrl: a.coverUrl,
                source: 'SPOTIFY',
                canImportDirect: true,
              });
            }
            for (const t of meta.tracks) {
              tracks.push({
                id: `sp-${t.id}`,
                title: t.title,
                artist: t.artist,
                album: t.album,
                genre: t.genre ?? (mode === 'genre' ? query : undefined),
                duration: t.duration,
                coverUrl: t.coverUrl,
                streamUrl: '',
                source: 'SPOTIFY',
                bitrate: 192,
                alreadyExists: false,
              });
            }
          })());
        }

        if (activeSources.has('persian')) {
          sourcesChecked.push('PERSIAN_SITES');
          tasks.push((async () => {
            const wpHits = await providerTimeout(searchPersianWordpressSites(term, Math.min(perLimit, 12)).catch((e) => { noteSourceError('PERSIAN', e); return []; }), 4000, []);
            for (const h of wpHits) {
              tracks.push({
                ...h,
                genre: mode === 'genre' ? query : undefined,
                alreadyExists: false,
              });
            }
          })());
        }

        if (activeSources.has('telegram')) {
          sourcesChecked.push('TELEGRAM');
          tasks.push((async () => {
            const tgHits = await providerTimeout(searchTelegramPresets(term, Math.min(perLimit, 10)).catch(() => []), 6000, []);
            for (const h of tgHits) {
              tracks.push({
                ...h,
                duration: 0,
                genre: mode === 'genre' ? query : undefined,
                alreadyExists: false,
              });
            }
          })());
        }
        }

        await Promise.allSettled(tasks);
      }
    } catch (err) {
      if (err instanceof YtdlpUnavailableError) {
        return reply.code(503).send({ error: 'yt-dlp روی سرور نصب نیست' });
      }
      if (err instanceof InvalidMediaUrlError) {
        return reply.code(400).send({ error: err.message });
      }
      // A preview is a read-only scan. One dead provider (or one unreadable
      // channel) used to answer 502 for the whole request, which the panel shows
      // as a broken button. Answer 200 with what we have and say what failed.
      // Translate the two yt-dlp failures an operator actually causes: a bad
      // channel URL and a provider block. A raw "Command failed: yt-dlp --proxy …"
      // tells them nothing and reads as a broken button.
      const rawErr = (err as Error)?.message ?? '';
      console.warn(`[discover] preview failed: ${rawErr.slice(0, 300) || 'unknown error'}`);
      const friendly = /not found|404|does not exist|Unsupported URL/i.test(rawErr)
        ? 'کانال یا پلی‌لیست پیدا نشد — آدرس را بررسی کنید'
        : /403|forbidden|sign in to confirm/i.test(rawErr)
          ? 'یوتیوب دسترسی این سرور را بست (نیاز به رله یا کوکی تازه)'
          : 'خطای ناشناخته';
      notice = `${notice ? notice + ' · ' : ''}این منبع پاسخ نداد: ${friendly}`;
      sourcesChecked.push('FAILED');
    }

    // Deduplicate tracks by normalized title+artist and mark existing DB tracks
    const seenKeys = new Set<string>();
    const dedupedTracks: PreviewTrack[] = [];
    for (const t of tracks) {
      const k = `${t.title.trim().toLowerCase()}::${t.artist.trim().toLowerCase()}`;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      dedupedTracks.push(t);
    }

    if (dedupedTracks.length > 0) {
      // One pass over lower(title) instead of up to 100 case-insensitive OR arms:
      // the old shape measured ~600 ms per preview and grew with every row.
      const wanted = [...new Set(dedupedTracks.map((t) => t.title.trim().toLowerCase()))];
      let existingRows: Array<{ title: string; artistName: string }> = [];
      try {
        existingRows = await prisma.$queryRawUnsafe<Array<{ title: string; artistName: string }>>(
          'SELECT title, "artistName" FROM "Track" WHERE lower(title) = ANY($1::text[])',
          wanted,
        );
      } catch {
        existingRows = await prisma.track.findMany({
          where: { OR: wanted.slice(0, 100).map((t) => ({ title: { equals: t, mode: 'insensitive' as const } })) },
          select: { title: true, artistName: true },
        });
      }
      const existingSet = new Set(
        existingRows.map((r) => `${r.title.trim().toLowerCase()}::${r.artistName.trim().toLowerCase()}`),
      );
      for (const t of dedupedTracks) {
        const k = `${t.title.trim().toLowerCase()}::${t.artist.trim().toLowerCase()}`;
        if (existingSet.has(k)) t.alreadyExists = true;
      }
    }

    const alreadyInCatalog = dedupedTracks.filter((t) => t.alreadyExists).length;
    const fresh = dedupedTracks.filter((t) => !t.alreadyExists);
    // A genre crawl answers with the NEW rows only: a list where every line is
    // "قبلاً موجود" reads as "the crawler found nothing" even when it ran fine.
    // The count is still reported, and the panel offers the next page, which
    // searches the genre's next phrase.
    const visibleTracks = onlyNew ? fresh : dedupedTracks;
    /*
     * Rank the shortlist, because an operator reads the top of it and imports.
     *
     * Two signals, in this order:
     *   1. relevance — how much of the query actually appears in the artist and
     *      title, so «فولک» stops surfacing unrelated songs called «Mahali»;
     *   2. completeness — cover art, a duration and a direct stream, i.e. rows
     *      that can be imported cleanly instead of a title-only stub.
     * A row irrelevant to the query never ranks above a relevant one, no matter
     * how complete its metadata.
     */
    const tokens = query
      .toLowerCase()
      .split(/[\s,،.\-_/]+/)
      .filter((w) => w.length > 1);
    const relevance = (t: PreviewTrack) => {
      if (tokens.length === 0) return 0;
      const hay = `${t.title} ${t.artist}`.toLowerCase();
      const hits = tokens.filter((w) => hay.includes(w)).length;
      return hits / tokens.length;
    };
    const completeness = (t: PreviewTrack) => (t.coverUrl ? 2 : 0) + (t.duration > 0 ? 1 : 0) + (t.streamUrl && !t.resolveUrl ? 1 : 0);
    const score = (t: PreviewTrack) => Math.round(relevance(t) * 100) + completeness(t);
    visibleTracks.sort((a, b) => score(b) - score(a));
    const emptyNotice = mode === 'genre' && visibleTracks.length === 0 && alreadyInCatalog > 0
      ? `این صفحه فقط ${alreadyInCatalog} مورد تکراری داشت — صفحه بعدی همین ژانر را بزنید تا عبارت جستجوی تازه‌ای امتحان شود.`
      : notice;
    return {
      ok: true,
      mode,
      query,
      page,
      totalPages: mode === 'genre' ? genrePages(query, lang) : 1,
      notice: emptyNotice,
      summary: {
        totalTracks: dedupedTracks.length,
        totalAlbums: albums.length,
        alreadyInCatalog,
        skippedExisting: alreadyInCatalog,
        newTracksCount: fresh.length,
        sourcesChecked: [...new Set(sourcesChecked)],
        sourceErrors,
        searchQueries,
      },
      albums,
      tracks: visibleTracks,
    };
  });

  /** Selective Batch Import from Crawler Preview (resolves YouTube/Spotify->YTM streams on demand). */
  app.post('/api/v1/discover/import-batch', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    if (!(await requirePermission(req, 'sources', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }

    const body = (req.body ?? {}) as {
      items?: Array<{
        id?: string;
        title?: string;
        artist?: string;
        album?: string;
        genre?: string;
        duration?: number;
        coverUrl?: string;
        streamUrl?: string;
        resolveUrl?: string;
        source?: string;
        bitrate?: number;
      }>;
      defaultGenre?: string;
    };
    const items = Array.isArray(body.items) ? body.items.slice(0, 150) : [];
    if (items.length === 0) {
      return reply.code(400).send({ error: 'حداقل یک قطعه برای ایمپورت انتخاب کنید' });
    }

    let imported = 0;
    let skipped = 0;
    let failed = 0;

    async function processBatchItem(item: (typeof items)[number]) {
      const title = (item.title ?? '').trim();
      const artist = (item.artist ?? '').trim();
      let streamUrl = (item.streamUrl ?? '').trim();
      let coverUrl = (item.coverUrl ?? '').trim();
      let duration = Math.max(0, Math.round(Number(item.duration) || 0));
      let sourceNorm = (item.source ?? 'LOCAL').trim().toUpperCase();
      let resolvedStream = false;

      if (!title || !artist) {
        failed += 1;
        return;
      }

      const preArtist = await resolveOrCreateArtist(artist);
      const canonicalName = preArtist?.name ?? artist;
      const existing = await prisma.track.findUnique({
        where: { title_artistName: { title, artistName: canonicalName } },
      });
      if (existing) {
        // Smart Quality Upgrade: upgrade 128kbps stream to 320kbps when available
        const nextBitrate = Number(item.bitrate) || 192;
        if (streamUrl && existing.qualityBitrate < 256 && nextBitrate >= 320 && !isPreviewDemoUrl(streamUrl, duration)) {
          const ok = await probeStream(streamUrl).catch(() => false);
          if (ok) {
            await prisma.track.update({
              where: { id: existing.id },
              data: { streamUrl, qualityBitrate: nextBitrate },
            }).catch(() => undefined);
            imported += 1;
            return;
          }
        }
        skipped += 1;
        return;
      }

      // Zero-disk lazy audio resolution for YouTube / SoundCloud / Spotify / Telegram tracks
      const ytIdFromUrl = item.resolveUrl?.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/i)?.[1]
        ?? (item.id?.startsWith('yt-') && item.id.slice(3).length === 11 ? item.id.slice(3) : undefined);

      if (!streamUrl && ytIdFromUrl) {
        streamUrl = `/api/v1/discover/yt-stream/${encodeURIComponent(ytIdFromUrl)}`;
        sourceNorm = 'YOUTUBE';
        resolvedStream = true;
      } else if (!streamUrl && item.resolveUrl?.startsWith('ytsearch1:')) {
        const q = item.resolveUrl.slice('ytsearch1:'.length).trim();
        streamUrl = `/api/v1/discover/yt-search/${encodeURIComponent(q)}`;
        sourceNorm = 'YOUTUBE';
        resolvedStream = true;
      } else if (!streamUrl && item.resolveUrl) {
        try {
          const resolved = await withYtSlot(req.ip, () => resolveMediaWithYtdlp(item.resolveUrl!), { waitMs: 20_000 });
          if (resolved === 'rate-limited') {
            failed += 1;
            return;
          }
          streamUrl = resolved.streamUrl;
          if (!coverUrl && resolved.coverUrl) coverUrl = resolved.coverUrl;
          if (!duration && resolved.duration) duration = resolved.duration;
          sourceNorm = resolved.source;
          resolvedStream = true;
        } catch {
          failed += 1;
          return;
        }
      } else if (!streamUrl && sourceNorm === 'SPOTIFY') {
        streamUrl = `/api/v1/discover/yt-search/${encodeURIComponent(`${artist} - ${title}`)}`;
        resolvedStream = true;
      }

      if (!streamUrl || isPreviewDemoUrl(streamUrl, duration)) {
        failed += 1;
        return;
      }

      // yt-dlp already verified live stream extraction; googlevideo CDN URLs can 403 on generic Mozilla/5.0 Range probes.
      // The cover mirror runs alongside the probe: they are independent network
      // calls and running them in sequence added ~5 s per row.
      const coverPromise = resolveAndMirrorCover(coverUrl, artist, title, 6000).catch(() => null);
      if (!resolvedStream) {
        const isLive = await probeStreamWithin(streamUrl, 8000);
        if (!isLive) {
          // Keep the metadata and resolve the audio ourselves: a provider CDN that
          // refuses this host is not a reason to lose a row we already found.
          streamUrl = resolverStreamUrl(artist, title);
          resolvedStream = true;
        }
      }

      const artistRow = preArtist ?? (await resolveOrCreateArtist(artist));
      if (!artistRow) {
        failed += 1;
        return;
      }

      const prefix = sourceIdPrefix(sourceNorm);
      const candidateSourceId = sourceIdForItem(sourceNorm, item.id);
      const bySourceId = await prisma.track.findUnique({ where: { sourceId: candidateSourceId } });
      if (bySourceId) {
        skipped += 1;
        return;
      }

      // Store permanent zero-disk proxy URL for YouTube tracks unless already routed via yt-search-stream / yt-stream
      const alreadyRoutedYt = streamUrl.startsWith('/api/v1/discover/yt-search-stream') || streamUrl.startsWith('/api/v1/discover/yt-search/') || streamUrl.startsWith('/api/v1/discover/yt-stream/');
      const rawYtId = sourceNorm === 'YOUTUBE' && !alreadyRoutedYt
        ? (item.resolveUrl?.match(/[?&]v=([A-Za-z0-9_-]+)/)?.[1] ?? item.id?.replace(/^yt-/, ''))
        : undefined;
      const ytVideoId = rawYtId && /^[A-Za-z0-9_-]{5,20}$/.test(rawYtId) ? rawYtId : undefined;
      const finalStreamUrl = ytVideoId ? `/api/v1/discover/yt-stream/${ytVideoId}` : streamUrl;
      const mirroredBatchCover = await coverPromise;
      const safeCoverUrl = mirroredBatchCover ?? (coverUrl && /^https?:\/\//i.test(coverUrl) ? coverUrl : '/icon.svg');

      try {
        const created = await prisma.track.create({
          data: {
            slug: `${slugify(`${artistRow.name}-${title}`, prefix)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            title,
            artistName: artistRow.name,
            artistId: artistRow.id,
            albumTitle: item.album?.trim() || null,
            genre: item.genre?.trim() || body.defaultGenre?.trim() || null,
            coverUrl: safeCoverUrl,
            streamUrl: finalStreamUrl,
            duration,
            qualityBitrate: Number(item.bitrate) || 192,
            source: sourceNorm,
            sourceId: candidateSourceId,
            hasMeasuredStream: !finalStreamUrl.startsWith('/api/v1/discover/'),
            searchText: buildTrackSearchText(title, artistRow.name),
            searchFold: foldConsonants(`${title} ${artistRow.name}`),
          },
        });
        imported += 1;
        // A freshly imported resolver row has no audio until yt-dlp runs. Warm it
        // now, while nobody is waiting, so the first tap on the new card is
        // instant instead of a 7–15 s spinner.
        enqueueWarm(created.streamUrl);
        // Auto-fetch synced lyrics from LRCLIB in background without slowing batch import
        void fetchSyncedLyricsFromLrclib(artistRow.name, title)
          .then((lrc) => {
            const text = lrc?.syncedLyrics ?? null;
            if (text) return prisma.track.update({ where: { id: created.id }, data: { syncedLyrics: text } });
            return null;
          })
          .catch(() => null);
      } catch (err) {
        // A unique-constraint hit is a genuine duplicate; anything else (a DB
        // error, a timeout) is a real loss and has to reach the caller instead
        // of hiding inside `skipped`.
        if ((err as { code?: string })?.code === 'P2002') {
          skipped += 1;
        } else {
          failed += 1;
          console.warn(`[discover] batch import failed for "${title}" — ${(err as Error)?.message}`);
        }
      }
    }

    // 5-worker parallel concurrency pool so 25 tracks complete in ~15-25s instead of 5+ minutes
    const CONCURRENCY = 5;
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
        while (cursor < items.length) {
          const idx = cursor++;
          const target = items[idx];
          if (target) await processBatchItem(target);
        }
      }),
    );

    scheduleSmartPlaylists();
    return {
      ok: true,
      imported,
      skipped,
      failed,
      smartPlaylists: 0,
    };
  });

  // ── Zero-Disk Live YouTube Audio Stream Proxy (no files saved on hard drive) ─
  // Both caches are keyed by something a caller controls (a video id or a free
  // search string) and were previously unbounded, so an anonymous client could
  // grow them without limit. They are bounded now, and the expensive resolve is
  // rate-limited per address: this is the most costly thing an unauthenticated
  // request can ask for (it spawns yt-dlp) and the slot is held only for the
  // resolve itself, never for the minutes a listener streams the result.
  const ytStreamCache = new Map<string, { url: string; exp: number }>();
  const ytSearchIdCache = new Map<string, string>();
  const YT_CACHE_MAX = 500;
  const YT_MAX_INFLIGHT_PER_IP = 12;
  const ytInflight = new Map<string, number>();

  /** Insert with FIFO eviction — Map keeps insertion order, so the first key is oldest. */
  function cacheSet<T>(cache: Map<string, T>, key: string, value: T): void {
    if (!cache.has(key) && cache.size >= YT_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, value);
  }

  /**
   * A global ceiling sits above the per-IP one: the per-IP limit alone still lets a
   * botnet (or a handful of proxies) start one `yt-dlp` each until every core is
   * busy transcoding for strangers.
   */
  let ytGlobalInflight = 0;
  const YT_MAX_INFLIGHT_TOTAL = Math.max(1, Number(process.env.YT_MAX_INFLIGHT_TOTAL) || 6);
  const YT_MAX_QUEUE = Math.max(1, Number(process.env.YT_MAX_QUEUE) || 24);
  const ytQueue: Array<{ ip: string; resolve: (granted: boolean) => void; timer?: NodeJS.Timeout }> = [];

  function claimYtSlot(ip: string): boolean {
    if (ytGlobalInflight >= YT_MAX_INFLIGHT_TOTAL) return false;
    const current = ytInflight.get(ip) ?? 0;
    if (current >= YT_MAX_INFLIGHT_PER_IP) return false;
    ytInflight.set(ip, current + 1);
    ytGlobalInflight += 1;
    return true;
  }

  /** Hand freed slots to waiters (bounded FIFO, skipping IPs still at their own cap). */
  function drainYtQueue(): void {
    for (let i = 0; i < ytQueue.length && ytGlobalInflight < YT_MAX_INFLIGHT_TOTAL;) {
      const waiter = ytQueue[i]!;
      if ((ytInflight.get(waiter.ip) ?? 0) >= YT_MAX_INFLIGHT_PER_IP) {
        i += 1;
        continue;
      }
      ytQueue.splice(i, 1);
      ytQueueStats.queued = ytQueue.length;
      if (waiter.timer) clearTimeout(waiter.timer);
      if (claimYtSlot(waiter.ip)) {
        waiter.resolve(true);
      } else {
        ytQueue.push(waiter);
        break;
      }
    }
  }

  function releaseYtSlot(ip: string): void {
    const current = ytInflight.get(ip) ?? 0;
    if (current <= 1) ytInflight.delete(ip);
    else ytInflight.set(ip, current - 1);
    ytGlobalInflight = Math.max(0, ytGlobalInflight - 1);
    ytQueueStats.inflight = ytGlobalInflight;
    ytQueueStats.queued = ytQueue.length;
    ytQueueStats.maxQueue = YT_MAX_QUEUE;
    ytQueueStats.maxInflight = YT_MAX_INFLIGHT_TOTAL;
    drainYtQueue();
  }

  /**
   * Every yt-dlp spawn in discover goes through the same global gate as the
   * stream routes. Public search/preview refuse immediately when saturated
   * (`waitMs: 0`); authenticated imports may queue briefly for a slot.
   */
  async function withYtSlot<T>(
    ip: string,
    run: () => Promise<T>,
    opts?: { waitMs?: number },
  ): Promise<T | 'rate-limited'> {
    if (!claimYtSlot(ip)) {
      const waitMs = Math.max(0, Number(opts?.waitMs) || 0);
      if (waitMs <= 0 || ytQueue.length >= YT_MAX_QUEUE) return 'rate-limited';
      const granted = await new Promise<boolean>((resolve) => {
        const waiter: { ip: string; resolve: (granted: boolean) => void; timer?: NodeJS.Timeout } = { ip, resolve };
        waiter.timer = setTimeout(() => {
          const idx = ytQueue.indexOf(waiter);
          if (idx >= 0) ytQueue.splice(idx, 1);
          resolve(false);
        }, waitMs);
        waiter.timer.unref?.();
        ytQueue.push(waiter);
        ytQueueStats.queued = ytQueue.length;
        ytQueueStats.maxQueue = YT_MAX_QUEUE;
        ytQueueStats.maxInflight = YT_MAX_INFLIGHT_TOTAL;
      });
      if (!granted) return 'rate-limited';
    }
    try {
      return await run();
    } finally {
      releaseYtSlot(ip);
    }
  }

  /**
   * Some sources only offer HLS (`application/vnd.apple.mpegurl`), which a web
   * <audio> element cannot play at all and which the mobile build may refuse.
   * Either output is one plain byte stream, which is the point of the zero-disk
   * proxy:
   *   - MP3 transcode (default). Verified to play in every client tried,
   *     including expo-av on Android, so it is the safe default.
   *   - Fragmented MP4 with `-c:a copy` (KANZHE_STREAM_FORMAT=fmp4): half the
   *     bytes and no re-encode, but expo-av rejects the stream on the device
   *     (no duration in the init segment), so it is opt-in.
   */
  /**
   * Transcode to a cached file first, then serve it with byte ranges.
   *
   * A live ffmpeg pipe answers 200 with no length and no ranges, which Android
   * reads as an endless stream: no duration, no progress, no seek — the file
   * "plays" and stays at 0:00. One transcode per track buys a normal file that a
   * player can seek in, and a replay never pays for the transcode again.
   */
  async function streamAudioViaFfmpeg(url: string, req: { headers: Record<string, unknown> }, reply: any): Promise<boolean> {
    const configured = process.env.KANZHE_STREAM_BITRATE?.trim() || '';
    const bitrate = /^\d{2,3}k$/.test(configured) ? configured : '192k';
    // Every HLS manifest/key/segment is fetched through the pinned transport.
    // ffmpeg is local-only, so an embedded URL can never escape JS egress checks.
    const local = await localizeAudioInput(url).catch(() => null);
    if (!local) return false;
    try {
      const cached = await ensureCachedAudio(url, local.input, ['-c:a', 'mp3', '-b:a', bitrate, '-f', 'mp3']).catch(() => null);
      if (cached && await serveCachedAudio(cached, req, reply)) return true;
      return false;
    } finally { await local.cleanup(); }
  }



  /**
   * Write a resolved stream to the database so a restart (or another replica)
   * does not pay the 3-8s yt-dlp resolve again. Only non-YouTube URLs are kept:
   * a googlevideo URL is bound to the resolving IP and dies within hours, so
   * persisting it would only manufacture dead rows.
   */
  async function persistStream(query: string, streamUrl: string, source: string): Promise<void> {
    if (/^https?:\/\/(?:[\w.-]*\.)?(?:googlevideo\.com|youtube\.com)\//i.test(streamUrl)) return;
    const expiresAt = new Date(Date.now() + 3 * 3600 * 1000);
    await prisma.streamResolution
      .upsert({
        where: { query },
        update: { streamUrl, source, expiresAt, failures: 0 },
        create: { query, streamUrl, source, expiresAt },
      })
      .catch(() => undefined);
  }

  function safeMediaMime(raw: string | null): string | null {
    const type = (raw ?? '').toLowerCase().split(';')[0]?.trim() ?? '';
    if (!type || type === 'application/octet-stream' || type === 'binary/octet-stream') return type || 'audio/mpeg';
    if (type.startsWith('audio/') || type === 'application/ogg' || /mpegurl|m3u8/i.test(type)) return type;
    return null;
  }

  const euRelayUrl = process.env.EU_RELAY_URL?.trim();
  const euRelayFallbackUrl = process.env.EU_RELAY_FALLBACK_URL?.trim();
  const euRelaySecret = process.env.EU_RELAY_SECRET?.trim();
  const ytdlpProxyUrl = process.env.YTDLP_PROXY?.trim();
  const ytdlpProxyAgent = ytdlpProxyUrl ? new ProxyAgent(ytdlpProxyUrl) : null;
  const ytPlayCounts = new Map<string, number>();

  function bumpYtPlayCount(cleanId: string): number {
    const next = (ytPlayCounts.get(cleanId) ?? 0) + 1;
    if (ytPlayCounts.size >= 1000) {
      const oldest = ytPlayCounts.keys().next().value;
      if (oldest !== undefined) ytPlayCounts.delete(oldest);
    }
    ytPlayCounts.set(cleanId, next);
    return next;
  }

  function needsUpstreamProxy(hostname: string): boolean {
    const h = hostname.toLowerCase();
    return h.endsWith('.googlevideo.com') || h === 'googlevideo.com' || h.endsWith('.sndcdn.com');
  }

  /**
   * Abort a fetch only while it waits for RESPONSE HEADERS.
   *
   * `AbortSignal.timeout(n)` puts a deadline on the whole exchange. Every audio
   * stream longer than n seconds was therefore cut mid-body: a four-minute track
   * died at 15s (relay fetch) or 30s (youtube proxy), and those truncated bytes
   * were then written to the disk cache as a "complete" file — the reason a
   * download ended with HTTP/2 PROTOCOL_ERROR and playback stopped halfway.
   * Headers are the only part that needs a ceiling.
   */
  async function fetchHeadersOnly(url: string, init: Record<string, unknown>, ms: number): Promise<Response | null> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    timer.unref?.();
    try {
      return (await undiciFetch(url, { ...init, signal: ctrl.signal })) as unknown as Response;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchViaEuRelayOrProxy(targetUrl: string, headers: Record<string, string>): Promise<Response | null> {
    if (euRelayUrl && euRelaySecret) {
      for (const base of [euRelayUrl, euRelayFallbackUrl].filter((u): u is string => Boolean(u))) {
        const relayTarget = `${base}?url=${encodeURIComponent(targetUrl)}`;
        const r = await fetchHeadersOnly(relayTarget, {
          redirect: 'manual',
          headers: {
            ...headers,
            'x-relay-secret': euRelaySecret,
          },
        }, 20_000);
        if (r && r.status < 500) return r;
        await r?.body?.cancel().catch(() => undefined);
      }
    }
    if (ytdlpProxyAgent) {
      return await fetchHeadersOnly(targetUrl, {
        dispatcher: ytdlpProxyAgent,
        redirect: 'manual',
        headers,
      }, 20_000);
    }
    return null;
  }

  async function safeStreamFetch(rawUrl: string, headers: Record<string, string>): Promise<Response | null> {
    let parsedRaw: URL | null = null;
    try {
      parsedRaw = new URL(rawUrl);
    } catch {
      return null;
    }
    if ((parsedRaw.protocol === 'https:' || parsedRaw.protocol === 'http:') && (euRelayUrl && euRelaySecret) && needsUpstreamProxy(parsedRaw.hostname)) {
      return fetchViaEuRelayOrProxy(parsedRaw.toString(), headers);
    }
    let current = await assertPublicUrl(rawUrl).catch(() => null);
    if (!current) return null;
    for (let hop = 0; hop <= 3; hop += 1) {
      let res: Response | null = null;
      if ((euRelayUrl || ytdlpProxyAgent) && needsUpstreamProxy(current.hostname)) {
        res = await fetchViaEuRelayOrProxy(current.toString(), headers);
      } else {
        // Header-only ceiling: safeFetch streams the body and a body deadline
        // truncated long tracks.
        const bodyCtrl = new AbortController();
        const bodyTimer = setTimeout(() => bodyCtrl.abort(), 20_000);
        bodyTimer.unref?.();
        res = await safeFetch(current, {
          redirect: 'manual',
          maxResponseBytes: 512 * 1024 * 1024,
          headers,
          signal: bodyCtrl.signal,
        }).catch(() => null);
        clearTimeout(bodyTimer);
        if ((!res || res.status === 403) && (euRelayUrl || ytdlpProxyAgent)) {
          await res?.body?.cancel().catch(() => undefined);
          res = await fetchViaEuRelayOrProxy(current.toString(), headers);
        }
      }
      if (!res) return null;
      if (res.status >= 300 && res.status < 400) {
        const loc: string | null = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!loc) return null;
        current = await assertPublicRedirect(current, loc).catch(() => null);
        if (!current) return null;
        continue;
      }
      return res;
    }
    return null;
  }

  /** Copy an upstream audio response to the client, preserving range headers. */
  async function serveUpstream(
    url: string,
    req: { headers: Record<string, unknown> },
    userAgent: string,
    reply: any,
    extraHeaders?: Record<string, string>,
  ): Promise<boolean> {
    const fetchStream = options?.streamFetch ?? safeStreamFetch;
    let relayAuth: Record<string, string> = {};
    if (euRelayUrl && euRelaySecret) {
      const relayPrefix = `${euRelayUrl.replace(/\/relay\/?$/, '')}/relay?`;
      if (url.startsWith(relayPrefix)) relayAuth = { 'x-relay-secret': euRelaySecret };
    }
    const upstream = await fetchStream(url, {
      ...(typeof req.headers.range === 'string' ? { Range: req.headers.range } : {}),
      'User-Agent': userAgent,
      ...relayAuth,
      ...(extraHeaders ?? {}),
    });
    if (!upstream || (!upstream.ok && upstream.status !== 206)) {
      await upstream?.body?.cancel().catch(() => undefined);
      return false;
    }
    const rawType = upstream.headers.get('content-type') ?? '';
    if (/mpegurl|m3u8/i.test(rawType)) {
      try { await upstream.body?.cancel(); } catch { /* ignore */ }
      return streamAudioViaFfmpeg(url, req, reply);
    }
    const safeType = safeMediaMime(rawType);
    if (!safeType) {
      await upstream.body?.cancel().catch(() => undefined);
      return false;
    }
    reply.code(upstream.status);
    reply.header('content-type', safeType);
    for (const h of ['content-length', 'content-range', 'accept-ranges']) {
      const val = upstream.headers.get(h);
      if (val) reply.header(h, val);
    }
    await reply.send(upstream.body);
    return true;
  }

  /**
   * Last-resort audio for a free-text query: the Persian site scrapers,
   * SoundCloud, then JioSaavn. This is the only path that works on networks
   * where YouTube answers a search and then refuses the audio ("confirm you're
   * not a bot"), which is why it is tried again after a YouTube stream fails.
   */
  async function _serveFallback(query: string, key: string, req: { headers: Record<string, unknown> }, reply: any, ip: string): Promise<boolean> {
    const [scFirst, persianHits, saavnRes] = await Promise.all([
      withYtSlot(ip, () => resolveSearchMediaWithYtdlp(query, 'scsearch1').catch(() => null), { waitMs: 20_000 }),
      searchPersianWordpressSites(query, 2).catch(() => []),
      searchJioSaavnRaw(query),
    ]);
    // "artist - title" on SoundCloud often matches only DRM-protected or 30-second
    // preview uploads, which the resolver refuses. The bare title usually has a
    // full upload, and a retry is far cheaper than a 404 the user hears as silence.
    let scResolved = scFirst === 'rate-limited' ? null : scFirst;
    if (!scResolved) {
      const bare = query.split(' - ').slice(1).join(' - ').trim();
      if (bare && bare !== query) {
        const retried = await withYtSlot(ip, () => resolveSearchMediaWithYtdlp(bare, 'scsearch1').catch(() => null), { waitMs: 15_000 });
        scResolved = retried === 'rate-limited' ? null : retried;
      }
    }

    const saavnJson = saavnRes?.ok
      ? ((await saavnRes.json().catch(() => null)) as { data?: { results?: Array<Record<string, unknown>> } } | null)
      : null;
    const saavnParsed = saavnJson?.data?.results?.[0] ? parseJioSaavnItem(saavnJson.data.results[0]) : null;
    // Try each source, not just the first one that answered: a dead link from one
    // scraper used to end the request with a 404 even though SoundCloud had the
    // track. Some of these also return HLS playlists, which the proxy remuxes.
    const sources = new Map<string, string>();
    const note = (url: string | null | undefined, source: string) => {
      if (typeof url === 'string' && url.trim()) sources.set(url.trim(), source);
    };
    note(persianHits[0]?.streamUrl, 'PERSIAN_SITES');
    note(saavnParsed?.streamUrl, 'JIOSAAVN');
    note(scResolved?.streamUrl, 'SOUNDCLOUD');
    const candidates = pickStreamCandidates(persianHits[0]?.streamUrl, saavnParsed?.streamUrl, scResolved?.streamUrl);
    for (const stream of candidates) {
      if (await serveUpstream(stream, req, USER_AGENT, reply)) {
        // Remember it: on a YouTube-blocked host this is the URL that actually plays.
        cacheSet(ytStreamCache, `fb:${key}`, { url: stream, exp: Date.now() + 3 * 3600 * 1000 });
        await persistStream(key, stream, sources.get(stream) ?? 'FALLBACK');
        return true;
      }
    }
    return false;
  }

  /**
   * Stream a resolved YouTube URL. Returns false WITHOUT replying when the audio
   * cannot be resolved, so a caller can fall back to another source: YouTube
   * routinely returns a video id and then refuses the audio with its bot wall,
   * which used to surface as a hard 502 even though SoundCloud had the track.
   */
  async function proxyYouTubeVideoStream(
    cleanId: string,
    req: { headers: Record<string, unknown> },
    reply: { code: (c: number) => any; header: (k: string, v: string) => any; send: (b: unknown) => any },
    claimSlot?: () => boolean,
    releaseSlot?: () => void,
  ): Promise<boolean | 'rate-limited'> {
    // The slot guards the local yt-dlp resolve only: serving a cached file or
    // proxying the relay costs no local work, and holding the slot for the whole
    // response meant six concurrent listeners blocked everyone else (429).
    const withSlot = async <T>(fn: () => Promise<T>): Promise<T | 'rate-limited'> => {
      if (claimSlot && !claimSlot()) return 'rate-limited';
      try {
        return await fn();
      } finally {
        if (claimSlot) releaseSlot?.();
      }
    };
    const warmPath = audioCachePath(`yt:${cleanId}`, 'm4a');
    if (await serveCachedAudio(warmPath, req, reply, 'audio/mp4')) {
      return true;
    }
    if (euRelayUrl && euRelaySecret) {
      for (const relayEndpoint of [euRelayUrl, euRelayFallbackUrl].filter((u): u is string => Boolean(u))) {
        const relayBase = relayEndpoint.replace(/\/relay\/?$/, '');
        const relayStreamUrl = `${relayBase}/yt-stream?id=${encodeURIComponent(cleanId)}`;
        const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
        const upstream = await fetchHeadersOnly(relayStreamUrl, {
          headers: {
            ...(range ? { Range: range } : {}),
            'x-relay-secret': euRelaySecret,
          },
        }, 45_000);
        if (upstream && (upstream.ok || upstream.status === 206)) {
          const safeType = safeMediaMime(upstream.headers.get('content-type'));
          if (safeType) {
            if (bumpYtPlayCount(cleanId) >= 2 || (req.headers as Record<string, unknown>)['x-kanzhe-warm'] === '1') {
              void warmDirectAudioCache(`yt:${cleanId}`, relayStreamUrl, { 'x-relay-secret': euRelaySecret }, 'm4a');
            }
            reply.code(upstream.status);
            reply.header('content-type', safeType);
            for (const h of ['content-length', 'content-range', 'accept-ranges']) {
              const val = upstream.headers.get(h);
              if (val) reply.header(h, val);
            }
            await reply.send(upstream.body);
            return true;
          }
        }
        await upstream?.body?.cancel().catch(() => undefined);
      }
    }
    const now = Date.now();
    const dbKey = `yt:${cleanId}`;
    let cached = ytStreamCache.get(cleanId);
    let fromCache = Boolean(cached && cached.exp >= now);
    if (!fromCache) {
      const persisted = await prisma.streamResolution.findUnique({ where: { query: dbKey } }).catch(() => null);
      if (persisted && persisted.expiresAt.getTime() > now) {
        cached = { url: persisted.streamUrl, exp: persisted.expiresAt.getTime() };
        cacheSet(ytStreamCache, cleanId, cached);
        fromCache = true;
      }
    }
    const resolveFresh = async (): Promise<{ url: string; exp: number } | null> => {
      try {
        const resolved = await resolveMediaWithYtdlp(`https://www.youtube.com/watch?v=${cleanId}`);
        const exp = Date.now() + 3 * 3600 * 1000;
        const entry = { url: resolved.streamUrl, exp };
        cacheSet(ytStreamCache, cleanId, entry);
        void prisma.streamResolution.upsert({
          where: { query: dbKey },
          update: { streamUrl: resolved.streamUrl, source: 'YOUTUBE', failures: 0, expiresAt: new Date(exp) },
          create: { query: dbKey, streamUrl: resolved.streamUrl, source: 'YOUTUBE', expiresAt: new Date(exp) },
        }).catch(() => undefined);
        return entry;
      } catch {
        return null;
      }
    };

    if (!cached || cached.exp < now) {
      const resolved = await withSlot(resolveFresh);
      if (resolved === 'rate-limited') return 'rate-limited';
      cached = resolved ?? undefined;
      if (!cached) return false;
      fromCache = false;
    }

    const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    let upstream = await safeStreamFetch(cached.url, {
      ...(range ? { Range: range } : {}),
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    });
    if ((!upstream || (!upstream.ok && upstream.status !== 206)) && fromCache) {
      await upstream?.body?.cancel().catch(() => undefined);
      ytStreamCache.delete(cleanId);
      const retried = await withSlot(resolveFresh);
      if (retried === 'rate-limited') return 'rate-limited';
      cached = retried ?? undefined;
      if (cached) {
        upstream = await safeStreamFetch(cached.url, {
          ...(range ? { Range: range } : {}),
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        });
      }
    }
    if (!upstream || (!upstream.ok && upstream.status !== 206)) {
      await upstream?.body?.cancel().catch(() => undefined);
      ytStreamCache.delete(cleanId);
      return false;
    }
    const safeType = safeMediaMime(upstream.headers.get('content-type'));
    if (!safeType) {
      await upstream.body?.cancel().catch(() => undefined);
      ytStreamCache.delete(cleanId);
      return false;
    }

    reply.code(upstream.status);
    reply.header('content-type', safeType);
    for (const h of ['content-length', 'content-range', 'accept-ranges']) {
      const val = upstream.headers.get(h);
      if (val) reply.header(h, val);
    }
    await reply.send(upstream.body);
    return true;
  }

  app.get('/api/v1/discover/yt-stream/:videoId', async (req, reply) => {
    const { videoId } = req.params as { videoId: string };
    const cleanId = videoId.replace(/[^A-Za-z0-9_-]/g, '');
    if (!cleanId || cleanId.length < 5 || cleanId.length > 20) {
      return reply.code(400).send({ error: 'invalid video id' });
    }
    const served = await proxyYouTubeVideoStream(
      cleanId,
      req as unknown as { headers: Record<string, unknown> },
      reply,
      () => claimYtSlot(req.ip),
      () => releaseYtSlot(req.ip),
    );
    if (served === 'rate-limited') return reply.code(429).send({ error: 'درخواست‌های استریم بیش از حد مجاز است.' });
    if (!served) return reply.code(502).send({ error: 'استریم این ویدیو در دسترس نیست (محدودیت یوتیوب یا منبع).' });
    return reply;
  });

  /**
   * RadioJavan's own search returns direct host1/host2 MP3 links (256k) that the
   * Iranian server can fetch. The play.radiojavan.com API is Cloudflare-gated for
   * Iranian clients, so getJson() reaches it through the edge worker's
   * location-neutral Durable Object. This replaces the YouTube resolver for
   * Persian catalogue queries and works with no EU relay server.
   */
  async function searchRadioJavanTrack(query: string): Promise<{ link: string; title: string; duration: number } | null> {
    const q = query.trim();
    if (!q) return null;
    // Migrated YouTube titles carry noise after '|' and in parentheses
    // ("Behnam Bani - Setareh Mishi | Slow Version ( ... )"); RadioJavan's search
    // matches the cleaned phrase but returns zero rows for the noisy string.
    const cleaned = q.split('|')[0]
      .replace(/\((?:official|lyric|lyrics|audio|video|music video|slow version|remix)[^)]*\)/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const tail = q.includes(' - ') ? q.split(' - ').slice(-1)[0].replace(/\s+/g, ' ').trim() : '';
    const variants = [...new Set([cleaned, q, tail].map((v) => v.trim()).filter((v) => v.length >= 2))].slice(0, 3);
    const pickRj = (list: RjApi2Track[], variant: string) => {
      const candidates = list.filter((t) => isRadioJavanMediaUrl(t.link));
      if (candidates.length === 0) return null;
      const tokens = normalizeFa(variant).toLowerCase().split(/\s+/).filter(Boolean);
      const score = (t: RjApi2Track) => {
        const hay = normalizeFa(`${t.title ?? ''} ${t.artist ?? ''} ${t.song ?? ''}`).toLowerCase();
        return tokens.filter((tok) => hay.includes(tok)).length;
      };
      candidates.sort((a, b) => score(b) - score(a));
      const best = candidates[0];
      return {
        link: best.link as string,
        title: best.title || best.song || variant,
        duration: Math.max(0, Math.round(Number(best.duration) || 0)),
      };
    };
    // Race the primary cleaned variant across App API2 and legacy web API first,
    // then race any fallback variants in parallel to avoid stacking 6.5s × 3 serial timeouts.
    const queryVariant = async (variant: string) => {
      const [api2, legacy] = await Promise.all([
        fetchRjApi2<{ mp3s?: RjApi2Track[] }>('search', { query: variant }, 4500).catch(() => null),
        getJson<{ mp3s?: RjApi2Track[] }>(
          `https://play.radiojavan.com/api/p/search?query=${encodeURIComponent(variant)}`,
        ).catch(() => null),
      ]);
      return pickRj(api2?.mp3s ?? [], variant) ?? pickRj(legacy?.mp3s ?? [], variant);
    };
    const [primary, ...rest] = variants;
    if (primary) {
      const first = await queryVariant(primary);
      if (first) return first;
    }
    if (rest.length > 0) {
      const settled = await Promise.all(rest.map((v) => queryVariant(v)));
      const found = settled.find((item): item is NonNullable<typeof item> => Boolean(item));
      if (found) return found;
    }
    return null;
  }

  // Shared by the legacy ?q= form and the path form /yt-search/:q. New rows use
  // the path form because the CDN strips query strings on /api/v1/discover/*.
  async function serveYtSearchStream(req: any, reply: any, rawQuery: unknown, download?: unknown, filename?: unknown) {
    const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
    if (!query) return reply.code(400).send({ error: 'missing q' });
    if (download === '1') {
      const base = (typeof filename === 'string' && filename.trim() ? filename.trim() : `${query} (Kanzhe.ir)`).replace(/[/\\:*?"<>|\r\n]+/g, ' ');
      const ascii = base.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]+/g, '_').trim() || 'track-Kanzhe.ir';
      reply.header('content-disposition', `attachment; filename="${ascii}.mp3"; filename*=UTF-8''${encodeURIComponent(`${base}.mp3`)}`);
    }
    const key = query.toLowerCase();
    const nowMs = Date.now();
    // A resolved YouTube track is a stable file, so cache the BYTES against the
    // query and serve them from disk on every later play. Without this each play
    // re-ran yt-dlp + a google round-trip (~8s cold, the same as Android's
    // ExoPlayer read timeout) and the phone reported "این استریم پخش نشد".
    const warmPath = audioCachePath(`ytq:${key}`, 'm4a');
    if (await serveCachedAudio(warmPath, req as unknown as { headers: Record<string, unknown> }, reply, 'audio/mp4')) {
      return reply;
    }
    const warmMp3Path = audioCachePath(`ytq:${key}`, 'mp3');
    if (await serveCachedAudio(warmMp3Path, req as unknown as { headers: Record<string, unknown> }, reply, 'audio/mpeg')) {
      return reply;
    }
    const cachedFallbackUrl = ytStreamCache.get(`fb:${key}`);
    if (cachedFallbackUrl && cachedFallbackUrl.exp >= nowMs) {
      if (await serveUpstream(cachedFallbackUrl.url, req as unknown as { headers: Record<string, unknown> }, USER_AGENT, reply)) return reply;
      ytStreamCache.delete(`fb:${key}`);
    }

    // The in-memory cache dies with the process, so every deploy used to pay the
    // full 3-8s resolve again for every track. The row also records how often a
    // kept URL stopped serving, which is what makes a dead link visible.
    const persisted = await prisma.streamResolution.findUnique({ where: { query: key } }).catch(() => null);
    if (persisted && persisted.expiresAt.getTime() > nowMs) {
      if (await serveUpstream(persisted.streamUrl, req as unknown as { headers: Record<string, unknown> }, USER_AGENT, reply)) {
        cacheSet(ytStreamCache, `fb:${key}`, { url: persisted.streamUrl, exp: persisted.expiresAt.getTime() });
        return reply;
      }
      void prisma.streamResolution
        .update({ where: { query: key }, data: { failures: { increment: 1 } } })
        .catch(() => undefined);
    }

    // Prefer the direct RadioJavan resolver: full-length 256k MP3 on a host the
    // Iranian server can reach, no YouTube bot-check and no EU relay.
    const rjTrack = await searchRadioJavanTrack(query).catch(() => null);
    if (rjTrack) {
      const rjExp = Date.now() + 12 * 3600 * 1000;
      cacheSet(ytStreamCache, `fb:${key}`, { url: rjTrack.link, exp: rjExp });
      void prisma.streamResolution.upsert({
        where: { query: key },
        create: { query: key, streamUrl: rjTrack.link, source: 'RADIOJAVAN', expiresAt: new Date(rjExp) },
        update: { streamUrl: rjTrack.link, source: 'RADIOJAVAN', expiresAt: new Date(rjExp), failures: 0 },
      }).catch(() => undefined);
      if (await serveUpstream(rjTrack.link, req as unknown as { headers: Record<string, unknown> }, USER_AGENT, reply)) {
        void warmDirectAudioCache(`ytq:${key}`, rjTrack.link, { 'User-Agent': USER_AGENT }, 'mp3').catch(() => undefined);
        return reply;
      }
    }

    // Fallback for non-Persian queries: Audius (full-length, reachable through the
    // edge worker's location-neutral Durable Object). YouTube resolution was
    // retired because it needs the EU server and is blocked on Cloudflare.
    if (euRelayUrl && euRelaySecret) {
      const audiusMatches = await searchAudius(query, 3).catch(() => []);
      const relayBase = euRelayUrl.replace(/\/relay\/?$/, '');
      for (const cand of audiusMatches.slice(0, 2)) {
        const relayTarget = `${relayBase}/relay?url=${encodeURIComponent(cand.streamUrl)}`;
        const exp = Date.now() + 2 * 3600 * 1000;
        if (await serveUpstream(relayTarget, req as unknown as { headers: Record<string, unknown> }, USER_AGENT, reply, { 'x-relay-secret': euRelaySecret })) {
          cacheSet(ytStreamCache, `fb:${key}`, { url: relayTarget, exp });
          void prisma.streamResolution.upsert({
            where: { query: key },
            create: { query: key, streamUrl: relayTarget, source: 'AUDIUS', expiresAt: new Date(exp) },
            update: { streamUrl: relayTarget, source: 'AUDIUS', expiresAt: new Date(exp), failures: 0 },
          }).catch(() => undefined);
          void warmDirectAudioCache(`ytq:${key}`, relayTarget, { 'User-Agent': USER_AGENT, 'x-relay-secret': euRelaySecret }, 'mp3').catch(() => undefined);
          return reply;
        }
      }
    }
    return reply.code(404).send({ error: 'استریم یافت نشد' });
  }

  // Legacy query-string form (old APKs and bookmarked URLs).
  app.get('/api/v1/discover/yt-search-stream', async (req, reply) => {
    const { q, download, filename } = (req.query ?? {}) as { q?: string; download?: string; filename?: string };
    return serveYtSearchStream(req, reply, q, download, filename);
  });

  // Path form: no query string, survives the CDN in front of the player.
  app.get('/api/v1/discover/yt-search/:q', async (req, reply) => {
    const { q } = req.params as { q: string };
    return serveYtSearchStream(req, reply, q);
  });

  /**
   * Zero-Disk Playlist Importer (Spotify, YouTube or SoundCloud playlist URL).
   *
   * Needs `sources:write`, not just a session: the matched tracks are inserted
   * into the shared catalogue, so a plain listener must not reach this. (The old
   * comment claimed any signed-in user could, which the guard never allowed.)
   */
  app.post('/api/v1/discover/import-user-playlist', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    // Same boundary as the other import routes: importing writes into the shared
    // catalogue, so a plain `user` session must not reach it.
    if (!(await requirePermission(req, 'sources', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }

    const body = (req.body ?? {}) as { url?: string; playlistTitle?: string };
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    if (!url) return reply.code(400).send({ error: 'لینک پلی‌لیست الزامی است' });

    const items: Array<{ title: string; artist: string; duration: number; coverUrl?: string; streamUrl: string; source: string }> = [];
    let resolvedTitle = typeof body.playlistTitle === 'string' && body.playlistTitle.trim() ? body.playlistTitle.trim() : '';

    const sp = parseSpotifyUrl(url);
    if (sp) {
      const entity = await fetchSpotifyEntity(url);
      if (!entity) return reply.code(404).send({ error: 'پلی‌لیست یا آلبوم اسپاتیفای یافت نشد' });
      if (!resolvedTitle) resolvedTitle = entity.title || 'Spotify Import';
      for (const t of entity.tracks.slice(0, 100)) {
        items.push({
          title: t.title,
          artist: t.artist,
          duration: t.duration || 0,
          coverUrl: t.coverUrl || entity.coverUrl,
          streamUrl: `/api/v1/discover/yt-search/${encodeURIComponent(`${t.artist} - ${t.title}`)}`,
          source: 'SPOTIFY',
        });
      }
    } else if (/^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|soundcloud\.com)\//i.test(url)) {
      const listResult = await withYtSlot(req.ip, () => listChannelOrPlaylistWithYtdlp(url, 100), { waitMs: 15_000 });
      if (listResult === 'rate-limited') {
        return reply.code(429).send({ error: 'درخواست‌های یوتیوب بیش از حد مجاز است.' });
      }
      const listed = listResult;
      const isSoundCloud = /soundcloud\.com/i.test(url);
      if (!resolvedTitle) resolvedTitle = listed.channelTitle || 'پلی‌لیست واردشده';
      for (const e of listed.entries) {
        if (!e.id) continue;
        const entryTitle = e.title ?? 'Untitled';
        const entryArtist = e.artist ?? 'Unknown Artist';
        items.push({
          title: entryTitle,
          artist: entryArtist,
          duration: e.duration ?? 0,
          coverUrl: e.coverUrl,
          // Both SoundCloud and YouTube playlist entries now resolve through
          // the RadioJavan-first search path (no YouTube bot-check dependency).
          streamUrl: `/api/v1/discover/yt-search/${encodeURIComponent(`${entryArtist} - ${entryTitle}`)}`,
          source: isSoundCloud ? 'SOUNDCLOUD' : 'YOUTUBE',
        });
      }
    } else {
      return reply.code(400).send({ error: 'فقط لینک Spotify، YouTube یا SoundCloud پشتیبانی می‌شود' });
    }

    if (items.length === 0) {
      return reply.code(422).send({ error: 'هیچ قطعه قابل پخشی از این لینک استخراج نشد' });
    }

    // Mirror unique cover URLs once, before the transaction: no network call
    // inside a database transaction, and a shared album cover is fetched once.
    const coverMirrors = new Map<string, string | null>();
    const coverUrls = [...new Set(
      items
        .map((it) => (it.coverUrl && /^https?:\/\//i.test(it.coverUrl) ? it.coverUrl : ''))
        .filter(Boolean),
    )];
    let coverCursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, coverUrls.length) }, async () => {
        while (coverCursor < coverUrls.length) {
          const coverUrl = coverUrls[coverCursor++]!;
          const mirrored = await mirrorCover(coverUrl, 5000).catch(() => null);
          coverMirrors.set(coverUrl, mirrored?.url ?? null);
        }
      }),
    );

    let playlist: { id: string; title: string } = { id: '', title: '' };
    let importedCount = 0;
    try {
      // Playlist, track rows and playlist items commit together: a mid-loop
      // failure must not leave an empty playlist (or half a tracklist) behind.
      const result = await prisma.$transaction(async (tx) => {
        const createdPlaylist = await tx.playlist.create({
          data: {
            ownerId: user.id,
            title: resolvedTitle.slice(0, 80),
            description: `واردشده از لینک (${items.length} قطعه)`,
          },
          select: { id: true, title: true },
        });
        const seenTrackIds = new Set<string>();
        let count = 0;
        for (let i = 0; i < items.length; i += 1) {
          const it = items[i]!;
          const cleanTitle = it.title.slice(0, 120);
          const cleanArtist = it.artist.slice(0, 120);
          let artistRow: Awaited<ReturnType<typeof resolveOrCreateArtist>> = null;
          let track = await tx.track.findFirst({
            where: {
              title: { equals: cleanTitle, mode: 'insensitive' },
              artistName: { equals: cleanArtist, mode: 'insensitive' },
            },
            select: { id: true },
          });
          if (!track) {
            artistRow = await resolveOrCreateArtist(cleanArtist);
            const canonicalArtist = artistRow?.name ?? cleanArtist;
            track = await tx.track.findFirst({
              where: {
                title: { equals: cleanTitle, mode: 'insensitive' },
                artistName: { equals: canonicalArtist, mode: 'insensitive' },
              },
              select: { id: true },
            });
            if (!track) {
              const baseSlug = slugify(`${canonicalArtist}-${cleanTitle}`) || `import-${Date.now()}`;
              const slug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;
              const mirroredItemCoverUrl = it.coverUrl && it.coverUrl.startsWith('http')
                ? (coverMirrors.get(it.coverUrl) ?? null)
                : null;
              track = await tx.track.create({
                data: {
                  slug,
                  title: cleanTitle,
                  artistName: canonicalArtist,
                  artistId: artistRow?.id ?? null,
                  coverUrl: mirroredItemCoverUrl ?? it.coverUrl ?? '/icon.svg',
                  streamUrl: it.streamUrl,
                  duration: it.duration,
                  qualityBitrate: 192,
                  source: it.source,
                  hasMeasuredStream: false,
                  searchText: buildTrackSearchText(cleanTitle, canonicalArtist),
                  searchFold: foldConsonants(`${cleanTitle} ${canonicalArtist}`),
                },
                select: { id: true },
              });
            }
          }
          if (!track) continue;
          if (seenTrackIds.has(track.id)) continue;
          seenTrackIds.add(track.id);
          await tx.playlistItem.create({
            data: { playlistId: createdPlaylist.id, trackId: track.id, position: count },
          });
          count += 1;
        }
        return { playlist: createdPlaylist, importedCount: count };
      }, { timeout: 60_000, maxWait: 10_000 });
      playlist = result.playlist;
      importedCount = result.importedCount;
    } catch (err) {
      console.warn(`[discover] user playlist import failed: ${why(err)}`);
      return reply.code(500).send({ error: 'ایمپورت پلی‌لیست ناموفق بود' });
    }

    // Pre-warm first 3 Spotify tracks in background so Play starts immediately
    if (sp) {
      const prewarmTargets = items.slice(0, 3);
      void Promise.allSettled(
        prewarmTargets.map(async (it) => {
          const q = `${it.artist} - ${it.title}`;
          const key = q.toLowerCase();
          if (ytSearchIdCache.has(key)) return;
          const resolved = await withYtSlot(req.ip, () => resolveSearchMediaWithYtdlp(`${q} official audio`), { waitMs: 0 }).catch(() => null);
          if (resolved && resolved !== 'rate-limited' && resolved.externalId && resolved.streamUrl) {
            cacheSet(ytSearchIdCache, key, resolved.externalId);
            cacheSet(ytStreamCache, resolved.externalId, { url: resolved.streamUrl, exp: Date.now() + 3 * 3600 * 1000 });
          }
        }),
      );
    }

    return { ok: true, playlist: { id: playlist.id, title: playlist.title }, importedCount };
  });

  /** Admin Broken Link Scanner — checks recent tracks for missing/broken cover or HTTP stream URLs. */
  app.get('/api/v1/admin/health/broken-links', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const recent = await prisma.track.findMany({
      where: { hiddenFromPublic: false },
      take: 40,
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, artistName: true, streamUrl: true, coverUrl: true },
    });
    const broken: Array<{ id: string; title: string; artistName: string; issue: string }> = [];
    const BAD_LINK_CONCURRENCY = 5;
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(BAD_LINK_CONCURRENCY, recent.length) }, async () => {
        while (cursor < recent.length) {
          const t = recent[cursor++]!;
          if (!t.streamUrl) {
            broken.push({ id: t.id, title: t.title, artistName: t.artistName, issue: 'بدون لینک پخش' });
            continue;
          }
          if (/^https?:\/\//i.test(t.streamUrl)) {
            const ok = await probeStream(t.streamUrl).catch(() => false);
            if (!ok) broken.push({ id: t.id, title: t.title, artistName: t.artistName, issue: 'لینک پخش خراب' });
          }
        }
      }),
    );
    return { checked: recent.length, broken };
  });

  /** HD Cover Enricher — fills missing coverUrl from iTunes Search API (600x600). */
  app.post('/api/v1/admin/health/enrich-covers', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const body = (req.body ?? {}) as { limit?: number } | null;
    const limit = Math.min(Math.max(Number(body?.limit) || 25, 1), 120);
    // Delegate to the shared job: it filters quarantined rows, rotates by
    // coverCheckedAt, mirrors every hit into our own storage and tries the
    // YouTube/og:image fallbacks before iTunes. Keeps `scanned`/`updated`.
    const r = await backfillCovers({ limit });
    return { scanned: r.scanned, updated: r.filled, missed: r.missed, bySource: r.bySource };
  });
}

/** Search Persian WordPress music sites (mytehranmusic, mifa-music, nex1music) by keyword/artist/genre. */
async function searchPersianWordpressSites(
  query: string,
  limit = 10,
): Promise<Array<{
  id: string;
  title: string;
  artist: string;
  duration: number;
  coverUrl?: string;
  streamUrl: string;
  source: string;
  bitrate: number;
}>> {
  const sites = [
    { key: 'TEHRANMUSIC', base: 'https://mytehranmusic.com' },
    { key: 'MIFAMUSIC', base: 'https://mifa-music.ir' },
    { key: 'NEX1MUSIC', base: 'https://nex1music.com' },
  ];
  const out: Array<{
    id: string;
    title: string;
    artist: string;
    duration: number;
    coverUrl?: string;
    streamUrl: string;
    source: string;
    bitrate: number;
  }> = [];

  await Promise.allSettled(
    sites.map(async (site) => {
      try {
        const res = await fetch(
          `${site.base}/wp-json/wp/v2/posts?search=${encodeURIComponent(query)}&per_page=6&_embed`,
          { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(7_000) },
        );
        if (!res.ok) return;
        const posts = (await res.json()) as Array<{
          id?: number;
          title?: { rendered?: string };
          content?: { rendered?: string };
          _embedded?: { 'wp:featuredmedia'?: Array<{ source_url?: string }> };
        }>;
        for (const p of posts) {
          const mp3s = extractMp3s(p.content?.rendered ?? '');
          const bestUrl = mp3s.find((u) => /320/i.test(u)) ?? mp3s[0];
          if (!bestUrl) continue;
          const rawTitle = (p.title?.rendered ?? '')
            .replace(/<[^>]+>/g, '')
            .replace(/دانلود آهنگ(\s+جدید)?/gi, '')
            .trim();
          const parts = rawTitle.split(/\s*[-–—|:]\s*/);
          const artist = parts.length > 1 ? parts[0]!.trim() : query;
          const title = parts.length > 1 ? parts.slice(1).join(' - ').trim() : rawTitle || query;
          out.push({
            id: `${site.key.toLowerCase()}-${p.id ?? Date.now()}`,
            title,
            artist,
            duration: 0,
            coverUrl: p._embedded?.['wp:featuredmedia']?.[0]?.source_url,
            streamUrl: bestUrl,
            source: site.key,
            bitrate: /320/i.test(bestUrl) ? 320 : 128,
          });
        }
      } catch {
        /* site unavailable or timed out */
      }
    }),
  );

  return out.slice(0, limit);
}
