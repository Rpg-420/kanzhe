/**
 * Bitrate ladder decisions + ffmpeg MP3 transcode for LOCAL_FILE archives.
 *
 * Policy (docs/STORAGE-CDN-PLAN-FA.md §3 decision 5): the original file (FLAC/WAV
 * especially) lives only on Master/Cold; Hot serves 128 and 192 kbps derivatives,
 * 320 only when an operator asks for it. Default playback is 192; guests and
 * data-saver clients get 128. A rung above the original bitrate is never built
 * (no upscaling).
 */
import { spawn } from 'node:child_process';
import { rename, rm } from 'node:fs/promises';
import { StorageError } from './types';

export type PlaybackRung = 128 | 192 | 320;
export const DEFAULT_PLAYBACK_RUNG: PlaybackRung = 192;
export const GUEST_PLAYBACK_RUNG: PlaybackRung = 128;
const ALL_RUNGS: PlaybackRung[] = [128, 192, 320];

/** Rungs to build for an original of `originalBitrate` kbps (unknown = null). */
export function derivativePlan(originalBitrate?: number | null, opts: { include320?: boolean } = {}): PlaybackRung[] {
  const cap = originalBitrate && originalBitrate > 0 ? originalBitrate : Infinity;
  const wanted = new Set<PlaybackRung>([128, 192]);
  if (opts.include320 && cap > 320) wanted.add(320);
  // Never transcode to a rung at or above the source bitrate: an "upgrade" is a
  // generation loss, not quality. (Unknown source bitrate keeps 128/192.)
  return [...wanted].filter((r) => r < cap).sort((a, b) => a - b);
}

export interface RungContext {
  isGuest?: boolean;
  dataSaver?: boolean;
  preferred?: number | null;
  /** Rungs actually available for the track (default: 128 and 192). */
  available?: number[];
}

/**
 * Pick the playback rung for a listener. Explicit 320 only when the client asked
 * and it exists; guest/data-saver force 128 when present; otherwise 192, falling
 * back to the closest available rung.
 */
export function pickPlaybackRung(ctx: RungContext = {}): PlaybackRung {
  const valid = (ctx.available ?? [128, 192]).filter((r): r is PlaybackRung => (ALL_RUNGS as number[]).includes(r));
  const avail = valid.length > 0 ? valid : [DEFAULT_PLAYBACK_RUNG];
  if (ctx.isGuest || ctx.dataSaver) {
    if (avail.includes(GUEST_PLAYBACK_RUNG)) return GUEST_PLAYBACK_RUNG;
    return avail.slice().sort((a, b) => a - b)[0];
  }
  if (typeof ctx.preferred === 'number' && (avail as number[]).includes(ctx.preferred)) {
    return ctx.preferred as PlaybackRung;
  }
  if (avail.includes(DEFAULT_PLAYBACK_RUNG)) return DEFAULT_PLAYBACK_RUNG;
  const lower = avail.filter((r) => r < DEFAULT_PLAYBACK_RUNG).sort((a, b) => b - a);
  if (lower.length > 0) return lower[0];
  return avail.slice().sort((a, b) => a - b)[0];
}

/** Runs ffmpeg with the given args; resolves with the exit code. Injectable for tests. */
export type TranscodeRunner = (args: string[]) => Promise<number>;

export const spawnTranscodeRunner: TranscodeRunner = (args) =>
  new Promise<number>((resolve, reject) => {
    const bin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'ignore'] });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new StorageError('ffmpeg transcode timed out', true));
    }, 10 * 60 * 1000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new StorageError(`ffmpeg failed to start: ${err.message}`, false));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
  });

/** The ffmpeg argument list for one MP3 derivative (exported for tests). */
export function mp3TranscodeArgs(inputPath: string, outPathPart: string, kbps: number): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', inputPath,
    '-vn', '-map_metadata', '-1',
    '-codec:a', 'libmp3lame', '-b:a', `${kbps}k`,
    '-f', 'mp3',
    outPathPart,
  ];
}

/**
 * Transcode `inputPath` to an MP3 derivative at `kbps` and move it atomically
 * into `outPath`. Throws when ffmpeg exits non-zero or leaves no file.
 */
export async function transcodeMp3(inputPath: string, outPath: string, kbps: number, runner: TranscodeRunner = spawnTranscodeRunner): Promise<void> {
  const part = `${outPath}.part`;
  try {
    const code = await runner(mp3TranscodeArgs(inputPath, part, kbps));
    if (code !== 0) throw new StorageError(`ffmpeg exited with code ${code}`, true);
    await rename(part, outPath);
  } catch (err) {
    await rm(part, { force: true }).catch(() => undefined);
    throw err;
  }
}
