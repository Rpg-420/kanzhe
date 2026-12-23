/**
 * Headless Media Resolver (`yt-dlp` worker) for YouTube & SoundCloud URLs.
 *
 * Uses `execFile` (never a shell) and validates target hosts strictly against
 * a public media-host allow-list before invoking `yt-dlp`. When the `yt-dlp`
 * binary is unavailable on the host, throws `YtdlpUnavailableError` (mapped to
 * 503) instead of guessing or fabricating streams.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function ytdlpProxyArgs(): string[] {
  const proxy = process.env.YTDLP_PROXY?.trim();
  return proxy ? ['--proxy', proxy] : [];
}

function resolveYtdlpBinary(): string {
  const envBin = process.env.YTDLP_PATH?.trim();
  if (envBin) return envBin;
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const wingetLink = path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe');
    if (fs.existsSync(wingetLink)) return wingetLink;
  }
  return 'yt-dlp';
}

const ALLOWED_MEDIA_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
]);

export class YtdlpUnavailableError extends Error {
  constructor(message = 'yt-dlp binary not found') {
    super(message);
    this.name = 'YtdlpUnavailableError';
  }
}

export class InvalidMediaUrlError extends Error {
  constructor(message = 'آدرس مدیا نامعتبر یا غیرمجاز است') {
    super(message);
    this.name = 'InvalidMediaUrlError';
  }
}

export interface ResolvedExternalMedia {
  title: string;
  artist: string;
  duration: number;
  streamUrl: string;
  coverUrl?: string;
  source: 'YOUTUBE' | 'SOUNDCLOUD';
  externalId: string;
}

/** Validate that a URL is HTTPS/HTTP and points to an allowed media host. */
export function validateMediaUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new InvalidMediaUrlError('فرمت URL معتبر نیست.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new InvalidMediaUrlError('فقط پروتکل http/https مجاز است.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_MEDIA_HOSTS.has(host)) {
    throw new InvalidMediaUrlError('فقط لینک‌های YouTube، YouTube Music و SoundCloud پشتیبانی می‌شوند.');
  }
  return parsed;
}

export function parseYtdlpJson(rawJson: string, originalUrl: URL): ResolvedExternalMedia {
  const data = JSON.parse(rawJson) as {
    id?: string;
    title?: string;
    uploader?: string;
    artist?: string;
    channel?: string;
    duration?: number;
    url?: string;
    thumbnail?: string;
  };

  const streamUrl = typeof data.url === 'string' ? data.url.trim() : '';
  if (!streamUrl.startsWith('http')) {
    throw new Error('yt-dlp did not return a direct audio stream URL');
  }

  const host = originalUrl.hostname.toLowerCase();
  const source: 'YOUTUBE' | 'SOUNDCLOUD' = host.includes('soundcloud.com') ? 'SOUNDCLOUD' : 'YOUTUBE';

  const title = (data.title ?? '').trim() || 'Unknown Track';
  const artist = (data.artist ?? data.uploader ?? data.channel ?? '').trim() || 'Unknown Artist';
  const duration = Math.max(0, Math.round(Number(data.duration) || 0));

  return {
    title,
    artist,
    duration,
    streamUrl,
    coverUrl: typeof data.thumbnail === 'string' && data.thumbnail.startsWith('http') ? data.thumbnail : undefined,
    source,
    externalId: String(data.id ?? Date.now()),
  };
}

export async function resolveMediaWithYtdlp(rawUrl: string): Promise<ResolvedExternalMedia> {
  const url = validateMediaUrl(rawUrl);
  const bin = resolveYtdlpBinary();

  try {
    const { stdout } = await execFileAsync(
      bin,
      [...ytdlpProxyArgs(), '--dump-json', '--no-playlist', '--no-warnings', '--js-runtimes', 'node', '--socket-timeout', '15', '-f', 'bestaudio[ext=m4a]/bestaudio', url.toString()],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
    );
    return parseYtdlpJson(stdout, url);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      throw new YtdlpUnavailableError();
    }
    throw err;
  }
}

