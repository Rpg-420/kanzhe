/**
 * Disk cache for audio that has to be transcoded before it can be played.
 *
 * A live ffmpeg pipe has no Content-Length and cannot answer a Range request, so
 * Android's player treats it as an endless stream: no duration, no seek, and a
 * track that never reports progress (the "it says playing but nothing plays"
 * report). Transcoding once to a file and serving that file with byte ranges
 * fixes playback, makes a replay instant, and costs one file per track.
 */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { safeFetch } from './lib/safe-fetch';

const CACHE_DIR = process.env.KANZHE_AUDIO_CACHE?.trim() || join(tmpdir(), 'kanzhe-audio-cache');
/** Anything smaller than this is a failed or truncated transcode. */
const MIN_BYTES = 64 * 1024;

export const audioCachePath = (key: string, ext = 'mp3'): string =>
  join(CACHE_DIR, `${createHash('sha1').update(key).digest('hex')}.${ext}`);

const AUDIO_FILE_RE = /\.(?:mp3|m4a|ogg|flac|wav|aac)$/i;

/** Sidecar metadata path next to a cached audio file. */
export const audioCacheMetaPath = (path: string): string =>
  AUDIO_FILE_RE.test(path) ? path.replace(AUDIO_FILE_RE, '.meta') : `${path}.meta`;

/**
 * Normalise the upstream content type to something a player can consume.
 * Returns null for HTML/JSON/unknown types so they are never written to cache.
 */
export function audioContentTypeFromResponse(raw: string | null | undefined): string | null {
  const type = (raw ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (type.startsWith('audio/')) return type;
  if (type === 'video/mp4') return 'audio/mp4';
  return null;
}

/** The content type recorded when a file was warmed, or the caller's fallback. */
export async function cachedAudioContentType(path: string, fallback = 'audio/mpeg'): Promise<string> {
  try {
    const parsed = JSON.parse(await readFile(audioCacheMetaPath(path), 'utf8')) as { contentType?: unknown };
    if (typeof parsed.contentType === 'string' && audioContentTypeFromResponse(parsed.contentType)) {
      return parsed.contentType;
    }
  } catch {
    /* missing or corrupt sidecar: use the legacy assumption */
  }
  return fallback;
}

const exists = async (path: string): Promise<number> => {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : 0;
  } catch {
    return 0;
  }
};

/** Cap for the whole cache directory; oldest files go first. */
const MAX_CACHE_BYTES = (() => {
  const raw = Number(process.env.KANZHE_AUDIO_CACHE_MAX_MB ?? '');
  return (Number.isFinite(raw) && raw > 0 ? raw : 4096) * 1024 * 1024;
})();

/**
 * Keep the cache inside its budget. Every warm-up adds a whole track file, and
 * on a long-lived server an unbounded cache quietly fills the disk until the
 * database write that needs the space fails. One pass per warm-up is enough:
 * files are added far slower than they are listed.
 */
async function pruneCache(): Promise<void> {
  try {
    const names = (await readdir(CACHE_DIR)).filter((n) => !n.endsWith('.part') && !n.endsWith('.meta'));
    const entries = await Promise.all(
      names.map(async (n) => {
        const path = join(CACHE_DIR, n);
        const info = await stat(path).catch(() => null);
        return info?.isFile() ? { path, size: info.size, at: info.mtimeMs } : null;
      }),
    );
    let total = entries.reduce((sum, e) => sum + (e?.size ?? 0), 0);
    if (total <= MAX_CACHE_BYTES) return;
    entries
      .filter((e): e is { path: string; size: number; at: number } => e !== null)
      .sort((a, b) => a.at - b.at)
      .forEach((e) => {
        if (total <= MAX_CACHE_BYTES) return;
        total -= e.size;
        void unlink(e.path).catch(() => undefined);
        void unlink(audioCacheMetaPath(e.path)).catch(() => undefined);
      });
  } catch { /* cache is best-effort */ }
}

/**
 * Transcode `source` to `outArgs`'s format and return the finished file, or null
 * when ffmpeg produced nothing. Concurrent callers for the same key are serialised
 * by the .part file rename: the loser simply finds the finished file.
 *
 * `source` MUST be a local filesystem path: it is handed to `ffmpeg -i` as-is
 * and this helper never downloads a remote URL. Callers with a remote URL must
 * fetch/warm it into a local file first (see `warmDirectAudioCache`).
 */
