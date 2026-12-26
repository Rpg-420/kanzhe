/**
 * Short «voice» demo for channel posts: a ~24s OGG/Opus snippet cut with ffmpeg
 * (present in the api image) from the track's public stream URL. Cached per
 * track id under VOICE_PREVIEW_DIR (container /tmp) so a track is encoded once.
 * Never throws: returns null when the stream can't be fetched or ffmpeg fails.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const run = promisify(execFile);
const CACHE_DIR = (process.env.VOICE_PREVIEW_DIR || '/tmp/kanzhe-voice').trim();
const CLIP_SECONDS = 24;
const MAX_SOURCE_BYTES = 25 * 1024 * 1024;

export async function buildVoicePreview(trackId: string, streamUrl: string, durationSec?: number | null): Promise<Buffer | null> {
  try {
    if (!/^https?:\/\//.test(streamUrl)) return null;
    await mkdir(CACHE_DIR, { recursive: true });
    const out = path.join(CACHE_DIR, `${trackId.replace(/[^a-zA-Z0-9_-]/g, '_')}.ogg`);
    try {
      const cached = await readFile(out);
      if (cached.length > 1000) return cached;
    } catch { /* not cached yet */ }
    const res = await fetch(streamUrl, { signal: AbortSignal.timeout(45000) });
    if (!res.ok) return null;
    const ab = await res.arrayBuffer();
    if (ab.byteLength === 0 || ab.byteLength > MAX_SOURCE_BYTES) return null;
    const tmpIn = path.join(CACHE_DIR, `${trackId.replace(/[^a-zA-Z0-9_-]/g, '_')}.src`);
    await writeFile(tmpIn, Buffer.from(ab));
    try {
      const start = durationSec && durationSec > 75 ? Math.min(35, Math.floor(durationSec * 0.3)) : 0;
      await run('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-ss', String(start), '-t', String(CLIP_SECONDS),
        '-i', tmpIn,
        '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip',
        out,
      ], { timeout: 90000 });
    } finally {
      await unlink(tmpIn).catch(() => undefined);
    }
    const buf = await readFile(out);
    return buf.length > 1000 ? buf : null;
  } catch {
    return null;
  }
}