export interface ChannelCrawlEntry {
  id: string;
  url: string;
  title?: string;
  artist?: string;
  duration?: number;
  coverUrl?: string;
}

/** Extract track/video URLs from a YouTube / YouTube Music channel or playlist. */
export async function listChannelOrPlaylistWithYtdlp(
  rawUrl: string,
  limit = 25,
): Promise<{ channelTitle?: string; entries: ChannelCrawlEntry[] }> {
  const url = validateMediaUrl(rawUrl);
  // YouTube / YouTube Music channel root URLs return 3 tab entries (/videos, /streams, /shorts)
  // unless we target /videos directly.
  if (
    url.hostname.includes('youtube.com')
    && /^\/(channel\/[^/]+|@[^/]+|c\/[^/]+|user\/[^/]+)\/?$/.test(url.pathname)
  ) {
    url.pathname = url.pathname.replace(/\/$/, '') + '/videos';
    if (url.hostname === 'music.youtube.com') {
      url.hostname = 'www.youtube.com';
    }
  }
  const bin = resolveYtdlpBinary();
  const maxItems = Math.min(Math.max(limit, 1), 100);

  try {
    const { stdout } = await execFileAsync(
      bin,
      [
        ...ytdlpProxyArgs(),
        '--flat-playlist',
        '--no-warnings',
        '--socket-timeout',
        '15',
        '--playlist-end',
        String(maxItems),
        '--print',
        '%(id)s\t%(title)s\t%(duration)s\t%(uploader)s\t%(webpage_url)s\t%(thumbnail)s',
        url.toString(),
      ],
      { timeout: 45_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const isSoundCloud = url.hostname.includes('soundcloud.com');
    const entries: ChannelCrawlEntry[] = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [rawId, rawTitle, rawDur, rawUploader, rawWebUrl, rawThumb] = line.split('\t');
        const id = (rawId ?? '').trim();
        const title = (rawTitle ?? '').trim() || undefined;
        const duration = Math.max(0, Math.round(Number(rawDur) || 0));
        const artist = (rawUploader ?? '').trim() || undefined;
        const webUrl = rawWebUrl && /^https?:\/\//i.test(rawWebUrl.trim()) ? rawWebUrl.trim() : '';
        const thumb = rawThumb && /^https?:\/\//i.test(rawThumb.trim()) ? rawThumb.trim() : '';
        return {
          id,
          url: webUrl || (isSoundCloud ? rawUrl : `https://www.youtube.com/watch?v=${id}`),
          title,
          artist,
          duration,
          coverUrl: thumb || (!isSoundCloud && id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined),
        };
      })
      .filter((e) => Boolean(e.id) && (isSoundCloud || !e.id.startsWith('UC')));
    return {
      channelTitle: entries[0]?.artist,
      entries,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      throw new YtdlpUnavailableError();
    }
    throw err;
  }
}

/** Search YouTube / YouTube Music for full-length tracks without downloading. */
export async function searchYtdlp(query: string, limit = 15, signal?: AbortSignal): Promise<ChannelCrawlEntry[]> {
  const term = query.trim();
  if (!term) return [];
  const bin = resolveYtdlpBinary();
  const maxItems = Math.min(Math.max(limit, 1), 30);

  try {
    const { stdout } = await execFileAsync(
      bin,
      [
        ...ytdlpProxyArgs(),
        '--flat-playlist',
        '--no-warnings',
        '--socket-timeout',
        '15',
        '--print',
        '%(id)s\t%(title)s\t%(duration)s\t%(uploader)s',
        `ytsearch${maxItems}:${term}`,
      ],
      { timeout: 40_000, maxBuffer: 4 * 1024 * 1024, signal },
    );
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [rawId, rawTitle, rawDur, ...rest] = line.split('\t');
        const id = (rawId ?? '').trim();
        const title = (rawTitle ?? '').trim() || 'Unknown Track';
        const duration = Math.max(0, Math.round(Number(rawDur) || 0));
        const artist = rest.join('\t').trim() || undefined;
        return {
          id,
          url: `https://www.youtube.com/watch?v=${id}`,
          title,
          artist,
          duration,
          coverUrl: id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined,
        };
      })
      // Filter out YouTube channel IDs (UC...) and 30s shorts/demos
      .filter((e) => Boolean(e.id) && !e.id.startsWith('UC') && (e.duration === 0 || e.duration >= 45));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      throw new YtdlpUnavailableError();
    }
    throw err;
  }
}

