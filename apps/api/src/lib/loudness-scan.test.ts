import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ebur128Args,
  gainFromLoudness,
  parseEbur128,
  peakFromDb,
  toMeasurement,
  measureLoudness,
  FfmpegUnavailableError,
  TARGET_LUFS,
} from './loudness-scan';

/** Trimmed from a real `ffmpeg -af ebur128=peak=true` run on a stereo mix. */
const REAL_SUMMARY = `
[Parsed_ebur128_0 @ 0000020f8d2a4040] t: 0.0999798  M: -120.7 S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU
[Parsed_ebur128_0 @ 0000020f8d2a4040] t: 1.99898  M: -18.2 S:-120.7     I: -14.5 LUFS       LRA:   5.2 LU
[Parsed_ebur128_0 @ 0000020f8d2a4040] True peak:
[Parsed_ebur128_0 @ 0000020f8d2a4040]   Peak:       -1.8 dBFS
[Parsed_ebur128_0 @ 0000020f8d2a4040] Summary:

  Integrated loudness:
    I:         -14.5 LUFS
    Threshold: -24.7 LUFS

  Loudness range:
    LRA:         5.2 LU
    Threshold: -34.7 LUFS
    LRA low:   -17.6 LUFS
    LRA high:  -12.4 LUFS

  True peak:
    Peak:       -0.2 dBFS
`;

test('parseEbur128 keeps the summary reading, not the per-frame one', () => {
  const reading = parseEbur128(REAL_SUMMARY);
  assert.ok(reading);
  // The first frame reports -70 LUFS (not enough audio yet) and the last frame
  // -14.5; only the summary is authoritative.
  assert.equal(reading.integratedLufs, -14.5);
  // The per-frame line said -1.8; the summary's true peak is the one we store.
  assert.equal(reading.truePeakDb, -0.2);
});

test('parseEbur128 refuses a partial reading', () => {
  assert.equal(parseEbur128(''), null);
  assert.equal(parseEbur128('  Integrated loudness:\n    I:  -14.5 LUFS\n'), null);
  assert.equal(parseEbur128('  True peak:\n    Peak:  -0.2 dBFS\n'), null);
});

test('gainFromLoudness aims at the target and clamps to the admin bounds', () => {
  assert.equal(gainFromLoudness(TARGET_LUFS), 0);
  assert.equal(gainFromLoudness(-14.5), -3.5); // quieter than the stream standard
  assert.equal(gainFromLoudness(-30), 12); // very quiet master → lift
  assert.equal(gainFromLoudness(-60), 30); // clamped, never +42
  assert.equal(gainFromLoudness(30), -30);
  assert.equal(gainFromLoudness(Number.NaN), 0);
});

test('peakFromDb converts to a positive linear peak', () => {
  assert.equal(peakFromDb(0), 1);
  assert.ok(Math.abs(peakFromDb(-6.0206) - 0.5) < 0.001);
  assert.equal(peakFromDb(Number.NaN), 1);
  assert.ok(peakFromDb(-200) > 0);
});

test('toMeasurement pairs the reading with a usable gain and peak', () => {
  const m = toMeasurement({ integratedLufs: -14.5, truePeakDb: -0.2 });
  assert.equal(m.gainDb, -3.5);
  assert.ok(m.peak > 0.9 && m.peak <= 1.01);
});

test('ebur128Args measures with the true-peak filter into the null muxer', () => {
  const args = ebur128Args('D:/music/a.mp3');
  assert.deepEqual(args.slice(0, 3), ['-hide_banner', '-nostdin', '-nostats']);
  assert.ok(args.includes('ebur128=peak=true'));
  assert.equal(args[args.indexOf('-f') + 1], 'null');
  assert.equal(args[args.length - 1], process.platform === 'win32' ? 'NUL' : '-');
});

/** Generate a 1 kHz full-scale sine with the same binary we measure with. */
async function makeSine(bin: string, file: string): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const child = spawn(bin, [
      '-hide_banner', '-nostdin', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=2:sample_rate=48000',
      '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k', file,
    ], { windowsHide: true });
    let failed = false;
    child.on('error', () => { failed = true; resolve(false); });
    child.on('close', (code) => resolve(!failed && code === 0));
  });
}

test('measureLoudness reads a real file end to end', async (t) => {
  const bin = process.env.FFMPEG_PATH ?? 'ffmpeg';
  const dir = await mkdtemp(path.join(tmpdir(), 'kanzhe-loudness-'));
  const file = path.join(dir, 'sine.mp3');
  try {
    if (!(await makeSine(bin, file))) {
      t.skip('ffmpeg with libmp3lame is not available');
      return;
    }
    let reading;
    try {
      reading = await measureLoudness(file, { bin, timeoutMs: 60_000 });
    } catch (err) {
      if (err instanceof FfmpegUnavailableError) {
        t.skip('ffmpeg is not installed');
        return;
      }
      throw err;
    }
    // lavfi's `sine` runs at 1/8 amplitude, which K-weighting puts at ≈ -21.3
    // LUFS (measured with ffmpeg 9): anything far from that means the filter or
    // the parser misread the stream.
    assert.ok(reading.integratedLufs > -24 && reading.integratedLufs < -19, `integrated ${reading.integratedLufs}`);
    assert.ok(reading.truePeakDb > -24 && reading.truePeakDb < -18, `true peak ${reading.truePeakDb}`);
    const m = toMeasurement(reading);
    assert.ok(m.gainDb > 0 && m.gainDb < 10, `gain ${m.gainDb}`);
    assert.ok(m.peak > 0.05 && m.peak <= 1.01, `peak ${m.peak}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('measureLoudness reports a missing binary instead of guessing', async () => {
  await assert.rejects(
    () => measureLoudness('whatever.mp3', { bin: 'definitely-not-ffmpeg-xyz' }),
    (err: unknown) => err instanceof FfmpegUnavailableError,
  );
});
