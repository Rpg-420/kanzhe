import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { decryptFileChunked, deriveKey, keyIdFor } from './cold-crypto.mjs';
import { buildRecoveryKit } from './recovery-kit.mjs';

test('recovery kit encrypts inputs, keeps only the newest dumps, writes manifest + README without the key', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kit-test-'));
  try {
    const src = path.join(dir, 'src');
    await fsp.mkdir(src);
    const dumps = [];
    for (let i = 1; i <= 4; i += 1) {
      const f = path.join(src, `db-${i}.dump`);
      await fsp.writeFile(f, `dump-${i}-`.repeat(100));
      const t = new Date(Date.now() - (5 - i) * 60_000); // db-4 is newest
      await fsp.utimes(f, t, t);
      dumps.push(f);
    }
    const jsonBackup = path.join(src, 'snapshot.json.enc');
    await fsp.writeFile(jsonBackup, 'snapshot-bytes');
    const storageManifest = path.join(src, 'storage-manifest.json');
    await fsp.writeFile(storageManifest, '{"version":1,"entries":{}}');
    const covers = path.join(src, 'covers.tar.zst');
    await fsp.writeFile(covers, crypto.randomBytes(500));
    const outDir = path.join(dir, 'kit');
    const key = deriveKey('recovery-passphrase-'.repeat(2));

    const result = await buildRecoveryKit({
      outDir, key, dbDumps: dumps, jsonBackups: [jsonBackup],
      storageManifest, coversArchive: covers, maxBytes: 10 * 1024 ** 2,
    });
    assert.equal(result.ok, true);
    assert.equal(result.files.filter((f) => f.kind === 'db-dump').length, 3, 'only the newest 3 dumps are kept');
    assert.ok(result.files.some((f) => f.name === 'db-4.dump.enc'));
    assert.ok(result.files.some((f) => f.kind === 'covers-archive'));
    const manifest = JSON.parse(await fsp.readFile(path.join(outDir, 'kit-manifest.json'), 'utf8'));
    assert.equal(manifest.kind, 'kanzhe-recovery-kit');
    assert.equal(manifest.keyId, keyIdFor(key));
    const readme = await fsp.readFile(path.join(outDir, 'README.txt'), 'utf8');
    assert.match(readme, /cold-crypto\.mjs decrypt/);
    assert.equal(readme.includes('recovery-passphrase'), false, 'README must never contain the key');
    assert.equal(JSON.stringify(manifest).includes('recovery-passphrase'), false);

    // Every *.enc starts with the envelope magic and decrypts back to its source.
    for (const f of result.files) {
      const bytes = await fsp.readFile(path.join(outDir, f.name));
      assert.equal(bytes.subarray(0, 8).toString(), 'KZCOLD1\n');
      const dec = path.join(dir, `${f.name}.out`);
      const meta = await decryptFileChunked(path.join(outDir, f.name), dec, key);
      assert.equal(meta.plainSha256, f.plainSha256);
      const original = await fsp.readFile(path.join(src, f.source));
      assert.deepEqual(await fsp.readFile(dec), original);
    }
    assert.ok(manifest.totalBytes > 0 && manifest.totalBytes === result.totalBytes);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('recovery kit refuses to exceed the size cap', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kit-cap-'));
  try {
    const dump = path.join(dir, 'dump.bin');
    await fsp.writeFile(dump, crypto.randomBytes(200_000));
    const key = deriveKey('k'.repeat(40));
    await assert.rejects(
      () => buildRecoveryKit({ outDir: path.join(dir, 'kit'), key, dbDumps: [dump], maxBytes: 50_000 }),
      /would exceed/,
    );
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('recovery kit tolerates empty inputs and still produces a manifest + README', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kit-empty-'));
  try {
    const key = deriveKey('k'.repeat(40));
    const res = await buildRecoveryKit({ outDir: path.join(dir, 'kit'), key });
    assert.equal(res.files.length, 0);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'kit', 'kit-manifest.json'), 'utf8'));
    assert.deepEqual(manifest.files, []);
    assert.ok(fs.existsSync(path.join(dir, 'kit', 'README.txt')));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
