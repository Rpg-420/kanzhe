import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { diskStatus, pruneStaging } from './policy';

test('pruneStaging removes only stale temp files and leaves real media alone', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'policy-'));
  try {
    const now = Date.now();
    const old = new Date(now - 48 * 3600 * 1000);
    const fresh = new Date(now - 60 * 1000);
    await fsp.writeFile(path.join(dir, 'song.mp3'), 'real media');
    await fsp.writeFile(path.join(dir, 'upload.mp3.part-123'), 'stale part');
    await fsp.utimes(path.join(dir, 'upload.mp3.part-123'), old, old);
    await fsp.writeFile(path.join(dir, '.measure-old'), 'stale measure');
    await fsp.utimes(path.join(dir, '.measure-old'), old, old);
    await fsp.writeFile(path.join(dir, '.measure-fresh'), 'fresh measure');
    await fsp.utimes(path.join(dir, '.measure-fresh'), fresh, fresh);
    await fsp.writeFile(path.join(dir, 'other.tmp'), 'stale tmp');
    await fsp.utimes(path.join(dir, 'other.tmp'), old, old);

    const report = await pruneStaging({ dirs: [dir, path.join(dir, 'missing-dir')], olderThanMs: 24 * 3600 * 1000, now });
    assert.equal(report.scannedDirs, 1);
    assert.equal(report.removed, 3);
    assert.equal(report.bytes, 'stale part'.length + 'stale measure'.length + 'stale tmp'.length);

    const left = (await fsp.readdir(dir)).sort();
    assert.deepEqual(left, ['.measure-fresh', 'song.mp3']);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('diskStatus reports usage for a real directory and null for a missing one', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'policy-disk-'));
  try {
    const status = diskStatus(dir);
    assert.ok(status);
    assert.ok(status.totalBytes > 0);
    assert.ok(status.usedPct >= 0 && status.usedPct <= 100);
    assert.equal(typeof status.low, 'boolean');
    assert.equal(diskStatus(path.join(dir, 'nope', 'deeper')), null);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
