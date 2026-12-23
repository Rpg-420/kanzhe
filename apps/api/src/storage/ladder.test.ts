import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_PLAYBACK_RUNG,
  GUEST_PLAYBACK_RUNG,
  derivativePlan,
  mp3TranscodeArgs,
  pickPlaybackRung,
  transcodeMp3,
} from './ladder';

test('derivativePlan builds 128 and 192 by default and never upscales', () => {
  assert.deepEqual(derivativePlan(null), [128, 192]);
  assert.deepEqual(derivativePlan(undefined), [128, 192]);
  assert.deepEqual(derivativePlan(320), [128, 192]);
  assert.deepEqual(derivativePlan(192), [128]);
  assert.deepEqual(derivativePlan(128), []);
  assert.deepEqual(derivativePlan(320, { include320: true }), [128, 192], '320 original is not re-encoded to 320');
  assert.deepEqual(derivativePlan(1000, { include320: true }), [128, 192, 320], 'a lossless/FLAC-class source may get 320 on request');
  assert.deepEqual(derivativePlan(256, { include320: true }), [128, 192]);
});

test('pickPlaybackRung: default 192, guest/data-saver 128, 320 only on request', () => {
  assert.equal(DEFAULT_PLAYBACK_RUNG, 192);
  assert.equal(GUEST_PLAYBACK_RUNG, 128);
  assert.equal(pickPlaybackRung({}), 192);
  assert.equal(pickPlaybackRung({ available: [128, 192, 320], preferred: 320 }), 320);
  assert.equal(pickPlaybackRung({ available: [128, 192], preferred: 320 }), 192, 'unavailable preference falls back to default');
  assert.equal(pickPlaybackRung({ isGuest: true, available: [128, 192, 320], preferred: 320 }), 128);
  assert.equal(pickPlaybackRung({ dataSaver: true, available: [192, 320] }), 192, 'no 128 → lowest available');
  assert.equal(pickPlaybackRung({ available: [320] }), 320);
  assert.equal(pickPlaybackRung({ available: [] }), 192);
  assert.equal(pickPlaybackRung({ available: [64, 128] }), 128, 'invalid rungs are ignored');
});

test('mp3TranscodeArgs targets libmp3lame at the requested bitrate', () => {
  const args = mp3TranscodeArgs('/in.mp3', '/out.part', 192);
  assert.equal(args[args.indexOf('-i') + 1], '/in.mp3');
  assert.equal(args[args.indexOf('-codec:a') + 1], 'libmp3lame');
  assert.equal(args[args.indexOf('-b:a') + 1], '192k');
  assert.equal(args[args.length - 1], '/out.part');
  assert.ok(args.includes('-vn'));
});

test('transcodeMp3 renames the .part file into place and cleans up on failure', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ladder-'));
  const out = path.join(dir, 'deriv.mp3');
  try {
    let seenArgs: string[] = [];
    const okRunner = async (args: string[]) => {
      seenArgs = args;
      await fsp.writeFile(args[args.length - 1], Buffer.alloc(1024, 3));
      return 0;
    };
    await transcodeMp3('/src.flac', out, 128, okRunner);
    assert.equal(seenArgs[seenArgs.length - 1], `${out}.part`);
    assert.equal((await fsp.stat(out)).size, 1024);
    await assert.rejects(() => fsp.stat(`${out}.part`), 'temp file renamed away');

    const failingRunner = async (args: string[]) => {
      await fsp.writeFile(args[args.length - 1], Buffer.from('partial'));
      return 1;
    };
    await assert.rejects(() => transcodeMp3('/src.flac', path.join(dir, 'bad.mp3'), 192, failingRunner), /exited with code 1/);
    await assert.rejects(() => fsp.stat(path.join(dir, 'bad.mp3')));
    await assert.rejects(() => fsp.stat(path.join(dir, 'bad.mp3.part')), 'failed temp file is removed');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
