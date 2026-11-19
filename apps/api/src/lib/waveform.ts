/**
 * Seek-bar waveforms — a compact peak profile per track, computed once with
 * ffmpeg and stored on the row (`Track.waveform`).
 *
 * The player draws its scrubber from these numbers, so the shape must come from
 * the real audio: a missing waveform stays `null` (the UI falls back to a plain
 * bar) rather than being faked as a flat line. ffmpeg is the same *optional*
 * dependency the loudness scanner uses — when the binary is missing we report
 * that clearly and keep the row unmeasured.
 */
import { spawn } from 'node:child_process';
import { FfmpegUnavailableError } from './loudness-scan';

/** Columns in a stored waveform: enough for a wide player, small enough to cache. */
export const WAVEFORM_BINS = 200;

/**
 * Decoded PCM cap. 8 kHz mono s16 is 16 KB/s, so this is ~42 minutes of audio —
 * a longer "track" is a mislabelled file and must not fill a server's memory.
 */
export const MAX_PCM_BYTES = 40 * 1024 * 1024;

/**
 * Pure peak extraction: `pcm` is mono 16-bit little-endian samples, split into
 * `bins` equal slices; each bin reports that slice's peak absolute amplitude
 * scaled to a 0–100 integer (16-bit full scale is 32768, because -32768 has no
 * positive twin). An empty buffer yields zeros — never a fabricated shape — and
 * so does a bin whose slice falls on no sample at all.
 */
export function peaksFromPcm(pcm: Buffer, bins: number): number[] {
  const count = Math.max(1, Math.floor(Number.isFinite(bins) ? bins : 0));
  const peaks = new Array<number>(count).fill(0);
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return peaks;

  for (let b = 0; b < count; b += 1) {
    // Slice boundaries in samples; integer maths keeps the slices equal without
    // accumulating float error across 200 bins.
    const start = Math.floor((b * samples) / count);
    const end = Math.floor(((b + 1) * samples) / count);
    let peak = 0;
    for (let i = start; i < end; i += 1) {
      const value = pcm.readInt16LE(i * 2);
      const amplitude = value < 0 ? -value : value;
      if (amplitude > peak) peak = amplitude;
    }
    peaks[b] = Math.min(100, Math.round((peak / 32768) * 100));
  }
  return peaks;
}

/** The exact ffmpeg invocation, exported so tests can assert on it. */
export function waveformArgs(input: string, sampleRate = 8000): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-nostats',
    // Drop any video/cover art: only the audio track matters here.
    '-vn',
    '-i', input,
    // Mono 8 kHz is plenty of resolution for 200 peak columns and keeps the
    // decode small (a stereo 44.1 kHz stream would be 6× the bytes).
    '-ac', '1',
    '-ar', String(sampleRate),
    '-f', 's16le',
    '-',
  ];
}

export interface WaveformOptions {
  bins?: number;
  bin?: string;
  timeoutMs?: number;
}

/** Decode `input` (a path or an http(s) URL) to raw mono PCM on stdout. */
function decodePcm(bin: string, input: string, timeoutMs: number, sampleRate: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    let stderr = '';
    let settled = false;
    const chunks: Buffer[] = [];
    let total = 0;
    const child = spawn(bin, waveformArgs(input, sampleRate), { windowsHide: true });
    // `fail` only ever runs from an async callback, so the timer const declared
    // just below is always initialised by the time it is cleared.
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error('ffmpeg timed out while decoding a waveform')), timeoutMs);

    child.on('error', (err: NodeJS.ErrnoException) => {
      fail(err.code === 'ENOENT' ? new FfmpegUnavailableError() : err);
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_PCM_BYTES) {
        fail(new Error('audio is too long to profile (over 40 MB of decoded PCM)'));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      // Keep the tail: a full decode produces a lot of progress output.
      stderr = (stderr + chunk.toString()).slice(-8_000);
    });
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        fail(new Error(`could not decode audio for a waveform (ffmpeg said: ${stderr.trim().split('\n').at(-1) ?? 'no output'})`));
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks, total));
    });
  });
}

/**
 * Compute a track's peak profile. Throws `FfmpegUnavailableError` when the
 * binary cannot be spawned and an `Error` when the file cannot be decoded.
 */
export async function computeWaveform(input: string, opts: WaveformOptions = {}): Promise<number[]> {
  const bin = opts.bin ?? process.env.FFMPEG_PATH ?? 'ffmpeg';
  const bins = opts.bins ?? WAVEFORM_BINS;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const pcm = await decodePcm(bin, input, timeoutMs, 8000);
  return peaksFromPcm(pcm, bins);
}

/**
 * Narrow a stored `Track.waveform` Json column back to peaks: the column is JSON,
 * so a hand-edited or half-written value must not reach a client as garbage.
 */
export function asWaveform(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const peaks: number[] = [];
  for (const v of value) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) return null;
    peaks.push(Math.round(v));
  }
  return peaks;
}
