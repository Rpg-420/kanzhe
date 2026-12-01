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
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { fetch as undiciFetch } from 'undici';
import type { FastifyInstance } from 'fastify';
import { SOURCES, extractMp3s, parseJioSaavnItem, parseDeezerItem, USER_AGENT, type ExternalStreamTrack } from '@jamiomusic/sourcer';
import { prisma } from './db';
import { ensureCachedAudio, serveCachedAudio } from './audio-cache';
import { slugify, probeStream, publicTrack } from './lib';
import { buildTrackSearchText } from './lib/search-core';
import { userFromRequest } from './auth';
import { requirePermission } from './acl';
import { resolveOrCreateArtist } from './lib/artist-match';
import { safeFetch } from './lib/safe-fetch';
import { fetchSyncedLyricsFromLrclib } from './lyrics-lrclib';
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
  return `/api/v1/discover/yt-search-stream?q=${encodeURIComponent(`${artist} - ${title}`.trim())}`;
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

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'JamioMusic/0.6 (+self-hosted)' } });
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  return (await res.json()) as T;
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
export async function searchAudius(query: string, limit = 20): Promise<ExternalStreamTrack[]> {
  const url = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit, 1), 40)}&app_name=JamioMusic`;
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
        streamUrl: `https://api.audius.co/v1/tracks/${encodeURIComponent(String(t.id))}/stream?app_name=JamioMusic`,
        coverUrl: t.artwork?.['480x480'] ?? t.artwork?.['1000x1000'] ?? t.artwork?.['150x150'],
        duration: Math.max(0, Math.round(Number(t.duration) || 0)),
        bitrate: 320,
        source: 'jiosaavn' as const,
      }));
  } catch {
    return [];
  }
}

