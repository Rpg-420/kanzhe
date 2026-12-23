import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { decryptFileChunked, deriveKey, encryptFileChunked, keyIdFor } from './cold-crypto.mjs';

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

test('chunked AES-GCM round-trips a multi-chunk file and reports hashes', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'coldcrypto-'));
  try {
    const plain = crypto.randomBytes(5000);
    const src = path.join(dir, 'src.bin');
    const enc = path.join(dir, 'src.enc');
    const dec = path.join(dir, 'dec.bin');
    await fsp.writeFile(src, plain);
    const key = deriveKey('correct horse battery staple');
    const meta = await encryptFileChunked(src, enc, key, { chunkSize: 1024 });
    assert.equal(meta.chunkCount, 5);
    assert.equal(meta.plainSize, plain.length);
    assert.equal(meta.plainSha256, sha(plain));
    assert.equal(meta.ciphertextSha256, sha(await fsp.readFile(enc)));
    assert.equal(meta.keyId, keyIdFor(key));
    assert.equal(meta.keyId.length, 16);

    const out = await decryptFileChunked(enc, dec, key);
    assert.equal(out.plainSha256, sha(plain));
    assert.equal(out.plainSize, plain.length);
    assert.deepEqual(await fsp.readFile(dec), plain);
    // The envelope must not equal plaintext and must start with the magic.
    assert.equal((await fsp.readFile(enc)).subarray(0, 8).toString(), 'KZCOLD1\n');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('tampering, wrong key, wrong keyId and truncation are rejected', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'coldcrypto-'));
  try {
    const src = path.join(dir, 'src.bin');
    const enc = path.join(dir, 'src.enc');
    await fsp.writeFile(src, crypto.randomBytes(3000));
    const key = deriveKey('a'.repeat(48));
    await encryptFileChunked(src, enc, key, { chunkSize: 1024 });
    const bytes = await fsp.readFile(enc);

    const wrongKey = path.join(dir, 'wrong-key.enc');
    await fsp.writeFile(wrongKey, bytes);
    await assert.rejects(() => decryptFileChunked(wrongKey, path.join(dir, 'o1'), deriveKey('b'.repeat(48))), /key id mismatch/);

    const tampered = path.join(dir, 'tampered.enc');
    const copy = Buffer.from(bytes);
    copy[copy.length - 20] ^= 0xff; // inside the last chunk's ciphertext/tag
    await fsp.writeFile(tampered, copy);
    await assert.rejects(() => decryptFileChunked(tampered, path.join(dir, 'o2'), key), /failed authentication|truncated|corrupt/);

    const truncated = path.join(dir, 'trunc.enc');
    await fsp.writeFile(truncated, bytes.subarray(0, bytes.length - 7));
    await assert.rejects(() => decryptFileChunked(truncated, path.join(dir, 'o3'), key), /corrupt|truncated|authentication/);

    const notOurs = path.join(dir, 'plain.bin');
    await fsp.writeFile(notOurs, 'hello');
    await assert.rejects(() => decryptFileChunked(notOurs, path.join(dir, 'o4'), key), /not a KZCOLD envelope/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('chunk reordering is rejected because the chunk index is authenticated', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'coldcrypto-'));
  try {
    const src = path.join(dir, 'src.bin');
    const enc = path.join(dir, 'src.enc');
    await fsp.writeFile(src, Buffer.alloc(2048, 7));
    const key = deriveKey('k'.repeat(40));
    await encryptFileChunked(src, enc, key, { chunkSize: 1024 });
    const bytes = await fsp.readFile(enc);
    // Locate chunk boundaries: header + two chunks of 12+4+1024+16 each.
    const magicInfo = await decryptFileChunked(enc, path.join(dir, 'x'), key, {});
    assert.equal(magicInfo.chunkCount, 2);
    const headerLen = bytes.readUInt16BE(9);
    const preamble = 8 + 1 + 2 + headerLen;
    const chunkLen = 12 + 4 + 1024 + 16;
    const swapped = Buffer.concat([
      bytes.subarray(0, preamble),
      bytes.subarray(preamble + chunkLen, preamble + 2 * chunkLen),
      bytes.subarray(preamble, preamble + chunkLen),
    ]);
    const swappedFile = path.join(dir, 'swapped.enc');
    await fsp.writeFile(swappedFile, swapped);
    await assert.rejects(() => decryptFileChunked(swappedFile, path.join(dir, 'out'), key), /failed authentication/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('deriveKey accepts hex, base64 and passphrases deterministically', () => {
  const hex = 'ab'.repeat(32);
  assert.equal(deriveKey(hex).length, 32);
  assert.deepEqual(deriveKey(hex), Buffer.from(hex, 'hex'));
  const b64 = Buffer.alloc(32, 5).toString('base64');
  assert.deepEqual(deriveKey(b64), Buffer.alloc(32, 5));
  assert.deepEqual(deriveKey('pass'), deriveKey('pass'));
  assert.throws(() => deriveKey(''), /key is required/);
});
