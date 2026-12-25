import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  asWaveform,
  computeWaveform,
  peaksFromPcm,
  waveformArgs,
  WAVEFORM_BINS,
  type WaveformOptions,
} from './waveform';
import { FfmpegUnavailableError } from './loudness-scan';

/** Build mono s16le PCM from a list of sample amplitudes. */
function pcm(samples: number[]): Buffer {
  const buf = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => buf.writeInt16LE(s, i * 2));
  return buf;
}

test('peaksFromPcm reports silence as all zeros', () => {
  const peaks = peaksFromPcm(pcm(new Array(1000).fill(0)), 20);
  assert.equal(peaks.length, 20);
  assert.deepEqual(peaks, new Array(20).fill(0));
});

test('peaksFromPcm honours the requested bin count', () => {
  const peaks = peaksFromPcm(pcm(new Array(999).fill(1000)), 7);
  assert.equal(peaks.length, 7);
  assert.ok(peaks.every((p) => Number.isInteger(p) && p >= 0 && p <= 100));
});

test('peaksFromPcm puts a single loud spike in its own bin', () => {
  // 100 samples / 10 bins → 10 samples per bin; the spike sits at index 55,
  // i.e. the sixth bin, and every other bin stays silent.
  const samples = new Array(100).fill(0);
  samples[55] = 32767;
  const peaks = peaksFromPcm(pcm(samples), 10);
  assert.deepEqual(peaks, [0, 0, 0, 0, 0, 100, 0, 0, 0, 0]);
});

test('peaksFromPcm scales negative full-scale to 100, not above it', () => {
  // -32768 is the most negative int16 and has no positive twin; abs() must still
  // report full scale once, and never 101.
  const peaks = peaksFromPcm(pcm([-32768, 0, -32768, 0]), 1);
  assert.deepEqual(peaks, [100]);
});

test('peaksFromPcm maps half amplitude to the middle of the scale', () => {
  const peaks = peaksFromPcm(pcm(new Array(50).fill(16384)), 5);
  assert.deepEqual(peaks, [50, 50, 50, 50, 50]);
});

test('peaksFromPcm returns the full zero array for an empty buffer', () => {
  const peaks = peaksFromPcm(Buffer.alloc(0), 12);
  assert.equal(peaks.length, 12);
  assert.deepEqual(peaks, new Array(12).fill(0));
});

test('waveformArgs decodes to mono 16-bit PCM on stdout', () => {
  const args = waveformArgs('D:/music/a.mp3');
  assert.deepEqual(args.slice(0, 4), ['-hide_banner', '-nostdin', '-nostats', '-vn']);
  assert.equal(args[args.indexOf('-i') + 1], 'D:/music/a.mp3');
  assert.equal(args[args.indexOf('-ac') + 1], '1');
  assert.equal(args[args.indexOf('-f') + 1], 's16le');
  assert.equal(args.at(-1), '-');
});

test('asWaveform refuses a value that is not a stored peak array', () => {
  assert.deepEqual(asWaveform([0, 50, 100]), [0, 50, 100]);
  assert.equal(asWaveform(null), null);
  assert.equal(asWaveform([]), null);
  assert.equal(asWaveform({ bins: [1, 2] }), null);
  assert.equal(asWaveform([1, 'loud']), null);
  assert.equal(asWaveform([1, 101]), null);
});

/** Generate a short tone with the same binary we profile with. */
async function makeTone(bin: string, file: string, filter: string): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const child = spawn(bin, [
      '-hide_banner', '-nostdin', '-y',
      '-f', 'lavfi', '-i', filter,
      '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '128k', file,
    ], { windowsHide: true });
    let failed = false;
    child.on('error', () => { failed = true; resolve(false); });
    child.on('close', (code) => resolve(!failed && code === 0));
  });
}

/** Run `fn` with the ffmpeg binary, skipping (not failing) when it is absent. */
async function withFfmpeg(t: { skip: (msg: string) => void }, fn: (bin: string) => Promise<void>): Promise<void> {
  const bin = (process.env.FFMPEG_PATH ?? 'ffmpeg') as string;
  try {
    await fn(bin);
  } catch (err) {
    if (err instanceof FfmpegUnavailableError) {
      t.skip('ffmpeg is not installed');
      return;
    }
    throw err;
  }
}

test('computeWaveform profiles a real tone end to end', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kanzhe-waveform-'));
  const file = path.join(dir, 'tone.mp3');
  const opts: WaveformOptions = { bins: WAVEFORM_BINS, timeoutMs: 60_000 };
  try {
    await withFfmpeg(t, async (bin) => {
      if (!(await makeTone(bin, file, 'sine=frequency=440:duration=2:sample_rate=44100'))) {
        t.skip('ffmpeg with libmp3lame is not available');
        return;
      }
      const peaks = await computeWaveform(file, { ...opts, bin });
      assert.equal(peaks.length, WAVEFORM_BINS);
      assert.ok(
        peaks.every((p) => Number.isInteger(p) && p >= 0 && p <= 100),
        `peaks must be 0–100 integers, got ${JSON.stringify(peaks.slice(0, 5))}`,
      );
      // A steady tone is loud everywhere (lavfi's sine runs at 1/8 amplitude →
      // about 12 on the 0–100 scale), so the profile must not be a flat zero
      // line: a silent result would mean the PCM framing was misread.
      assert.ok(Math.max(...peaks) > 0, 'a non-silent file must have a non-zero peak');
      assert.ok(peaks.filter((p) => p > 0).length > peaks.length / 2, 'most bins should carry signal');
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('computeWaveform returns zeros for a real silent file', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kanzhe-waveform-'));
  const file = path.join(dir, 'silence.mp3');
  try {
    await withFfmpeg(t, async (bin) => {
      if (!(await makeTone(bin, file, 'anullsrc=r=44100:cl=mono:d=2'))) {
        t.skip('ffmpeg with libmp3lame is not available');
        return;
      }
      const peaks = await computeWaveform(file, { bin, bins: 40, timeoutMs: 60_000 });
      assert.equal(peaks.length, 40);
      assert.deepEqual(peaks, new Array(40).fill(0));
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('computeWaveform reports a missing binary instead of guessing', async () => {
  await assert.rejects(
    () => computeWaveform('whatever.mp3', { bin: 'definitely-not-ffmpeg-xyz' }),
    (err: unknown) => err instanceof FfmpegUnavailableError,
  );
});

test('computeWaveform reports an undecodable file as a plain error', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kanzhe-waveform-'));
  const file = path.join(dir, 'not-audio.mp3');
  try {
    await withFfmpeg(t, async (bin) => {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(file, 'this is not audio at all\n');
      try {
        await computeWaveform(file, { bin, timeoutMs: 30_000 });
      } catch (err) {
        // Handled here (not by assert.rejects) so a host without ffmpeg skips
        // instead of failing on the wrong error.
        if (err instanceof FfmpegUnavailableError) {
          t.skip('ffmpeg is not installed');
          return;
        }
        assert.ok(err instanceof Error);
        assert.match(err.message, /could not decode audio/);
        return;
      }
      assert.fail('an undecodable file must not produce a waveform');
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
