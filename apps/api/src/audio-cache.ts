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
import { createReadStream } from 'node:fs';
import { mkdir, rename, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CACHE_DIR = process.env.JAMIO_AUDIO_CACHE?.trim() || join(tmpdir(), 'jamio-audio-cache');
/** Anything smaller than this is a failed or truncated transcode. */
const MIN_BYTES = 64 * 1024;

export const audioCachePath = (key: string): string =>
  join(CACHE_DIR, `${createHash('sha1').update(key).digest('hex')}.mp3`);

const exists = async (path: string): Promise<number> => {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : 0;
  } catch {
    return 0;
  }
};

/**
 * Transcode `source` to `outArgs`'s format and return the finished file, or null
 * when ffmpeg produced nothing. Concurrent callers for the same key are serialised
 * by the .part file rename: the loser simply finds the finished file.
 */
export async function ensureCachedAudio(
  key: string,
  source: string,
  outArgs: string[],
  timeoutMs = 240_000,
): Promise<string | null> {
  const target = audioCachePath(key);
  if ((await exists(target)) >= MIN_BYTES) return target;

  await mkdir(CACHE_DIR, { recursive: true }).catch(() => undefined);
  const part = `${target}.part`;
  const bin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';

  const ok = await new Promise<boolean>((resolve) => {
    const child = spawn(bin, ['-hide_banner', '-loglevel', 'error', '-i', source, '-vn', ...outArgs, '-y', part], {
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
  return (await exists(target)) >= MIN_BYTES ? target : null;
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
