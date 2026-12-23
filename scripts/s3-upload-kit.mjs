#!/usr/bin/env node
/**
 * Upload a directory of already-encrypted recovery-kit files to S3 and prune
 * old dated kit prefixes. Uses OFFSITE_S3_* or the MEDIA_ARVAN_S3_* env the API
 * container already has; never logs credentials.
 *
 * Usage:
 *   node scripts/s3-upload-kit.mjs --dir <dir> --dest s3://bucket/recovery-kit/YYYY-MM-DD --keep 7
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i += 1; }
  }
  return out;
}

async function resolveS3(env) {
  const endpoint = (env.OFFSITE_S3_ENDPOINT ?? env.MEDIA_ARVAN_S3_ENDPOINT ?? '').trim();
  const accessKeyId = (env.OFFSITE_S3_ACCESS_KEY ?? env.MEDIA_ARVAN_S3_ACCESS_KEY ?? '').trim();
  const secretAccessKey = (env.OFFSITE_S3_SECRET_KEY ?? env.MEDIA_ARVAN_S3_SECRET_KEY ?? '').trim();
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error('OFFSITE_S3_* or MEDIA_ARVAN_S3_* credentials are required');
  }
  const rawForce = env.OFFSITE_S3_FORCE_PATH_STYLE ?? env.MEDIA_ARVAN_S3_FORCE_PATH_STYLE ?? 'true';
  const forcePathStyle = !['0', 'false', 'no', 'off'].includes(String(rawForce).trim().toLowerCase());
  const sdk = await import('@aws-sdk/client-s3');
  const client = new sdk.S3Client({
    endpoint,
    region: (env.OFFSITE_S3_REGION ?? env.MEDIA_ARVAN_S3_REGION ?? '').trim() || 'us-east-1',
    forcePathStyle,
    credentials: { accessKeyId, secretAccessKey },
  });
  return { sdk, client };
}

function contentTypeFor(name) {
  if (name.endsWith('.json')) return 'application/json';
  if (name.endsWith('.txt')) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

async function pruneOldKits(s3, bucket, parentPrefix, keep) {
  // parentPrefix like 'recovery-kit'; dated prefixes are recovery-kit/YYYY-MM-DD/...
  const dates = new Set();
  let token;
  do {
    const res = await s3.client.send(new s3.sdk.ListObjectsV2Command({
      Bucket: bucket,
      Prefix: `${parentPrefix}/`,
      ContinuationToken: token,
    }));
    for (const obj of res.Contents ?? []) {
      if (!obj.Key) continue;
      const rest = obj.Key.slice(parentPrefix.length + 1);
      const date = rest.split('/')[0];
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) dates.add(date);
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  const sorted = [...dates].sort();
  const remove = sorted.slice(0, Math.max(0, sorted.length - keep));
  let deleted = 0;
  for (const date of remove) {
    const prefix = `${parentPrefix}/${date}/`;
    let t2;
    do {
      const listed = await s3.client.send(new s3.sdk.ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: t2 }));
      const keys = (listed.Contents ?? []).map((o) => ({ Key: o.Key })).filter((o) => o.Key);
      if (keys.length > 0) {
        await s3.client.send(new s3.sdk.DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys, Quiet: true } }));
        deleted += keys.length;
      }
      t2 = listed.IsTruncated ? listed.NextContinuationToken : undefined;
    } while (t2);
  }
  return { removedDates: remove, deletedObjects: deleted };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir || !args.dest || !String(args.dest).startsWith('s3://')) {
    console.error('usage: s3-upload-kit.mjs --dir <dir> --dest s3://bucket/prefix/YYYY-MM-DD [--keep N]');
    process.exit(2);
  }
  const m = /^s3:\/\/([^/]+)\/(.+)$/.exec(String(args.dest));
  if (!m) throw new Error('dest must look like s3://bucket/key-prefix');
  const bucket = m[1];
  const prefix = m[2].replace(/\/+$/, '');
  const dir = path.resolve(String(args.dir));
  const s3 = await resolveS3(process.env);
  const names = (await fsp.readdir(dir)).filter((n) => {
    try { return fs.statSync(path.join(dir, n)).isFile(); } catch { return false; }
  }).sort();
  let totalBytes = 0;
  for (const name of names) {
    const file = path.join(dir, name);
    const body = await fsp.readFile(file);
    totalBytes += body.length;
    await s3.client.send(new s3.sdk.PutObjectCommand({
      Bucket: bucket, Key: `${prefix}/${name}`, Body: body, ContentLength: body.length, ContentType: contentTypeFor(name),
    }));
  }
  const keep = Number(args.keep ?? 0);
  let prune = null;
  const parent = prefix.split('/').slice(0, -1).join('/');
  const leaf = prefix.split('/').pop();
  if (keep > 0 && parent && /^\d{4}-\d{2}-\d{2}$/.test(leaf)) {
    prune = await pruneOldKits(s3, bucket, parent, keep);
  }
  console.log(JSON.stringify({ ok: true, bucket, prefix, files: names.length, bytes: totalBytes, prune }));
}

main().catch((err) => {
  console.error(`s3-upload-kit failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
