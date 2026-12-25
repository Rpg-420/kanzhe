import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { summarise, scanRow, resolveImportRoot, LOCAL_MEDIA_PREFIX } from './storage-inventory.mjs';

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

test('summarise counts bytes, duplicates and cap usage from scan entries', () => {
  const a = Buffer.from('same-bytes');
  const b = Buffer.from('other-bytes-longer');
  const entries = [
    { id: '1', slug: 'a', path: '/x/a.mp3', sizeBytes: a.length, ext: '.mp3', sha256: sha(a), status: 'ok' },
    { id: '2', slug: 'b', path: '/x/b.mp3', sizeBytes: a.length, ext: '.mp3', sha256: sha(a), status: 'ok' },
    { id: '3', slug: 'c', path: '/x/c.flac', sizeBytes: b.length, ext: '.flac', sha256: sha(b), status: 'ok' },
    { id: '4', slug: 'd', path: null, sizeBytes: 0, ext: null, sha256: null, status: 'missing' },
    { id: '5', slug: 'e', path: null, sizeBytes: 0, ext: null, sha256: null, status: 'outside-root' },
  ];
  const report = summarise(entries, { capBytes: 10 });
  assert.equal(report.tracks, 5);
  assert.equal(report.filesFound, 3);
  assert.equal(report.missing, 1);
  assert.equal(report.outsideRoot, 1);
  assert.equal(report.totalBytes, a.length * 2 + b.length);
  assert.equal(report.uniqueBytes, a.length + b.length);
  assert.equal(report.duplicateGroups, 1);
  assert.equal(report.duplicateBytes, a.length);
  assert.deepEqual(report.duplicates[0].tracks.map((t) => t.slug), ['a', 'b']);
  assert.equal(report.byExt['.mp3'].files, 2);
  assert.equal(report.byExt['.flac'].bytes, b.length);
  assert.equal(report.cap.overCap, true);
  assert.ok(report.cap.usedPct > 100);
});

test('scanRow hashes a real file, reports a missing one and flags one outside the root', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'inv-root-'));
  const outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'inv-out-'));
  try {
    await fsp.writeFile(path.join(root, 'song.mp3'), 'audio-bytes');
    await fsp.writeFile(path.join(outside, 'secret.mp3'), 'not-archive');
    const realRoot = await fsp.realpath(root);
    const opts = { importRoot: root, hash: true, realRoot };

    const ok = await scanRow({ id: '1', slug: 's1', sourceUrl: path.join(root, 'song.mp3') }, opts);
    assert.equal(ok.status, 'ok');
    assert.equal(ok.sizeBytes, 11);
    assert.equal(ok.ext, '.mp3');
    assert.equal(ok.sha256, sha(Buffer.from('audio-bytes')));

    const missing = await scanRow({ id: '2', slug: 's2', sourceUrl: path.join(root, 'nope.mp3') }, opts);
    assert.equal(missing.status, 'missing');

    const escaped = await scanRow({ id: '3', slug: 's3', sourceUrl: path.join(outside, 'secret.mp3') }, opts);
    assert.equal(escaped.status, 'outside-root');
    assert.equal(escaped.sha256, null);

    // The same bytes under two rows are one duplicate group.
    await fsp.writeFile(path.join(root, 'copy.mp3'), 'audio-bytes');
    const copy = await scanRow({ id: '4', slug: 's4', sourceUrl: path.join(root, 'copy.mp3') }, opts);
    const report = summarise([ok, copy], { capBytes: 1024 });
    assert.equal(report.duplicateGroups, 1);
    assert.equal(report.duplicateBytes, 11);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
    await fsp.rm(outside, { recursive: true, force: true });
  }
});

test('resolveImportRoot honours KANZHE_IMPORT_DIR over the legacy alias and the default', () => {
  assert.equal(resolveImportRoot({ KANZHE_IMPORT_DIR: '/srv/media', KANZHE_IMPORT_ROOT: '/other' }, '/repo'), path.resolve('/srv/media'));
  assert.equal(resolveImportRoot({ KANZHE_IMPORT_ROOT: '/srv/media' }, '/repo'), path.resolve('/srv/media'));
  assert.equal(resolveImportRoot({}, '/repo'), path.resolve('/repo/apps/api/imports'));
  assert.equal(LOCAL_MEDIA_PREFIX, '/api/v1/media/');
});

test('loadEnvFile does not override values already present in the environment', async () => {
  const file = path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'inv-env-')), 'x.env');
  await fsp.writeFile(file, 'KANZHE_TEST_ONLY_A=from-file\nKANZHE_TEST_ONLY_B="quoted value"\nKANZHE_TEST_ONLY_C=\n');
  const { loadEnvFile } = await import('./storage-inventory.mjs');
  const prev = [process.env.KANZHE_TEST_ONLY_A, process.env.KANZHE_TEST_ONLY_B, process.env.KANZHE_TEST_ONLY_C];
  process.env.KANZHE_TEST_ONLY_A = 'already-set';
  delete process.env.KANZHE_TEST_ONLY_B;
  delete process.env.KANZHE_TEST_ONLY_C;
  try {
    loadEnvFile(file);
    assert.equal(process.env.KANZHE_TEST_ONLY_A, 'already-set');
    assert.equal(process.env.KANZHE_TEST_ONLY_B, 'quoted value');
    assert.equal(process.env.KANZHE_TEST_ONLY_C, undefined, 'empty values are ignored, not stored as ""');
  } finally {
    for (const [i, k] of ['KANZHE_TEST_ONLY_A', 'KANZHE_TEST_ONLY_B', 'KANZHE_TEST_ONLY_C'].entries()) {
      if (prev[i] === undefined) delete process.env[k];
      else process.env[k] = prev[i];
    }
  }
});
