import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup, restore, status } from './offsite-backup.mjs';

test('offsite backup encrypts, verifies, restores, enforces RPO/RTO and rejects tampering', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanzhe-offsite-'));
  try {
    const source = path.join(dir, 'db.sql.gz');
    const dest = path.join(dir, 'offsite');
    const restored = path.join(dir, 'restored.sql.gz');
    const keyFile = path.join(dir, 'key');
    fs.writeFileSync(source, 'backup-content-'.repeat(100));
    fs.writeFileSync(keyFile, 'k'.repeat(48));
    const env = { KANZHE_OFFSITE_KEY_FILE: keyFile };
    const result = await backup({ source, dest }, env);
    assert.equal(result.ok, true);
    assert.equal(fs.existsSync(path.join(dest, result.name)), true);
    const manifest = JSON.parse(fs.readFileSync(path.join(dest, 'manifest.json'), 'utf8'));
    assert.equal(manifest.latest.name, result.name);
    assert.equal(manifest.latest.restoreVerifyMs >= 0, true);
    const statusResult = await status({ dest }, env);
    assert.equal(statusResult.ok, true);
    assert.equal(statusResult.ageSeconds <= 5, true);
    await restore({ restore: path.join(dest, result.name), out: restored }, env);
    assert.deepEqual(fs.readFileSync(restored), fs.readFileSync(source));
    const tampered = path.join(dir, 'tampered.enc');
    const bytes = fs.readFileSync(path.join(dest, result.name));
    bytes[bytes.length - 1] ^= 0xff;
    fs.writeFileSync(tampered, bytes);
    await assert.rejects(() => restore({ restore: tampered, out: restored + '.bad' }, env));
    await assert.rejects(() => backup({ source, dest }, { KANZHE_OFFSITE_KEY_FILE: path.join(dir, 'missing') }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


function fakeS3() {
  const objects = new Map();
  class PutObjectCommand { constructor(input) { this.input = input; } }
  class GetObjectCommand { constructor(input) { this.input = input; } }
  class HeadObjectCommand { constructor(input) { this.input = input; } }
  class DeleteObjectCommand { constructor(input) { this.input = input; } }
  const notFound = () => Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
  const client = {
    async send(cmd) {
      const id = `${cmd.input.Bucket}/${cmd.input.Key ?? ''}`;
      const name = cmd.constructor.name;
      if (name === 'PutObjectCommand') { objects.set(id, Buffer.from(cmd.input.Body)); return {}; }
      if (name === 'GetObjectCommand') {
        if (!objects.has(id)) throw notFound();
        const data = objects.get(id);
        return { Body: (async function* () { yield data; })() };
      }
      if (name === 'HeadObjectCommand') {
        if (!objects.has(id)) throw notFound();
        return { ContentLength: objects.get(id).length };
      }
      if (name === 'DeleteObjectCommand') { objects.delete(id); return {}; }
      throw new Error(`unexpected command ${name}`);
    },
  };
  return { sdk: { PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand }, client, objects };
}

test('s3:// destination encrypts, uploads, keeps a manifest, restores and prunes old entries', async () => {
  const s3 = fakeS3();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanzhe-offsite-s3-'));
  try {
    const source = path.join(dir, 'db.sql.gz');
    const restored = path.join(dir, 'restored.sql.gz');
    fs.writeFileSync(source, 's3-backup-content-'.repeat(80));
    const env = { KANZHE_OFFSITE_KEY: 's'.repeat(48), KANZHE_OFFSITE_KEEP: '2' };
    const dest = 's3://kanzhe-kit/offsite';
    const deps = { s3 };

    const first = await backup({ source, dest }, env, deps);
    assert.equal(first.ok, true);
    assert.equal(first.dest, 's3');
    assert.ok(s3.objects.has(`kanzhe-kit/offsite/${first.name}`));
    assert.ok(s3.objects.has('kanzhe-kit/offsite/manifest.json'));

    const st = await status({ dest }, env, deps);
    assert.equal(st.ok, true);
    assert.equal(st.latest, first.name);

    await restore({ restore: `s3://kanzhe-kit/offsite/${first.name}`, out: restored }, env, deps);
    assert.deepEqual(fs.readFileSync(restored), fs.readFileSync(source));

    // A third backup prunes beyond keep=2.
    await new Promise((r) => setTimeout(r, 5));
    const second = await backup({ source, dest }, env, deps);
    await new Promise((r) => setTimeout(r, 5));
    const third = await backup({ source, dest }, env, deps);
    const manifest = JSON.parse(s3.objects.get('kanzhe-kit/offsite/manifest.json').toString('utf8'));
    assert.equal(manifest.entries.length, 2);
    assert.equal(manifest.latest.name, third.name);
    assert.equal(s3.objects.has(`kanzhe-kit/offsite/${first.name}`), false, 'oldest object is deleted');
    assert.ok(s3.objects.has(`kanzhe-kit/offsite/${second.name}`));

    await assert.rejects(() => backup({ source, dest: 's3://kanzhe-kit/offsite' }, { KANZHE_OFFSITE_KEY: 's'.repeat(48) }, {}), /OFFSITE_S3_/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