/** Search Audius for full albums / playlists. */
export async function searchAudiusAlbums(query: string, limit = 15): Promise<DiscoveredAlbum[]> {
  const url = `https://api.audius.co/v1/playlists/search?query=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit, 1), 30)}&app_name=JamioMusic`;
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
): Promise<{ albumTitle?: string; artist?: string; coverUrl?: string; tracks: ExternalStreamTrack[] }> {
  if (source === 'AUDIUS') {
    const url = `https://api.audius.co/v1/playlists/${encodeURIComponent(albumId)}/tracks?app_name=JamioMusic`;
    const data = await getJson<{
      data?: Array<{
        id?: string;
        title?: string;
        duration?: number;
        artwork?: { '480x480'?: string; '150x150'?: string };
        user?: { name?: string };
      }>;
    }>(url);
    const tracks: ExternalStreamTrack[] = (data.data ?? [])
      .filter((t) => Boolean(t.id && t.title && (!t.duration || t.duration >= 45)))
      .map((t) => ({
        id: String(t.id),
        title: String(t.title ?? '').trim(),
        artist: t.user?.name?.trim() || 'Unknown Artist',
        streamUrl: `https://api.audius.co/v1/tracks/${encodeURIComponent(String(t.id))}/stream?app_name=JamioMusic`,
        coverUrl: t.artwork?.['480x480'] ?? t.artwork?.['150x150'],
        duration: Math.max(0, Math.round(Number(t.duration) || 0)),
        bitrate: 320,
        source: 'jiosaavn' as const,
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

function youTubeCoolingDown(): boolean {
  return Date.now() < ytDownUntil;
}

function noteYouTubeRefusal(): void {
  ytRefusals += 1;
  if (ytRefusals >= 2) ytDownUntil = Date.now() + YT_COOLDOWN_MS;
}

function noteYouTubeSuccess(): void {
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

export async function registerDiscoverRoutes(app: FastifyInstance) {
  app.get('/api/v1/discover/tracks', async (req, reply) => {
    const { limit } = (req.query ?? {}) as { limit?: string };
    try {
      return { items: await fetchDeezerChart(Number(limit) || 30) };
    } catch (err) {
      return reply.code(502).send({ error: 'دریافت چارت Deezer نشد', detail: (err as Error)?.message });
    }
  });

  app.get('/api/v1/discover/podcasts', async (req, reply) => {
    const { q, limit } = (req.query ?? {}) as { q?: string; limit?: string };
    if (!q?.trim()) return reply.code(400).send({ error: 'پارامتر q لازم است' });
    try {
      return { items: await searchItunesPodcasts(q.trim(), Number(limit) || 20) };
    } catch (err) {
      return reply.code(502).send({ error: 'جستوجوی iTunes نشد', detail: (err as Error)?.message });
    }
  });

  /** Search external providers (JioSaavn / Deezer) for keyless streams and discovery. */
  app.get('/api/v1/discover/search', async (req, reply) => {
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
        const yt = await searchYtdlp(`${term} audio`, count);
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
      return reply.code(502).send({ error: 'جستجوی خارجی ناموفق بود', detail: (err as Error)?.message });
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

    const existing = await prisma.track.findUnique({
      where: { title_artistName: { title, artistName: artist } },
    });
    if (existing) {
      return { ok: true, existing: true, track: publicTrack(existing) };
    }

    // Archive-first invariant: a direct URL is probed before it is stored. A
    // resolver URL cannot be probed here (it resolves at play time), so those
    // rows are stored unmeasured and the stream-health patrol verifies them.
    if (!previewOnly) {
      const isLive = await probeStream(streamUrl).catch(() => false);
      if (!isLive) {
        return reply.code(422).send({ error: 'استریم پروب نشد — چیزی ذخیره نشد' });
      }
    }

    const a = await resolveOrCreateArtist(artist);
    if (!a) return reply.code(500).send({ error: 'خطا در ثبت آرتیست' });

    const isDeezer = requestedSource === 'DEEZER';
    const prefix = isDeezer ? 'deezer' : 'saavn';
    const baseSlug = slugify(`${artist}-${title}`, prefix);
    const coverUrl = typeof body.coverUrl === 'string' && body.coverUrl.startsWith('http') ? body.coverUrl : '/icon.svg';
    const duration = Math.max(0, Math.round(Number(body.duration) || 0));
    const qualityBitrate = Number(body.bitrate) || (isDeezer ? 128 : 320);
    const searchText = buildTrackSearchText(title, artist);
    const candidateSourceId = typeof body.id === 'string' && body.id.trim()
      ? `${prefix}-${body.id.trim()}`
      : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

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
        streamUrl: finalStreamUrl,
        duration,
        qualityBitrate,
        source: requestedSource === 'DEEZER' ? 'DEEZER' : requestedSource === 'AUDIUS' ? 'AUDIUS' : 'JIOSAAVN',
        sourceId: candidateSourceId,
        hasMeasuredStream: !previewOnly,
        syncedLyrics: lrc?.syncedLyrics ?? lrc?.plainLyrics ?? null,
        searchText,
      },
    });

    return { ok: true, track: publicTrack(track) };
  });

  /** Search external providers for full albums. */
  app.get('/api/v1/discover/albums', async (req, reply) => {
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
  app.get('/api/v1/discover/albums/:source/:id', async (req, reply) => {
    const { source, id } = req.params as { source: string; id: string };
    const norm = source.trim().toUpperCase();
    if (norm !== 'JIOSAAVN' && norm !== 'DEEZER' && norm !== 'AUDIUS') {
      return reply.code(400).send({ error: 'منبع آلبوم باید audius، jiosaavn یا deezer باشد' });
    }
    try {
      return await fetchAlbumTracks(id, norm);
    } catch (err) {
      return reply.code(502).send({ error: 'دریافت ترک‌های آلبوم ناموفق بود', detail: (err as Error)?.message });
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
      tracks: Array<{ id: string; title: string; artist: string; album?: string; genre?: string; streamUrl: string; coverUrl?: string; duration: number; bitrate?: number; ytdlpVerified?: boolean }>;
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
          streamUrl: `/api/v1/discover/yt-search-stream?q=${encodeURIComponent(`${t.artist} - ${t.title}`)}`,
          coverUrl: t.coverUrl ?? meta.coverUrl,
          duration: t.duration || 0,
          bitrate: 192,
          ytdlpVerified: true,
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
      return reply.code(502).send({ error: 'دریافت آلبوم ناموفق بود', detail: (err as Error)?.message });
    }

    let imported = 0;
    let skipped = 0;
    let failed = 0;
    const savedTracks = [];

    for (const item of fetched.tracks) {
      const title = item.title.trim();
      const artist = item.artist.trim();
      if (!title || !artist || !item.streamUrl) {
        failed += 1;
        continue;
      }
      // Same rule as /discover/import: a provider that only ships clips still
      // contributes its metadata, and we resolve full audio ourselves. Skipping
      // these made every Deezer/Apple album import as "0 saved".
      const previewOnly = PREVIEW_ONLY_SOURCES.has(norm) || isPreviewDemoUrl(item.streamUrl, item.duration);
      const albumStreamUrl = previewOnly ? resolverStreamUrl(artist, title) : item.streamUrl;

      const artistRow = await resolveOrCreateArtist(artist);
      if (!artistRow) { failed += 1; continue; }

      const existing = await prisma.track.findUnique({
        where: { title_artistName: { title, artistName: artistRow.name } },
      });
      if (existing) { skipped += 1; savedTracks.push(publicTrack(existing)); continue; }

      if (!previewOnly && !('ytdlpVerified' in item && item.ytdlpVerified)) {
        const isLive = await probeStream(item.streamUrl).catch(() => false);
        if (!isLive) { failed += 1; continue; }
      }

      const prefix = norm === 'DEEZER' ? 'deezer' : norm === 'SPOTIFY' ? 'spalb' : 'saavn';
      const candidateSourceId = `${prefix}-${item.id}`;
      const bySourceId = await prisma.track.findUnique({ where: { sourceId: candidateSourceId } });
      if (bySourceId) { skipped += 1; savedTracks.push(publicTrack(bySourceId)); continue; }

      const created = await prisma.track.create({
        data: {
          slug: `${slugify(`${artistRow.name}-${title}`, prefix)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          title,
          artistName: artistRow.name,
          artistId: artistRow.id,
          albumTitle: fetched.albumTitle ?? item.album ?? null,
          genre: ('genre' in item ? item.genre : undefined) ?? null,
          coverUrl: item.coverUrl || fetched.coverUrl || '/icon.svg',
          streamUrl: albumStreamUrl,
          duration: Math.max(0, Math.round(Number(item.duration) || 0)),
          qualityBitrate: Number(item.bitrate) || (norm === 'DEEZER' ? 128 : 320),
          source: norm,
          sourceId: candidateSourceId,
          hasMeasuredStream: !previewOnly,
          searchText: buildTrackSearchText(title, artistRow.name),
        },
      });
      imported += 1;
      savedTracks.push(publicTrack(created));
      void fetchSyncedLyricsFromLrclib(artistRow.name, title)
        .then((lrc) => {
          const text = lrc?.syncedLyrics ?? lrc?.plainLyrics ?? null;
          if (text) return prisma.track.update({ where: { id: created.id }, data: { syncedLyrics: text } });
          return null;
        })
        .catch(() => null);
    }

    await generateSmartCatalogPlaylists().catch(() => []);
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

    const [audiusAlbums, saavnAlbums, audiusSongs, saavnSongs] = await Promise.all([
      searchAudiusAlbums(query, albumLimit),
      searchJioSaavnAlbums(query, albumLimit),
      searchAudius(query, songLimit),
      searchJioSaavn(query, songLimit),
    ]);

    const albumTracks: ExternalStreamTrack[] = [];
    for (const alb of [...audiusAlbums, ...saavnAlbums].slice(0, albumLimit)) {
      try {
        const fetched = await fetchAlbumTracks(alb.id, alb.source);
        for (const t of fetched.tracks) {
          albumTracks.push({ ...t, album: fetched.albumTitle ?? alb.title });
        }
      } catch { /* skip failing album */ }
    }

    const candidates = [...albumTracks, ...audiusSongs, ...saavnSongs];
    let imported = 0;
    let skipped = 0;
    for (const item of candidates) {
      const title = item.title.trim();
      if (!title || !item.streamUrl || isPreviewDemoUrl(item.streamUrl, item.duration)) continue;

      const existing = await prisma.track.findUnique({
        where: { title_artistName: { title, artistName: canonicalArtist.name } },
      });
      if (existing) { skipped += 1; continue; }

      const isLive = await probeStream(item.streamUrl).catch(() => false);
      if (!isLive) continue;

      const srcUpper = String(item.source ?? '').toUpperCase();
      const prefix = srcUpper === 'DEEZER' ? 'deezer' : 'saavn';
      const candidateSourceId = `${prefix}-${item.id}`;
      const bySourceId = await prisma.track.findUnique({ where: { sourceId: candidateSourceId } });
      if (bySourceId) { skipped += 1; continue; }

      await prisma.track.create({
        data: {
          slug: `${slugify(`${canonicalArtist.name}-${title}`, prefix)}-${Date.now().toString(36)}`,
          title,
          artistName: canonicalArtist.name,
          artistId: canonicalArtist.id,
          albumTitle: item.album ?? null,
          coverUrl: item.coverUrl || '/icon.svg',
          streamUrl: item.streamUrl,
          duration: Math.max(0, Math.round(Number(item.duration) || 0)),
          qualityBitrate: Number(item.bitrate) || (srcUpper === 'DEEZER' ? 128 : 320),
          source: srcUpper === 'DEEZER' ? 'DEEZER' : 'JIOSAAVN',
          sourceId: candidateSourceId,
          hasMeasuredStream: true,
          searchText: buildTrackSearchText(title, canonicalArtist.name),
        },
      });
      imported += 1;
    }

    const playlists = await generateSmartCatalogPlaylists().catch(() => []);
    return { ok: true, artist: canonicalArtist, imported, skipped, smartPlaylists: playlists.length };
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
      listed = await listChannelOrPlaylistWithYtdlp(rawUrl, Math.min(Math.max(Number(body?.limit) || 50, 1), 150));
    } catch (err) {
      if (err instanceof InvalidMediaUrlError) return reply.code(400).send({ error: err.message });
      if (err instanceof YtdlpUnavailableError) return reply.code(503).send({ error: 'yt-dlp روی سرور نصب نیست' });
      return reply.code(502).send({ error: (err as Error)?.message ?? 'خطا در خواندن کانال' });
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

        const candidateSourceId = `yt-${entry.id}`;
        const bySourceId = await prisma.track.findUnique({ where: { sourceId: candidateSourceId } });
        if (bySourceId) { skipped += 1; continue; }

        await prisma.track.create({
          data: {
            slug: `${slugify(`${artistRow.name}-${title}`, 'yt')}-${Date.now().toString(36)}`,
            title,
            artistName: artistRow.name,
            artistId: artistRow.id,
            albumTitle: listed.channelTitle ?? null,
            coverUrl: entry.coverUrl ?? '/icon.svg',
            streamUrl: `/api/v1/discover/yt-stream/${encodeURIComponent(entry.id)}`,
            duration: entry.duration ?? 0,
            qualityBitrate: 192,
            source: 'YOUTUBE',
            sourceId: candidateSourceId,
            hasMeasuredStream: true,
            searchText: buildTrackSearchText(title, artistRow.name),
          },
        });
        imported += 1;
      } catch {
        failed += 1;
      }
    }

    const playlists = await generateSmartCatalogPlaylists().catch(() => []);
    return {
      ok: true,
      channel: listed.channelTitle,
      found: listed.entries.length,
      imported,
      skipped,
      failed,
      smartPlaylists: playlists.length,
    };
  });

  /** Backfill missing synced/plain lyrics via LRCLIB for existing archive tracks. */
  app.post('/api/v1/admin/lyrics/backfill', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const body = (req.body ?? {}) as { limit?: number } | null;
    const take = Math.min(Math.max(Number(body?.limit) || 20, 1), 50);
    const missing = await prisma.track.findMany({
      where: { syncedLyrics: null },
      select: { id: true, title: true, artistName: true },
      orderBy: { createdAt: 'desc' },
      take,
    });
    let updated = 0;
    for (const t of missing) {
      const lrc = await fetchSyncedLyricsFromLrclib(t.artistName, t.title).catch(() => null);
      const text = lrc?.syncedLyrics ?? lrc?.plainLyrics ?? null;
      if (text) {
        await prisma.track.update({ where: { id: t.id }, data: { syncedLyrics: text } }).catch(() => null);
        updated += 1;
      }
    }
    return { ok: true, scanned: missing.length, updated };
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

  /**
   * Preview-First Multi-Source Crawler (`artist`, `genre`, `channel`, `spotify`, `telegram`, `search`).
   * Scans sources in parallel and checks existing DB duplicates WITHOUT importing anything.
   */
  app.post('/api/v1/discover/preview', async (req, reply) => {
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
    };
    const mode = body.mode ?? 'artist';
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query) return reply.code(400).send({ error: 'عبارت جستجو یا لینک الزامی است' });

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
          const tgHits = await searchTelegramPresets(query, Math.min(limit, 20));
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
        const listed = await listChannelOrPlaylistWithYtdlp(query, limit);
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
        const listed = await listChannelOrPlaylistWithYtdlp(query, limit);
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
        const searchTerm = mode === 'genre' ? `${query} music` : query;
        const tasks: Array<Promise<void>> = [];

        if (activeSources.has('audius')) {
          sourcesChecked.push('AUDIUS');
          tasks.push((async () => {
            const [albs, trks] = await Promise.all([
              searchAudiusAlbums(query, Math.min(limit, 12)).catch(() => []),
              searchAudius(query, limit).catch(() => []),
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
              searchJioSaavnAlbums(query, Math.min(limit, 10)).catch(() => []),
              searchJioSaavn(query, limit).catch(() => []),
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
            const yt = await searchYtdlp(`${searchTerm} official audio`, Math.min(limit, 18)).catch(() => []);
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
            const meta = await searchDiscographyMetadata(query, Math.min(limit, 25)).catch(() => ({ albums: [], tracks: [] }));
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
            const wpHits = await searchPersianWordpressSites(query, Math.min(limit, 12)).catch(() => []);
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
            const tgHits = await searchTelegramPresets(query, Math.min(limit, 10)).catch(() => []);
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

        await Promise.allSettled(tasks);
      }
    } catch (err) {
      if (err instanceof YtdlpUnavailableError) {
        return reply.code(503).send({ error: 'yt-dlp روی سرور نصب نیست' });
      }
      return reply.code(502).send({ error: (err as Error)?.message ?? 'خطا در اسکن خزنده‌ها' });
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
      const existingRows = await prisma.track.findMany({
        where: {
          OR: dedupedTracks.slice(0, 100).map((t) => ({
            title: { equals: t.title.trim(), mode: 'insensitive' as const },
          })),
        },
        select: { title: true, artistName: true },
      });
      const existingSet = new Set(
        existingRows.map((r) => `${r.title.trim().toLowerCase()}::${r.artistName.trim().toLowerCase()}`),
      );
      for (const t of dedupedTracks) {
        const k = `${t.title.trim().toLowerCase()}::${t.artist.trim().toLowerCase()}`;
        if (existingSet.has(k)) t.alreadyExists = true;
      }
    }

    const alreadyInCatalog = dedupedTracks.filter((t) => t.alreadyExists).length;
    return {
      ok: true,
      mode,
      query,
      notice,
      summary: {
        totalTracks: dedupedTracks.length,
        totalAlbums: albums.length,
        alreadyInCatalog,
        newTracksCount: dedupedTracks.length - alreadyInCatalog,
        sourcesChecked,
      },
      albums,
      tracks: dedupedTracks,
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
      let ytdlpVerified = false;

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
        ytdlpVerified = true;
      } else if (!streamUrl && item.resolveUrl?.startsWith('ytsearch1:')) {
        const q = item.resolveUrl.slice('ytsearch1:'.length).trim();
        streamUrl = `/api/v1/discover/yt-search-stream?q=${encodeURIComponent(q)}`;
        sourceNorm = 'YOUTUBE';
        ytdlpVerified = true;
      } else if (!streamUrl && item.resolveUrl) {
        try {
          const resolved = await resolveMediaWithYtdlp(item.resolveUrl);
          streamUrl = resolved.streamUrl;
          if (!coverUrl && resolved.coverUrl) coverUrl = resolved.coverUrl;
          if (!duration && resolved.duration) duration = resolved.duration;
          sourceNorm = resolved.source;
          ytdlpVerified = true;
        } catch {
          failed += 1;
          return;
        }
      } else if (!streamUrl && sourceNorm === 'SPOTIFY') {
        streamUrl = `/api/v1/discover/yt-search-stream?q=${encodeURIComponent(`${artist} - ${title}`)}`;
        ytdlpVerified = true;
      }

      if (!streamUrl || isPreviewDemoUrl(streamUrl, duration)) {
        failed += 1;
        return;
      }

      // yt-dlp already verified live stream extraction; googlevideo CDN URLs can 403 on generic Mozilla/5.0 Range probes
      if (!ytdlpVerified) {
        const isLive = await probeStream(streamUrl).catch(() => false);
        if (!isLive) {
          failed += 1;
          return;
        }
      }

      const artistRow = preArtist ?? (await resolveOrCreateArtist(artist));
      if (!artistRow) {
        failed += 1;
        return;
      }

      const prefix = sourceNorm.toLowerCase().slice(0, 6) || 'crawl';
      const candidateSourceId = `${prefix}-${item.id ?? Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const bySourceId = await prisma.track.findUnique({ where: { sourceId: candidateSourceId } });
      if (bySourceId) {
        skipped += 1;
        return;
      }

      // Store permanent zero-disk proxy URL for YouTube tracks so they never expire or 403 on mobile
      const ytVideoId = sourceNorm === 'YOUTUBE'
        ? (item.resolveUrl?.match(/[?&]v=([A-Za-z0-9_-]+)/)?.[1] ?? item.id?.replace(/^yt-/, ''))
        : undefined;
      const finalStreamUrl = ytVideoId ? `/api/v1/discover/yt-stream/${ytVideoId}` : streamUrl;

      try {
        const created = await prisma.track.create({
          data: {
            slug: `${slugify(`${artistRow.name}-${title}`, prefix)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            title,
            artistName: artistRow.name,
            artistId: artistRow.id,
            albumTitle: item.album?.trim() || null,
            genre: item.genre?.trim() || body.defaultGenre?.trim() || null,
            coverUrl: coverUrl || '/icon.svg',
            streamUrl: finalStreamUrl,
            duration,
            qualityBitrate: Number(item.bitrate) || 192,
            source: sourceNorm,
            sourceId: candidateSourceId,
            hasMeasuredStream: true,
            searchText: buildTrackSearchText(title, artistRow.name),
          },
        });
        imported += 1;
        // Auto-fetch synced lyrics from LRCLIB in background without slowing batch import
        void fetchSyncedLyricsFromLrclib(artistRow.name, title)
          .then((lrc) => {
            const text = lrc?.syncedLyrics ?? lrc?.plainLyrics ?? null;
            if (text) return prisma.track.update({ where: { id: created.id }, data: { syncedLyrics: text } });
            return null;
          })
          .catch(() => null);
      } catch {
        skipped += 1;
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

    const playlists = await generateSmartCatalogPlaylists().catch(() => []);
    return {
      ok: true,
      imported,
      skipped,
      failed,
      smartPlaylists: playlists.length,
    };
  });

  // ── Zero-Disk Live YouTube Audio Stream Proxy (no files saved on hard drive) ─
  // Both caches are keyed by something a caller controls (a video id or a free
  // search string) and were previously unbounded, so an anonymous client could
  // grow them without limit. They are bounded now, and the expensive resolve is
  // rate-limited per address: this is the most costly thing an unauthenticated
  // request can ask for (it spawns yt-dlp).
  const ytStreamCache = new Map<string, { url: string; exp: number }>();
  const ytSearchIdCache = new Map<string, string>();
  const YT_CACHE_MAX = 500;
  const YT_MAX_INFLIGHT_PER_IP = 4;
  const ytInflight = new Map<string, number>();

  /** Insert with FIFO eviction — Map keeps insertion order, so the first key is oldest. */
  function cacheSet<T>(cache: Map<string, T>, key: string, value: T): void {
    if (!cache.has(key) && cache.size >= YT_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, value);
  }

  function claimYtSlot(ip: string): boolean {
    const current = ytInflight.get(ip) ?? 0;
    if (current >= YT_MAX_INFLIGHT_PER_IP) return false;
    ytInflight.set(ip, current + 1);
    return true;
  }

  function releaseYtSlot(ip: string): void {
    const current = ytInflight.get(ip) ?? 0;
    if (current <= 1) ytInflight.delete(ip);
    else ytInflight.set(ip, current - 1);
  }

  /**
   * Some sources only offer HLS (`application/vnd.apple.mpegurl`), which a web
   * <audio> element cannot play at all and which the mobile build may refuse.
   * Either output is one plain byte stream, which is the point of the zero-disk
   * proxy:
   *   - MP3 transcode (default). Verified to play in every client tried,
   *     including expo-av on Android, so it is the safe default.
   *   - Fragmented MP4 with `-c:a copy` (JAMIO_STREAM_FORMAT=fmp4): half the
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
    const configured = process.env.JAMIO_STREAM_BITRATE?.trim() || '';
    const bitrate = /^\d{2,3}k$/.test(configured) ? configured : '192k';
    const cached = await ensureCachedAudio(url, url, ['-c:a', 'mp3', '-b:a', bitrate, '-f', 'mp3']).catch(() => null);
    if (cached && await serveCachedAudio(cached, req, reply)) return true;
    return pipeThroughFfmpeg(url, reply, ['-c:a', 'mp3', '-b:a', bitrate, '-f', 'mp3', '-'], 'audio/mpeg');
  }

  /** Answer with the first bytes ffmpeg produces; false when it produces none. */
  function pipeThroughFfmpeg(url: string, reply: any, outArgs: string[], contentType: string): Promise<boolean> {
    const bin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
    return new Promise((resolve) => {
      const child = spawn(
        bin,
        ['-hide_banner', '-loglevel', 'error', '-i', url, '-vn', ...outArgs],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      );
      let answered = false;
      const giveUp = () => { if (!answered) { answered = true; resolve(false); } };
      child.once('error', giveUp);
      // Wait for the first byte WITHOUT consuming it, then hand the stream to
      // Fastify. `once('data')` + `pipe()` swallows that first chunk (it silently
      // dropped the fMP4 init segment, making the stream undecodable), and
      // pause() before a data listener deadlocks because pause() is explicit —
      // 'readable' fires with data buffered and consumes nothing.
      const out = new PassThrough();
      child.stdout.pipe(out);
      out.once('readable', () => {
        answered = true;
        reply.code(200);
        reply.header('content-type', contentType);
        reply.header('accept-ranges', 'none');
        void reply.send(out);
        resolve(true);
      });
      child.once('close', giveUp);
      // The listener went away: stop paying for the transcode.
      reply.raw?.once?.('close', () => { try { child.kill('SIGKILL'); } catch { /* already gone */ } });
    });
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

  /** Copy an upstream audio response to the client, preserving range headers. */
  async function serveUpstream(url: string, req: { headers: Record<string, unknown> }, userAgent: string, reply: any): Promise<boolean> {
    const upstream = await undiciFetch(url, {
      headers: {
        ...(typeof req.headers.range === 'string' ? { Range: req.headers.range } : {}),
        'User-Agent': userAgent,
      },
    }).catch(() => null);
    if (!upstream || (!upstream.ok && upstream.status !== 206)) return false;
    const type = upstream.headers.get('content-type') ?? '';
    if (/mpegurl|m3u8/i.test(type)) {
      // The manifest is useless to the client; ffmpeg re-reads it itself.
      try { await upstream.body?.cancel(); } catch { /* ignore */ }
      return streamAudioViaFfmpeg(url, req, reply);
    }
    reply.code(upstream.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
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
  async function serveFallback(query: string, key: string, req: { headers: Record<string, unknown> }, reply: any): Promise<boolean> {
    const [scFirst, persianHits, saavnRes] = await Promise.all([
      resolveSearchMediaWithYtdlp(query, 'scsearch1').catch(() => null),
      searchPersianWordpressSites(query, 2).catch(() => []),
      searchJioSaavnRaw(query),
    ]);
    // "artist - title" on SoundCloud often matches only DRM-protected or 30-second
    // preview uploads, which the resolver refuses. The bare title usually has a
    // full upload, and a retry is far cheaper than a 404 the user hears as silence.
    let scResolved = scFirst;
    if (!scResolved) {
      const bare = query.split(' - ').slice(1).join(' - ').trim();
      if (bare && bare !== query) {
        scResolved = await resolveSearchMediaWithYtdlp(bare, 'scsearch1').catch(() => null);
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
  ): Promise<boolean> {
    const now = Date.now();
    let cached = ytStreamCache.get(cleanId);
    if (!cached || cached.exp < now) {
      try {
        const resolved = await resolveMediaWithYtdlp(`https://www.youtube.com/watch?v=${cleanId}`);
        cached = { url: resolved.streamUrl, exp: now + 3 * 3600 * 1000 };
        cacheSet(ytStreamCache, cleanId, cached);
      } catch {
        return false;
      }
    }

    const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const upstream = await undiciFetch(cached.url, {
      headers: {
        ...(range ? { Range: range } : {}),
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      },
    }).catch(() => null);
    if (!upstream || (!upstream.ok && upstream.status !== 206)) {
      ytStreamCache.delete(cleanId);
      return false;
    }

    reply.code(upstream.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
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
    if (!claimYtSlot(req.ip)) return reply.code(429).send({ error: 'درخواست‌های استریم بیش از حد مجاز است.' });
    try {
      const served = await proxyYouTubeVideoStream(cleanId, req as unknown as { headers: Record<string, unknown> }, reply);
      if (!served) return reply.code(502).send({ error: 'استریم این ویدیو در دسترس نیست (محدودیت یوتیوب یا منبع).' });
      return reply;
    } finally {
      releaseYtSlot(req.ip);
    }
  });

  app.get('/api/v1/discover/yt-search-stream', async (req, reply) => {
    const { q } = (req.query ?? {}) as { q?: string };
    const query = typeof q === 'string' ? q.trim() : '';
    if (!query) return reply.code(400).send({ error: 'missing q' });
    if (!claimYtSlot(req.ip)) return reply.code(429).send({ error: 'درخواست‌های استریم بیش از حد مجاز است.' });
    try {

    const key = query.toLowerCase();
    const nowMs = Date.now();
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

    let videoId = ytSearchIdCache.get(key);
    const attemptedYouTube = !videoId && !youTubeCoolingDown();
    if (attemptedYouTube) {
      // 1. Try YouTube single-pass ytsearch1
      const ytResolved = await resolveSearchMediaWithYtdlp(`${query} official audio`, 'ytsearch1').catch(() => null);
      if (ytResolved?.externalId && ytResolved.streamUrl) {
        videoId = ytResolved.externalId;
        cacheSet(ytSearchIdCache, key, videoId);
        cacheSet(ytStreamCache, videoId, { url: ytResolved.streamUrl, exp: Date.now() + 3 * 3600 * 1000 });
      }
    }

    // 2. YouTube resolves an id much more often than it hands over the audio: on
    // a flagged network the search succeeds and the stream is refused ("confirm
    // you're not a bot"). A failed proxy therefore falls through to the other
    // sources instead of ending the request with a 502 — SoundCloud had this
    // exact track while the YouTube path was blocked.
    if (videoId) {
      if (await proxyYouTubeVideoStream(videoId, req as unknown as { headers: Record<string, unknown> }, reply)) {
        noteYouTubeSuccess();
        return reply;
      }
      // It resolved an id and then refused the bytes: that is the bot wall, not a
      // one-off, and the next request should not pay for it again.
      noteYouTubeRefusal();
    } else if (attemptedYouTube) {
      // The search itself found nothing usable. On a flagged network that is the
      // same wall one step earlier — the search is what costs the 10-20 s.
      noteYouTubeRefusal();
    }
    if (await serveFallback(query, key, req as unknown as { headers: Record<string, unknown> }, reply)) return reply;
    return reply.code(404).send({ error: 'استریم یافت نشد' });
    } finally {
      releaseYtSlot(req.ip);
    }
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
          streamUrl: `/api/v1/discover/yt-search-stream?q=${encodeURIComponent(`${t.artist} - ${t.title}`)}`,
          source: 'SPOTIFY',
        });
      }
    } else if (/^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|soundcloud\.com)\//i.test(url)) {
      const listed = await listChannelOrPlaylistWithYtdlp(url, 100);
      if (!resolvedTitle) resolvedTitle = listed.channelTitle || 'پلی‌لیست واردشده';
      for (const e of listed.entries) {
        if (!e.id) continue;
        items.push({
          title: e.title ?? 'Untitled',
          artist: e.artist ?? 'Unknown Artist',
          duration: e.duration ?? 0,
          coverUrl: e.coverUrl,
          streamUrl: `/api/v1/discover/yt-stream/${encodeURIComponent(e.id)}`,
          source: 'YOUTUBE',
        });
      }
    } else {
      return reply.code(400).send({ error: 'فقط لینک Spotify، YouTube یا SoundCloud پشتیبانی می‌شود' });
    }

    if (items.length === 0) {
      return reply.code(422).send({ error: 'هیچ قطعه قابل پخشی از این لینک استخراج نشد' });
    }

    const playlist = await prisma.playlist.create({
      data: {
        ownerId: user.id,
        title: resolvedTitle.slice(0, 80),
        description: `واردشده از لینک (${items.length} قطعه)`,
      },
    });

    let importedCount = 0;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i]!;
      let track = await prisma.track.findFirst({
        where: {
          title: { equals: it.title, mode: 'insensitive' },
          artistName: { equals: it.artist, mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (!track) {
        const artistRow = await resolveOrCreateArtist(it.artist);
        const baseSlug = slugify(`${it.artist}-${it.title}`) || `import-${Date.now()}`;
        const slug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;
        track = await prisma.track.create({
          data: {
            slug,
            title: it.title.slice(0, 120),
            artistName: it.artist.slice(0, 120),
            artistId: artistRow?.id ?? null,
            coverUrl: it.coverUrl ?? '',
            streamUrl: it.streamUrl,
            duration: it.duration,
            qualityBitrate: 192,
            source: it.source,
            // Nothing here was probed: the URL is a search query that resolves at
            // play time. Marking it measured (as this used to) hid unplayable
            // rows from the stream-health patrol, which is the one thing that
            // fixes them. Unmeasured puts them in its queue.
            hasMeasuredStream: false,
            searchText: buildTrackSearchText(it.title, artistRow?.name ?? it.artist),
          },
          select: { id: true },
        });
      }
      await prisma.playlistItem.create({
        data: { playlistId: playlist.id, trackId: track.id, position: i },
      });
      importedCount += 1;
    }

    // Pre-warm first 3 Spotify tracks in background so Play starts immediately
    if (sp) {
      const prewarmTargets = items.slice(0, 3);
      void Promise.allSettled(
        prewarmTargets.map(async (it) => {
          const q = `${it.artist} - ${it.title}`;
          const key = q.toLowerCase();
          if (ytSearchIdCache.has(key)) return;
          const resolved = await resolveSearchMediaWithYtdlp(`${q} official audio`).catch(() => null);
          if (resolved?.externalId && resolved.streamUrl) {
            ytSearchIdCache.set(key, resolved.externalId);
            ytStreamCache.set(resolved.externalId, { url: resolved.streamUrl, exp: Date.now() + 3 * 3600 * 1000 });
          }
        }),
      );
    }

    return { ok: true, playlist: { id: playlist.id, title: playlist.title }, importedCount };
  });

  /** Admin Broken Link Scanner — checks recent tracks for missing/broken cover or HTTP stream URLs. */
  app.get('/api/v1/admin/health/broken-links', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const recent = await prisma.track.findMany({
      take: 40,
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, artistName: true, streamUrl: true, coverUrl: true },
    });
    const broken: Array<{ id: string; title: string; artistName: string; issue: string }> = [];
    for (const t of recent) {
      if (!t.streamUrl) {
        broken.push({ id: t.id, title: t.title, artistName: t.artistName, issue: 'بدون لینک پخش' });
        continue;
      }
      if (/^https?:\/\//i.test(t.streamUrl)) {
        const ok = await probeStream(t.streamUrl).catch(() => false);
        if (!ok) broken.push({ id: t.id, title: t.title, artistName: t.artistName, issue: 'لینک پخش خراب' });
      }
    }
    return { checked: recent.length, broken };
  });

  /** HD Cover Enricher — fills missing coverUrl from iTunes Search API (600x600). */
  app.post('/api/v1/admin/health/enrich-covers', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'write'))) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const missing = await prisma.track.findMany({
      where: { coverUrl: '' },
      take: 25,
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, artistName: true },
    });
    let updated = 0;
    for (const t of missing) {
      const term = encodeURIComponent(`${t.artistName} ${t.title}`);
      const r = await undiciFetch(`https://itunes.apple.com/search?term=${term}&entity=song&limit=1`).catch(() => null);
      if (!r?.ok) continue;
      const d = (await r.json().catch(() => null)) as { results?: Array<{ artworkUrl100?: string }> } | null;
      const art = d?.results?.[0]?.artworkUrl100?.replace('100x100bb', '600x600bb');
      if (art) {
        await prisma.track.update({ where: { id: t.id }, data: { coverUrl: art } }).catch(() => undefined);
        updated += 1;
      }
    }
    return { scanned: missing.length, updated };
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
