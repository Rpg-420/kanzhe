#!/usr/bin/env node
/**
 * Encrypted offsite backup helper.
 *
 * Modes:
 *   node scripts/offsite-backup.mjs --source <file> --dest <dir>
 *   node scripts/offsite-backup.mjs --restore <file.enc> --out <file>
 *   node scripts/offsite-backup.mjs --status --dest <dir>
 *
 * The destination should be a trusted volume on another host/mount. The key is
 * supplied out-of-band with KANZHE_OFFSITE_KEY (>= 32 chars) or
 * KANZHE_OFFSITE_KEY_FILE; it is never written into a backup or manifest.
 * Envelope: "KZOFFS1\n" + 12-byte IV + AES-256-GCM ciphertext + 16-byte tag.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

const MAGIC = Buffer.from('KZOFFS1\n', 'ascii');
const IV_BYTES = 12;
const TAG_BYTES = 16;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i += 1; }
  }
  return out;
}

function loadKey(args, env) {
  let raw = env.KANZHE_OFFSITE_KEY ?? '';
  const keyFile = args['key-file'] ?? env.KANZHE_OFFSITE_KEY_FILE;
  if (!raw && keyFile) raw = fs.readFileSync(String(keyFile), 'utf8').trim();
  if (!raw || raw.length < 32) throw new Error('KANZHE_OFFSITE_KEY (>= 32 chars) or KANZHE_OFFSITE_KEY_FILE is required');
  return crypto.createHash('sha256').update(raw).digest();
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function encryptFile(source, destination, key) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const tmp = `${destination}.tmp-${process.pid}`;
  const out = fs.createWriteStream(tmp, { mode: 0o600 });
  out.write(MAGIC);
  out.write(iv);
  await pipeline(fs.createReadStream(source), cipher, out, { end: false });
  await new Promise((resolve, reject) => {
    out.end(cipher.getAuthTag(), (err) => (err ? reject(err) : resolve()));
  });
  fs.renameSync(tmp, destination);
}

async function decryptFile(source, destination, key) {
  const stat = fs.statSync(source);
  if (stat.size < MAGIC.length + IV_BYTES + TAG_BYTES) throw new Error('encrypted file is truncated');
  const fd = fs.openSync(source, 'r');
  const header = Buffer.alloc(MAGIC.length);
  const iv = Buffer.alloc(IV_BYTES);
  const tag = Buffer.alloc(TAG_BYTES);
  fs.readSync(fd, header, 0, header.length, 0);
  fs.readSync(fd, iv, 0, iv.length, MAGIC.length);
  fs.readSync(fd, tag, 0, tag.length, stat.size - TAG_BYTES);
  fs.closeSync(fd);
  if (!header.equals(MAGIC)) throw new Error('not a Kanzhe offsite backup envelope');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const tmp = `${destination}.tmp-${process.pid}`;
  await pipeline(
    fs.createReadStream(source, { start: MAGIC.length + IV_BYTES, end: stat.size - TAG_BYTES - 1 }),
    decipher,
    fs.createWriteStream(tmp, { mode: 0o600 }),
  );
  fs.renameSync(tmp, destination);
}

function readManifest(destDir) {
  const file = path.join(destDir, 'manifest.json');
  if (!fs.existsSync(file)) return { version: 1, entries: [] };
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed.entries)) parsed.entries = [];
  return parsed;
}

function writeManifest(destDir, manifest) {
  const file = path.join(destDir, 'manifest.json');
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2));
  fs.renameSync(tmp, file);
}

function parseS3Dest(dest) {
  const m = /^s3:\/\/([^/]+)(?:\/(.*))?$/.exec(dest);
  if (!m) throw new Error('s3 destination must look like s3://bucket/prefix');
  return { bucket: m[1], prefix: (m[2] ?? '').replace(/^\/+|\/+$/g, '') };
}

/** Build an S3 client from OFFSITE_S3_* env; tests inject deps.s3 instead. */
async function resolveS3(env, deps) {
  if (deps?.s3) return deps.s3;
  // Dedicated OFFSITE_S3_* wins; otherwise reuse the Arvan bucket credentials
  // the API container already carries (MEDIA_ARVAN_S3_*), so nightly jobs need
  // no duplicated secret set in the compose environment.
  const endpoint = (env.OFFSITE_S3_ENDPOINT ?? env.MEDIA_ARVAN_S3_ENDPOINT ?? '').trim();
  const bucketCreds = {
    accessKeyId: (env.OFFSITE_S3_ACCESS_KEY ?? env.MEDIA_ARVAN_S3_ACCESS_KEY ?? '').trim(),
    secretAccessKey: (env.OFFSITE_S3_SECRET_KEY ?? env.MEDIA_ARVAN_S3_SECRET_KEY ?? '').trim(),
  };
  if (!endpoint || !bucketCreds.accessKeyId || !bucketCreds.secretAccessKey) {
    throw new Error('OFFSITE_S3_* (or MEDIA_ARVAN_S3_*) credentials are required for s3:// destinations');
  }
  const sdk = await import('@aws-sdk/client-s3');
  const forcePathStyleRaw = env.OFFSITE_S3_FORCE_PATH_STYLE ?? env.MEDIA_ARVAN_S3_FORCE_PATH_STYLE ?? 'true';
  const forcePathStyle = !['0', 'false', 'no', 'off'].includes(String(forcePathStyleRaw).trim().toLowerCase());
  const client = new sdk.S3Client({
    endpoint,
    region: (env.OFFSITE_S3_REGION ?? env.MEDIA_ARVAN_S3_REGION ?? '').trim() || 'us-east-1',
    forcePathStyle,
    credentials: bucketCreds,
  });
  return { sdk, client };
}