/** Single-pass ytsearch1 + audio stream URL resolution (avoids two sequential yt-dlp spawns). */
export async function resolveSearchMediaWithYtdlp(
  query: string,
  searchPrefix: 'ytsearch1' | 'scsearch1' = 'ytsearch1',
): Promise<ResolvedExternalMedia> {
  const clean = query.trim();
  if (!clean) throw new Error('Empty search query');
  const bin = resolveYtdlpBinary();
  let stdout = '';
  try {
    ({ stdout } = await execFileAsync(
      bin,
      [
        ...ytdlpProxyArgs(),
        '--no-playlist',
        '--no-warnings',
        '--js-runtimes',
        'node',
        '--socket-timeout',
        '15',
        // One bad hit (DRM-protected, premiere-only) must not fail the whole
        // lookup: ask for five candidates and keep the first usable one.
        '--ignore-errors',
        '-f',
        searchPrefix === 'scsearch1' ? 'bestaudio/best' : 'bestaudio[ext=m4a]/bestaudio',
        '--print',
        '%(id)s\t%(title)s\t%(uploader)s\t%(duration)s\t%(url)s',
        `${searchPrefix === 'scsearch1' ? 'scsearch5' : searchPrefix}:${clean}`,
      ],
      { timeout: 45_000, maxBuffer: 1024 * 1024 },
    ));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') throw new YtdlpUnavailableError();
    // --ignore-errors makes yt-dlp exit non-zero even when it printed usable
    // results (one DRM hit among five). Keep whatever it produced.
    const partial = String((err as { stdout?: string })?.stdout ?? '');
    if (!partial.includes('\t')) throw err;
    stdout = partial;
  }
  try {
    // SoundCloud serves 30-second previews for some tracks and DRM-errors for
    // others; skipping those instead of taking line one is what makes a lookup
    // succeed. The API layer re-checks with its own preview rule.
    const candidates = stdout
      .split(/\r?\n/)
      .filter((line) => line.includes('\t'))
      .map((line) => line.split('\t'))
      .filter((parts) => parts.length >= 5)
      .map((parts) => ({ id: (parts[0] ?? '').trim(), title: (parts[1] ?? '').trim(), artist: (parts[2] ?? '').trim(), duration: parts[3] ?? '', url: parts.slice(4).join('\t').trim() }))
      .filter((c) => c.url.startsWith('http') && !/\/preview\/|preview-media/i.test(c.url));
    const best = candidates[0];
    if (!best) {
      throw new Error('yt-dlp did not return a playable, non-preview audio stream URL');
    }
    const [rawId, rawTitle, rawArtist, rawDur] = [best.id, best.title, best.artist, best.duration];
    const streamUrl = best.url;
    const externalId = (rawId ?? '').trim() || String(Date.now());
    return {
      title: (rawTitle ?? '').trim() || clean,
      artist: (rawArtist ?? '').trim() || 'Unknown Artist',
      duration: Math.max(0, Math.round(Number(rawDur) || 0)),
      streamUrl,
      coverUrl: searchPrefix === 'ytsearch1' ? `https://i.ytimg.com/vi/${externalId}/hqdefault.jpg` : undefined,
      source: searchPrefix === 'scsearch1' ? 'SOUNDCLOUD' : 'YOUTUBE',
      externalId,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') throw new YtdlpUnavailableError();
    throw err;
  }
}

/** Resolve the best full-length YouTube audio stream for an artist + title pair. */
export async function resolveBestAudioForTrack(
  artist: string,
  title: string,
): Promise<ResolvedExternalMedia | null> {
  try {
    return await resolveSearchMediaWithYtdlp(`${artist} - ${title} audio`);
  } catch {
    return null;
  }
}
