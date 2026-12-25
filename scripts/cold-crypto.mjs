#!/usr/bin/env node
/**
 * Chunked AES-256-GCM envelope for large cold-copy objects (upload.am Phase 4).
 *
 * Format (all integers big-endian):
 *   MAGIC "KZCOLD1\n"            8 bytes
 *   version u8                   = 1
 *   headerLen u16                length of the JSON header
 *   header JSON                  { v, alg: "aes-256-gcm", keyId, chunkSize, plainSize }
 *   chunk 0..n-1, each:          nonce(12) | ctLen u32 | ciphertext | tag(16)
 *
 * Every chunk authenticates MAGIC + version + header JSON + its own index as
 * AAD, so chunks cannot be reordered, truncated or moved between files/keyIds.
 * The plaintext sha256 is returned by decrypt for manifest verification; the
 * ciphertext sha256 is returned by encrypt (upload.am confirm sends it).
 * Nothing here prints or stores the key.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAGIC = Buffer.from('KZCOLD1\n', 'ascii');
export const VERSION = 1;
export const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024;
const NONCE = 12;
const TAG = 16;

/** Derive a 32-byte key from a passphrase or 32-byte hex/base64 secret. */
export function deriveKey(raw) {
  const value = String(raw ?? '').trim();
  if (!value) throw new Error('a key is required');
  if (/^[0-9a-f]{64}$/i.test(value)) return Buffer.from(value, 'hex');
  if (/^[A-Za-z0-9+/]{43}=?$/.test(value)) {
    const buf = Buffer.from(value, 'base64');
    if (buf.length === 32) return buf;
  }
  return crypto.createHash('sha256').update(value).digest();
}