function s3Key(prefix, name) {
  return prefix ? `${prefix}/${name}` : name;
}

async function s3GetJson(s3, bucket, key, fallback) {
  try {
    const res = await s3.client.send(new s3.sdk.GetObjectCommand({ Bucket: bucket, Key: key }));
    const chunks = [];
    for await (const c of res.Body ?? []) chunks.push(Buffer.from(c));
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (parsed && Array.isArray(parsed.entries)) return parsed;
  } catch { /* missing/corrupt manifest → start fresh */ }
  return fallback;
}

async function s3PutJson(s3, bucket, key, value) {
  const body = Buffer.from(JSON.stringify(value, null, 2));
  await s3.client.send(new s3.sdk.PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentLength: body.length, ContentType: 'application/json' }));
}

async function s3DownloadToFile(s3, bucket, key, dest) {
  const res = await s3.client.send(new s3.sdk.GetObjectCommand({ Bucket: bucket, Key: key }));
  const out = fs.createWriteStream(dest, { mode: 0o600 });
  try {
    for await (const chunk of res.Body ?? []) {
      await new Promise((resolve, reject) => out.write(chunk, (err) => (err ? reject(err) : resolve())));
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
  } catch (err) {
    out.destroy();
    throw err;
  }
}

async function s3ObjExists(s3, bucket, key) {
  try {
    await s3.client.send(new s3.sdk.HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (err) {
    if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NotFound') return false;
    throw err;
  }
}

async function backupToS3(args, env, dest, deps) {
  const s3 = await resolveS3(env, deps);
  const { bucket, prefix } = parseS3Dest(dest);
  const source = args.source;
  const key = loadKey(args, env);
  const sourceSha = await sha256File(source);
  const base = path.basename(source);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `${stamp}-${base}.enc`;
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kanzhe-offsite-s3-'));
  const localEnc = path.join(workDir, name);
  try {
    await encryptFile(source, localEnc, key);
    // Verify the encrypted copy decrypts to the exact source before upload.
    const verifyStart = Date.now();
    const verifyPath = path.join(workDir, 'verify.out');
    await decryptFile(localEnc, verifyPath, key);
    if ((await sha256File(verifyPath)) !== sourceSha) throw new Error('restore verification hash mismatch');
    const restoreVerifyMs = Date.now() - verifyStart;
    const encryptedSha = await sha256File(localEnc);
    const bytes = fs.statSync(localEnc).size;
    const body = await fsp.readFile(localEnc);
    await s3.client.send(new s3.sdk.PutObjectCommand({
      Bucket: bucket, Key: s3Key(prefix, name), Body: body, ContentLength: bytes,
      ContentType: 'application/octet-stream',
    }));
    if (!(await s3ObjExists(s3, bucket, s3Key(prefix, name)))) throw new Error('uploaded offsite object is not visible in the bucket');

    const manifestKey = s3Key(prefix, 'manifest.json');
    const manifest = await s3GetJson(s3, bucket, manifestKey, { version: 1, entries: [] });
    manifest.entries = manifest.entries.filter((e) => e.name !== name);
    manifest.entries.unshift({
      name, source: base, sourceSha256: sourceSha, encryptedSha256: encryptedSha, bytes,
      sourceMtimeMs: fs.statSync(source).mtimeMs, encryptedAt: new Date().toISOString(), restoreVerifyMs,
    });
    const keep = Math.max(1, Number(args.keep ?? env.KANZHE_OFFSITE_KEEP ?? 7));
    const removed = manifest.entries.slice(keep);
    manifest.entries = manifest.entries.slice(0, keep);
    manifest.latest = manifest.entries[0];
    await s3PutJson(s3, bucket, manifestKey, manifest);
    for (const old of removed) {
      await s3.client.send(new s3.sdk.DeleteObjectCommand({ Bucket: bucket, Key: s3Key(prefix, old.name) }));
    }
    return { ok: true, name, dest: 's3', bytes, encryptedSha256: encryptedSha, restoreVerifyMs, kept: manifest.entries.length };
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function backup(args, env, deps = {}) {
  const source = args.source;
  if (!source || !fs.existsSync(source)) throw new Error('--source must point to an existing backup file');
  const destDir = args.dest ?? env.KANZHE_OFFSITE_DIR;
  if (!destDir) throw new Error('--dest or KANZHE_OFFSITE_DIR is required');
  if (destDir.startsWith('s3://')) return backupToS3(args, env, destDir, deps);
  if (destDir.includes('://') && !destDir.startsWith('file://')) throw new Error('unsupported offsite destination (use a directory or s3://bucket/prefix)');
  fs.mkdirSync(destDir, { recursive: true });
  const key = loadKey(args, env);
  const sourceSha = await sha256File(source);
  const base = path.basename(source);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `${stamp}-${base}.enc`;
  const dest = path.join(destDir, name);
  await encryptFile(source, dest, key);

  // Verify the encrypted copy decrypts to the exact source before recording it.
  const verifyStart = Date.now();
  const verifyPath = `${dest}.verify-${process.pid}`;
  try {
    await decryptFile(dest, verifyPath, key);
    const restoredSha = await sha256File(verifyPath);
    if (restoredSha !== sourceSha) throw new Error('restore verification hash mismatch');
  } finally {
    fs.rmSync(verifyPath, { force: true });
  }
  const restoreVerifyMs = Date.now() - verifyStart;
  const encryptedSha = await sha256File(dest);

  const manifest = readManifest(destDir);
  manifest.entries = manifest.entries.filter((entry) => entry.name !== name);
  manifest.entries.unshift({
    name,
    source: base,
    sourceSha256: sourceSha,
    encryptedSha256: encryptedSha,
    bytes: fs.statSync(dest).size,
    sourceMtimeMs: fs.statSync(source).mtimeMs,
    encryptedAt: new Date().toISOString(),
    restoreVerifyMs,
  });
  const keep = Math.max(1, Number(args.keep ?? env.KANZHE_OFFSITE_KEEP ?? 7));
  const removed = manifest.entries.slice(keep);
  manifest.entries = manifest.entries.slice(0, keep);
  manifest.latest = manifest.entries[0];
  writeManifest(destDir, manifest);
  for (const old of removed) fs.rmSync(path.join(destDir, old.name), { force: true });
  return { ok: true, name, bytes: manifest.latest.bytes, encryptedSha256: encryptedSha, restoreVerifyMs, kept: manifest.entries.length };
}

async function restore(args, env, deps = {}) {
  const source = args.restore;
  const out = args.out;
  if (!source || !out) throw new Error('--restore and --out are required');
  const key = loadKey(args, env);
  if (source.startsWith('s3://')) {
    const s3 = await resolveS3(env, deps);
    const { bucket, prefix } = parseS3Dest(source);
    const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'kanzhe-offsite-restore-'));
    const local = path.join(work, 'download.enc');
    try {
      // s3://bucket/prefix/name.enc → key is everything after the bucket.
      const m = /^s3:\/\/([^/]+)\/(.+)$/.exec(source);
      if (!m) throw new Error('s3 restore needs an object key: s3://bucket/prefix/<name>.enc');
      await s3DownloadToFile(s3, bucket, m[2], local);
      await decryptFile(local, out, key);
      return { ok: true, out, sha256: await sha256File(out), prefix };
    } finally {
      await fsp.rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  await decryptFile(source, out, key);
  return { ok: true, out, sha256: await sha256File(out) };
}

function statusResult(latest, exists, args, env) {
  if (!latest) return { ok: false, error: 'no offsite backup recorded', ageSeconds: null };
  const ageSeconds = Math.max(0, Math.round((Date.now() - Date.parse(latest.encryptedAt)) / 1000));
  const maxAgeSeconds = Math.round(Number(args['max-age-hours'] ?? env.KANZHE_OFFSITE_MAX_AGE_HOURS ?? 26) * 3600);
  const maxRtoSeconds = Math.round(Number(args['max-rto-seconds'] ?? env.KANZHE_OFFSITE_MAX_RTO_SECONDS ?? 900));
  const rtoSeconds = Math.round((latest.restoreVerifyMs ?? 0) / 1000);
  return {
    ok: ageSeconds <= maxAgeSeconds && rtoSeconds <= maxRtoSeconds && exists,
    latest: latest.name,
    bytes: latest.bytes,
    ageSeconds,
    maxAgeSeconds,
    restoreVerifySeconds: rtoSeconds,
    maxRtoSeconds,
    encryptedSha256: latest.encryptedSha256,
  };
}

async function status(args, env, deps = {}) {
  const destDir = args.dest ?? env.KANZHE_OFFSITE_DIR;
  if (!destDir) throw new Error('--dest or KANZHE_OFFSITE_DIR is required');
  if (destDir.startsWith('s3://')) {
    const s3 = await resolveS3(env, deps);
    const { bucket, prefix } = parseS3Dest(destDir);
    const manifest = await s3GetJson(s3, bucket, s3Key(prefix, 'manifest.json'), { entries: [] });
    const latest = manifest.latest ?? manifest.entries[0];
    const exists = latest ? await s3ObjExists(s3, bucket, s3Key(prefix, latest.name)) : false;
    return statusResult(latest, exists, args, env);
  }
  const manifest = readManifest(destDir);
  const latest = manifest.latest ?? manifest.entries[0];
  return statusResult(latest, latest ? fs.existsSync(path.join(destDir, latest.name)) : false, args, env);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = parseArgs(process.argv.slice(2));
  const env = process.env;
  let result;
  try {
    if (args.restore) result = await restore(args, env);
    else if (args.status) result = await status(args, env);
    else result = await backup(args, env);
  } catch (err) {
    console.error(`offsite-backup FAILED: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  console.log(JSON.stringify(result));
  if (result.ok === false) process.exit(1);
}

export { backup, restore, status, parseArgs, encryptFile, decryptFile, parseS3Dest };