export async function ensureCachedAudio(
  key: string,
  source: string,
  outArgs: string[],
  timeoutMs = 240_000,
): Promise<string | null> {
  if (!isAbsolute(source) || !(await stat(source).catch(() => null))?.isFile()) throw new Error('ffmpeg input must be a local file');
  const target = audioCachePath(key);
  if ((await exists(target)) >= MIN_BYTES) return target;

  await mkdir(CACHE_DIR, { recursive: true }).catch(() => undefined);
  const part = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.part`;
  const bin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';

  const ok = await new Promise<boolean>((resolve) => {
    const child = spawn(bin, ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,crypto,data', '-allowed_extensions', 'ALL', '-i', source, '-vn', ...outArgs, '-y', part], {
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(false);
    }, timeoutMs);
    child.once('error', () => { clearTimeout(timer); resolve(false); });
    child.once('close', (code) => { clearTimeout(timer); resolve(code === 0); });
  });

  if (!ok) {
    await unlink(part).catch(() => undefined);
    // Another request may have finished the file while this one was running.
    return (await exists(target)) >= MIN_BYTES ? target : null;
  }
  await rename(part, target).catch(() => undefined);
  const finalSize = await exists(target);
  if (finalSize >= MIN_BYTES) {
    void pruneCache();
    return target;
  }
  return null;
}

/** Serve a cached file with byte-range support, which is what a player needs. */
export async function serveCachedAudio(
  path: string,
  req: { headers: Record<string, unknown> },
  reply: any,
  contentType = 'audio/mpeg',
): Promise<boolean> {
  const size = await exists(path);
  if (size <= 0) return false;

  const raw = req.headers.range;
  const range = typeof raw === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(raw.trim()) : null;

  reply.header('content-type', contentType);
  reply.header('accept-ranges', 'bytes');
  reply.header('cache-control', 'public, max-age=86400');

  if (!range) {
    reply.header('content-length', String(size));
    reply.code(200);
    await reply.send(createReadStream(path));
    return true;
  }

  const startRaw = range[1] ?? '';
  const endRaw = range[2] ?? '';
  if (startRaw === '' && endRaw === '') {
    reply.code(416);
    reply.header('content-range', `bytes */${size}`);
    await reply.send();
    return true;
  }
  let start = startRaw === '' ? Math.max(0, size - Number(endRaw || 0)) : Number(startRaw);
  let end = startRaw === '' ? size - 1 : endRaw === '' ? size - 1 : Number(endRaw);
  if (!Number.isFinite(start) || start < 0) start = 0;
  if (!Number.isFinite(end) || end >= size) end = size - 1;
  if (start > end) {
    reply.code(416);
    reply.header('content-range', `bytes */${size}`);
    await reply.send();
    return true;
  }

  reply.code(206);
  reply.header('content-range', `bytes ${start}-${end}/${size}`);
  reply.header('content-length', String(end - start + 1));
  await reply.send(createReadStream(path, { start, end }));
  return true;
}

const warmingKeys = new Set<string>();

/**
 * Download an upstream audio file directly to disk cache (no transcoding) so
 * repeat plays are served locally at full CDN speed with Range support.
 */
export async function warmDirectAudioCache(
  key: string,
  fetchUrl: string,
  headers: Record<string, string>,
  ext = 'm4a',
  maxBytes = 40 * 1024 * 1024,
): Promise<string | null> {
  const target = audioCachePath(key, ext);
  if ((await exists(target)) >= MIN_BYTES) return target;
  if (warmingKeys.has(key)) return null;
  warmingKeys.add(key);
  const part = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.part`;
  let idleTimer: NodeJS.Timeout | null = null;
  const connectController = new AbortController();
  const connectTimer = setTimeout(() => connectController.abort(), 20_000);
  connectTimer.unref?.();
  try {
    await mkdir(CACHE_DIR, { recursive: true }).catch(() => undefined);
    const res = await safeFetch(fetchUrl, {
      headers,
      signal: connectController.signal,
      maxResponseBytes: maxBytes,
    });
    clearTimeout(connectTimer);
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    const contentType = audioContentTypeFromResponse(res.headers.get('content-type'));
    if (!contentType) {
      await res.body.cancel().catch(() => undefined);
      return null;
    }
    const len = Number(res.headers.get('content-length') ?? 0);
    if (!Number.isFinite(len) || len <= 0 || len > maxBytes) {
      await res.body.cancel().catch(() => undefined);
      return null;
    }
    const source = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => source.destroy(new Error('warm idle timeout')), 30_000);
      idleTimer.unref?.();
    };
    const idleGuard = new Transform({
      transform(chunk, _enc, cb) {
        resetIdle();
        cb(null, chunk);
      },
    });
    resetIdle();
    await pipeline(source, idleGuard, createWriteStream(part));
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if ((await exists(part)) < MIN_BYTES) {
      await unlink(part).catch(() => undefined);
      return null;
    }
    // A short file is worse than no file: it gets served as the whole track and
    // the player stalls at the cut (or the download dies with a protocol error).
    // Compare against the upstream's Content-Length when it gave one.
    if ((await exists(part)) !== len) {
      await unlink(part).catch(() => undefined);
      return null;
    }
    await rename(part, target);
    await writeFile(audioCacheMetaPath(target), JSON.stringify({ contentType })).catch(() => undefined);
    void pruneCache();
    return target;
  } catch {
    await unlink(part).catch(() => undefined);
    return null;
  } finally {
    clearTimeout(connectTimer);
    if (idleTimer) clearTimeout(idleTimer);
    warmingKeys.delete(key);
  }
}