export function keyIdFor(key) {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function chunkAad(headerBytes, index) {
  const idx = Buffer.alloc(4);
  idx.writeUInt32BE(index, 0);
  return Buffer.concat([MAGIC, Buffer.from([VERSION]), headerBytes, idx]);
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Encrypt `inputPath` to `outputPath` atomically (tmp + rename). Returns the
 * envelope metadata plus both hashes.
 */
export async function encryptFileChunked(inputPath, outputPath, key, opts = {}) {
  const chunkSize = Math.max(1024, Number(opts.chunkSize ?? DEFAULT_CHUNK_SIZE));
  const keyId = opts.keyId ?? keyIdFor(key);
  const st = await fsp.stat(inputPath);
  const plainSize = st.size;
  const header = Buffer.from(JSON.stringify({
    v: VERSION, alg: 'aes-256-gcm', keyId, chunkSize, plainSize,
  }), 'utf8');
  if (header.length > 65535) throw new Error('envelope header too large');
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(header.length, 0);
  const preamble = Buffer.concat([MAGIC, Buffer.from([VERSION]), lenBuf, header]);

  const tmp = `${outputPath}.part-${process.pid}`;
  const out = fs.createWriteStream(tmp, { mode: 0o600 });
  const write = (buf) => new Promise((resolve, reject) => out.write(buf, (err) => (err ? reject(err) : resolve())));
  const plainHash = crypto.createHash('sha256');
  let cipherBytes = 0;
  let chunkCount = 0;
  try {
    await write(preamble);
    cipherBytes += preamble.length;
    const fd = await fsp.open(inputPath, 'r');
    try {
      let index = 0;
      for (;;) {
        const buf = Buffer.alloc(chunkSize);
        const { bytesRead } = await fd.read(buf, 0, chunkSize, null);
        if (bytesRead <= 0) break;
        const plain = buf.subarray(0, bytesRead);
        plainHash.update(plain);
        const nonce = crypto.randomBytes(NONCE);
        const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
        cipher.setAAD(chunkAad(header, index));
        const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
        const tag = cipher.getAuthTag();
        const ctLen = Buffer.alloc(4);
        ctLen.writeUInt32BE(ct.length, 0);
        await write(Buffer.concat([nonce, ctLen, ct, tag]));
        cipherBytes += NONCE + 4 + ct.length + TAG;
        chunkCount += 1;
        index += 1;
      }
    } finally {
      await fd.close();
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    await fsp.rename(tmp, outputPath);
  } catch (err) {
    out.destroy();
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  return {
    keyId,
    chunkSize,
    chunkCount,
    plainSize,
    plainSha256: plainHash.digest('hex'),
    ciphertextSha256: await sha256File(outputPath),
    ciphertextBytes: cipherBytes,
  };
}

/**
 * Decrypt an envelope to `outputPath` (tmp + rename). Throws on any integrity
 * failure, unknown version, wrong keyId or wrong key.
 */
export async function decryptFileChunked(inputPath, outputPath, key, opts = {}) {
  const size = (await fsp.stat(inputPath)).size;
  const fd = await fsp.open(inputPath, 'r');
  let preamble;
  try {
    const fixed = Buffer.alloc(MAGIC.length + 1 + 2);
    const r = await fd.read(fixed, 0, fixed.length, 0);
    if (r.bytesRead < fixed.length || !fixed.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new Error('not a KZCOLD envelope');
    }
    if (fixed[MAGIC.length] !== VERSION) throw new Error(`unsupported envelope version ${fixed[MAGIC.length]}`);
    const headerLen = fixed.readUInt16BE(MAGIC.length + 1);
    const headerBuf = Buffer.alloc(headerLen);
    const hr = await fd.read(headerBuf, 0, headerLen, fixed.length);
    if (hr.bytesRead !== headerLen) throw new Error('truncated envelope header');
    preamble = Buffer.concat([fixed, headerBuf]);
    let header;
    try { header = JSON.parse(headerBuf.toString('utf8')); } catch { throw new Error('corrupt envelope header'); }
    if (header.alg !== 'aes-256-gcm' || header.v !== VERSION) throw new Error('unsupported envelope algorithm');
    const expectedId = opts.requireKeyId ?? keyIdFor(key);
    if (header.keyId !== expectedId) throw new Error(`key id mismatch (envelope ${header.keyId}, key ${expectedId})`);
    const chunkSize = Number(header.chunkSize);
    if (!Number.isInteger(chunkSize) || chunkSize < 1) throw new Error('corrupt chunk size');

    const tmp = `${outputPath}.part-${process.pid}`;
    const out = fs.createWriteStream(tmp, { mode: 0o600 });
    const write = (buf) => new Promise((resolve, reject) => out.write(buf, (err) => (err ? reject(err) : resolve())));
    const plainHash = crypto.createHash('sha256');
    let offset = preamble.length;
    let index = 0;
    let plainBytes = 0;
    try {
      while (offset < size) {
        if (size - offset < NONCE + 4 + TAG) throw new Error('truncated chunk header');
        const head = Buffer.alloc(NONCE + 4);
        await fd.read(head, 0, head.length, offset);
        const nonce = head.subarray(0, NONCE);
        const ctLen = head.readUInt32BE(NONCE);
        if (ctLen > chunkSize + 16 || ctLen < 0) throw new Error('corrupt chunk length');
        if (offset + head.length + ctLen + TAG > size) throw new Error('truncated chunk body');
        const body = Buffer.alloc(ctLen + TAG);
        await fd.read(body, 0, body.length, offset + head.length);
        const ct = body.subarray(0, ctLen);
        const tag = body.subarray(ctLen);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
        decipher.setAAD(chunkAad(headerBuf, index));
        decipher.setAuthTag(tag);
        let plain;
        try {
          plain = Buffer.concat([decipher.update(ct), decipher.final()]);
        } catch {
          throw new Error(`chunk ${index} failed authentication (tampered or wrong key)`);
        }
        if (plain.length > chunkSize) throw new Error('chunk larger than declared chunkSize');
        plainHash.update(plain);
        plainBytes += plain.length;
        await write(plain);
        offset += head.length + body.length;
        index += 1;
      }
      await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
      await fsp.rename(tmp, outputPath);
    } catch (err) {
      out.destroy();
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
    if (header.plainSize !== undefined && Number(header.plainSize) !== plainBytes) {
      throw new Error('plaintext size mismatch');
    }
    return { keyId: header.keyId, plainSize: plainBytes, plainSha256: plainHash.digest('hex'), chunkCount: index, chunkSize };
  } finally {
    await fd.close();
  }
}

async function main() {
  const [mode, input, output] = process.argv.slice(2);
  const key = deriveKey(process.env.KANZHE_COLD_KEY ?? process.env.KANZHE_OFFSITE_KEY);
  if (mode === 'encrypt' && input && output) {
    console.log(JSON.stringify(await encryptFileChunked(input, output, key)));
  } else if (mode === 'decrypt' && input && output) {
    console.log(JSON.stringify(await decryptFileChunked(input, output, key)));
  } else {
    console.error('usage: node scripts/cold-crypto.mjs encrypt|decrypt <input> <output>  (key: KANZHE_COLD_KEY or KANZHE_OFFSITE_KEY)');
    process.exit(1);
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`cold-crypto failed: ${err.message}`);
    process.exit(1);
  });
}
