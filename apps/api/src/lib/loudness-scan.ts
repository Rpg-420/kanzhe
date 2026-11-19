/**
 * Loudness measurement for the archive, via ffmpeg's EBU R128 filter.
 *
 * ReplayGain tags are rare in the wild, so "measure it once, store it on the
 * row" is the only way normalisation can work for real files. ffmpeg is an
 * *optional* dependency: when the binary is missing every call reports that
 * clearly instead of guessing a gain (a fabricated number would be worse than
 * no number — the player treats `null` as "not measured").
 */
import { spawn } from 'node:child_process';

/** Integrated loudness we normalise towards (LUFS). Streaming standard. */
export const TARGET_LUFS = -18;
/** Hard bounds the admin route enforces; a measurement never escapes them. */
export const MIN_GAIN_DB = -30;
export const MAX_GAIN_DB = 30;

export interface EbUr128Reading {
  /** Integrated loudness in LUFS. */
  integratedLufs: number;
  /** True peak in dBFS (0 = full scale). */
  truePeakDb: number;
}

export interface LoudnessMeasurement extends EbUr128Reading {
  /** Gain to apply to reach `TARGET_LUFS`, rounded to 0.1 dB and clamped. */
  gainDb: number;
  /** Linear peak used to keep the trimmed signal below full scale. */
  peak: number;
}

/**
 * Parse ffmpeg's `ebur128` summary. Real output looks like:
 *
 *     [Parsed_ebur128_0 @ 000002...] Summary:
 *       Integrated loudness:
 *         I:         -14.5 LUFS
 *         Threshold: -24.7 LUFS
 *       True peak:
 *         Peak:       -0.2 dBFS
 *
 * Returns null instead of a partial reading when either number is missing, so
 * callers can never store half a measurement.
 */
export function parseEbur128(stderr: string): EbUr128Reading | null {
  // ffmpeg prints a running `I:` on every frame (starting at -70 LUFS before
  // enough audio has passed). Only the block after the **last** "Summary:"
  // holds the final numbers, so parse that slice and fall back to the whole
  // output only when no summary marker is present (older/other builds).
  const at = stderr.lastIndexOf('Summary:');
  const block = at >= 0 ? stderr.slice(at) : stderr;
  const integrated = [...block.matchAll(/I:\s+(-?\d+(?:\.\d+)?)\s+LUFS/g)].at(-1);
  // The summary prints "Peak:" only under "True peak:"; take the last match
  // because per-frame lines also contain a Peak field.
  const peaks = [...block.matchAll(/Peak:\s+(-?\d+(?:\.\d+)?)\s+dBFS/g)];
  const peak = peaks.at(-1);
  if (!integrated || !peak) return null;
  const integratedLufs = Number(integrated[1]);
  const truePeakDb = Number(peak[1]);
  if (!Number.isFinite(integratedLufs) || !Number.isFinite(truePeakDb)) return null;
  return { integratedLufs, truePeakDb };
}

/** Gain (dB) that brings a reading to the target, clamped to the admin bounds. */
export function gainFromLoudness(integratedLufs: number, target = TARGET_LUFS): number {
  if (!Number.isFinite(integratedLufs)) return 0;
  const raw = target - integratedLufs;
  const clamped = Math.min(Math.max(raw, MIN_GAIN_DB), MAX_GAIN_DB);
  return Math.round(clamped * 10) / 10;
}

/** dBFS → linear peak, floored at a hair above zero (peak must stay > 0). */
export function peakFromDb(truePeakDb: number): number {
  if (!Number.isFinite(truePeakDb)) return 1;
  return Math.max(Math.pow(10, truePeakDb / 20), 0.0001);
}

export function toMeasurement(reading: EbUr128Reading): LoudnessMeasurement {
  return {
    ...reading,
    gainDb: gainFromLoudness(reading.integratedLufs),
    peak: Math.round(peakFromDb(reading.truePeakDb) * 10_000) / 10_000,
  };
}

/** The exact ffmpeg invocation, exported so tests can assert on it. */
export function ebur128Args(input: string): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-nostats',
    // Read the whole file (a loudness measurement is an average, not a sample).
    '-i', input,
    '-af', 'ebur128=peak=true',
    '-f', 'null',
    process.platform === 'win32' ? 'NUL' : '-',
  ];
}

export class FfmpegUnavailableError extends Error {
  constructor() {
    super('ffmpeg is not available on this server');
    this.name = 'FfmpegUnavailableError';
  }
}

export interface MeasureOptions {
  bin?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Run ffmpeg over `input` (a path or an http(s) URL) and return the reading.
 * Throws `FfmpegUnavailableError` when the binary cannot be spawned and an
 * `Error` with ffmpeg's last stderr line when the file cannot be decoded.
 */
export async function measureLoudness(input: string, opts: MeasureOptions = {}): Promise<EbUr128Reading> {
  const bin = opts.bin ?? process.env.FFMPEG_PATH ?? 'ffmpeg';
  const timeoutMs = opts.timeoutMs ?? 120_000;
  return await new Promise<EbUr128Reading>((resolve, reject) => {
    let stderr = '';
    let settled = false;
    const child = spawn(bin, ebur128Args(input), { windowsHide: true });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error('ffmpeg timed out'));
    }, timeoutMs);
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
    };
    child.on('error', (err: NodeJS.ErrnoException) => {
      finish(err.code === 'ENOENT' ? new FfmpegUnavailableError() : err);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      // Keep the tail: a 500 MB decode produces a lot of progress output.
      stderr = (stderr + chunk.toString()).slice(-200_000);
    });
    child.on('close', () => {
      if (settled) return;
      const reading = parseEbur128(stderr);
      if (!reading) {
        finish(new Error(`could not measure loudness (ffmpeg said: ${stderr.trim().split('\n').at(-1) ?? 'no output'})`));
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(reading);
    });
    opts.signal?.addEventListener('abort', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(new Error('aborted'));
    }, { once: true });
  });
}
