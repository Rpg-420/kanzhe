#!/usr/bin/env node
/**
 * Storage doctor — a JSON matrix of configuration readiness for the media
 * storage plan (docs/STORAGE-CDN-PLAN-FA.md). It never prints or returns a
 * secret value: only variable names, booleans and reasons.
 *
 * Phase 0 scope: env validation + local filesystem checks. Live probes (FTPS
 * PWD/LIST/PUT/HEAD/RNTO/DELETE, S3 put/get/delete, upload.am GET /api/v1/me,
 * HEAD on the Hot/CDN base) are added in Phase 1 behind the same matrix shape,
 * so this output stays stable.
 *
 * Usage: node scripts/storage-doctor.mjs [--json]
 * Exit:  0 when nothing failed (skips are fine), 1 on a real failure.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { loadEnvFile, resolveImportRoot } from './storage-inventory.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The storage env variables and which backend requires them (names only). */
export const ENV_GROUPS = {
  hot: {
    required: ['MEDIA_HOT_FTP_HOST', 'MEDIA_HOT_FTP_USER', 'MEDIA_HOT_FTP_PASS', 'MEDIA_HOT_PUBLIC_BASE'],
    optional: [
      'MEDIA_HOT_FTP_PORT', 'MEDIA_HOT_FTP_ROOT', 'MEDIA_HOT_FTP_TLS', 'MEDIA_HOT_FTP_CONCURRENCY',
      'MEDIA_HOT_DIRECT_BASE', 'MEDIA_COVER_PUBLIC_BASE',
    ],
  },
  master: {
    required: ['MEDIA_MASTER_S3_ENDPOINT', 'MEDIA_MASTER_S3_BUCKET', 'MEDIA_MASTER_S3_ACCESS_KEY', 'MEDIA_MASTER_S3_SECRET_KEY'],
    optional: ['MEDIA_MASTER_S3_REGION', 'MEDIA_MASTER_S3_FORCE_PATH_STYLE'],
  },
  arvan: {
    required: ['MEDIA_ARVAN_S3_ENDPOINT', 'MEDIA_ARVAN_S3_BUCKET', 'MEDIA_ARVAN_S3_ACCESS_KEY', 'MEDIA_ARVAN_S3_SECRET_KEY'],
    optional: ['MEDIA_ARVAN_S3_REGION'],
  },
  cold: {
    required: [],
    optional: ['MEDIA_COLD_UPLOADAM_ENDPOINT', 'MEDIA_COLD_UPLOADAM_TOKEN_ACC1', 'MEDIA_COLD_UPLOADAM_TOKEN_ACC2', 'MEDIA_COLD_UPLOADAM_TOKEN_ACC3'],
  },
  global: {
    required: [],
    optional: ['MEDIA_STORAGE_MODE', 'MEDIA_HOT_ENABLED', 'MEDIA_LOCAL_ROOT', 'MEDIA_UPLOAD_CONCURRENCY', 'MEDIA_VERIFY_SAMPLE_PCT', 'MEDIA_BANDWIDTH_METER'],
  },
};

const present = (env, name) => typeof env[name] === 'string' && env[name].trim().length > 0;

/** Required/optional variable presence for one backend group. */
export function envGroupCheck(env, group, name) {
  const spec = ENV_GROUPS[group];
  const have = (list) => list.filter((v) => present(env, v));
  const missingRequired = spec.required.filter((v) => !present(env, v));
  const haveOptional = have(spec.optional);
  const anySet = have(spec.required).length > 0 || haveOptional.length > 0;
  let status = 'skip';
  if (spec.required.length > 0) {
    if (!anySet) status = 'skip';
    else if (missingRequired.length === 0) status = 'ok';
    else status = 'missing';
  } else {
    status = haveOptional.length > 0 ? 'ok' : 'skip';
  }
  return {
    backend: name,
    check: 'env',
    status,
    required: spec.required,
    missing: missingRequired,
    present: [...have(spec.required), ...haveOptional],
  };
}

function urlShapeCheck(name, value) {
  if (!present({ v: value }, 'v')) return null;
  try {
    const u = new URL(value);
    const ok = u.protocol === 'https:' || u.protocol === 'http:';
    return { backend: name, check: 'env.url', status: ok ? 'ok' : 'fail', detail: ok ? u.protocol : 'not http(s)' };
  } catch {
    return { backend: name, check: 'env.url', status: 'fail', detail: 'unparseable URL' };
  }
}

/** Run every check. Pure over `env` + `root` (no network in Phase 0). */
export function runChecks({ env = process.env, root = ROOT } = {}) {
  const checks = [];
  checks.push(envGroupCheck(env, 'global', 'global'));
  checks.push(envGroupCheck(env, 'hot', 'hot.ftp'));
  if (present(env, 'MEDIA_HOT_FTP_PORT') && !/^\d{1,5}$/.test(env.MEDIA_HOT_FTP_PORT.trim())) {
    checks.push({ backend: 'hot.ftp', check: 'env.port', status: 'fail', detail: 'MEDIA_HOT_FTP_PORT must be numeric' });
  }
  for (const key of ['MEDIA_HOT_PUBLIC_BASE', 'MEDIA_HOT_DIRECT_BASE', 'MEDIA_COVER_PUBLIC_BASE']) {
    const c = urlShapeCheck('hot.publicBase', env[key]);
    if (c) {
      c.detail = `${key}: ${c.detail}`;
      checks.push(c);
    }
  }
  checks.push(envGroupCheck(env, 'master', 'master.s3'));
  const masterEndpoint = urlShapeCheck('master.s3', env.MEDIA_MASTER_S3_ENDPOINT);
  if (masterEndpoint) checks.push(masterEndpoint);
  checks.push(envGroupCheck(env, 'arvan', 'arvan.s3'));
  const arvanEndpoint = urlShapeCheck('arvan.s3', env.MEDIA_ARVAN_S3_ENDPOINT);
  if (arvanEndpoint) checks.push(arvanEndpoint);
  checks.push(envGroupCheck(env, 'cold', 'cold.uploadam'));
  const accCount = ['MEDIA_COLD_UPLOADAM_TOKEN_ACC1', 'MEDIA_COLD_UPLOADAM_TOKEN_ACC2', 'MEDIA_COLD_UPLOADAM_TOKEN_ACC3']
    .filter((v) => present(env, v)).length;
  checks.push({ backend: 'cold.uploadam', check: 'tokens', status: accCount > 0 ? 'ok' : 'skip', detail: `${accCount}/3 account tokens present` });

  // Local filesystem: where local imports live, whether it exists/writable.
  const importRoot = present(env, 'DIR') ? String(env.DIR) : resolveImportRoot(env, root);
  let localStatus = 'missing';
  let diskDetail = '';
  try {
    const st = fs.statSync(importRoot);
    localStatus = st.isDirectory() ? 'ok' : 'fail';
    try { fs.accessSync(importRoot, fs.constants.W_OK); } catch { if (localStatus === 'ok') localStatus = 'warn'; }
    try {
      const fsStat = fs.statfsSync(importRoot);
      const freeBytes = Number(fsStat.bavail) * Number(fsStat.bsize);
      diskDetail = `free ${(freeBytes / 1024 ** 3).toFixed(1)} GB of ${((Number(fsStat.blocks) * Number(fsStat.bsize)) / 1024 ** 3).toFixed(1)} GB`;
    } catch { /* statfs is optional on some hosts */ }
  } catch {
    localStatus = 'missing';
  }
  checks.push({ backend: 'local', check: 'importRoot', status: localStatus, detail: diskDetail || 'KANZHE_IMPORT_DIR / apps/api/imports' });
  return {
    generatedAt: new Date().toISOString(),
    mode: (env.MEDIA_STORAGE_MODE ?? '').trim() || 'local',
    hotEnabled: ['1', 'true', 'yes', 'on'].includes((env.MEDIA_HOT_ENABLED ?? '').trim().toLowerCase()),
    checks,
    failed: checks.filter((c) => c.status === 'fail' || c.status === 'missing').length,
    skipped: checks.filter((c) => c.status === 'skip').length,
  };
}

function printText(report) {
  const lines = [];
  lines.push(`storage-doctor  mode=${report.mode}  hotEnabled=${report.hotEnabled}`);
  for (const c of report.checks) {
    lines.push(`  [${c.status.toUpperCase().padEnd(7)}] ${c.backend.padEnd(14)} ${c.check}${c.detail ? ` — ${c.detail}` : ''}`);
    if (c.missing?.length) lines.push(`            missing: ${c.missing.join(', ')}`);
  }
  lines.push(`  failed/missing: ${report.failed}, skipped: ${report.skipped}`);
  return lines.join('\n');
}

/* ── live probes (Phase 1): tiny real round-trips, skipped when env is absent ── */

const absent = (env, names) => names.filter((n) => !((env[n] ?? '').trim()));
const s3Ready = (env, prefix) => absent(env, [
  `${prefix}_ENDPOINT`, `${prefix}_BUCKET`, `${prefix}_ACCESS_KEY`, `${prefix}_SECRET_KEY`,
]).length === 0;

async function probeUploadam(env, deps) {
  const tokens = ['MEDIA_COLD_UPLOADAM_TOKEN_ACC1', 'MEDIA_COLD_UPLOADAM_TOKEN_ACC2', 'MEDIA_COLD_UPLOADAM_TOKEN_ACC3']
    .map((n) => (env[n] ?? '').trim()).filter(Boolean);
  if (tokens.length === 0) return { backend: 'cold.uploadam', check: 'probe', status: 'skip', detail: 'no upload.am tokens configured' };
  const endpoint = ((env.MEDIA_COLD_UPLOADAM_ENDPOINT ?? '').trim() || 'https://upload.am').replace(/\/+$/, '');
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(`${endpoint}/api/v1/me`, {
      headers: { Authorization: `Bearer ${tokens[0]}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      return { backend: 'cold.uploadam', check: 'probe', status: 'fail', detail: `GET /me answered ${res.status} for account 1` };
    }
    return { backend: 'cold.uploadam', check: 'probe', status: 'ok', detail: `GET /me 200 (account 1 of ${tokens.length} configured)` };
  } catch (err) {
    return { backend: 'cold.uploadam', check: 'probe', status: 'fail', detail: `GET /me failed: ${(err)?.message ?? 'network error'}` };
  }
}

async function probeS3(env, prefix, backend, deps) {
  if (!s3Ready(env, prefix)) return { backend, check: 'probe', status: 'skip', detail: 'S3 env not fully configured' };
  try {
    const factory = deps.s3Factory ?? (async () => {
      const sdk = await import('@aws-sdk/client-s3');
      const client = new sdk.S3Client({
        endpoint: env[`${prefix}_ENDPOINT`].trim(),
        region: (env[`${prefix}_REGION`] ?? '').trim() || 'us-east-1',
        forcePathStyle: ['1', 'true', 'yes', 'on'].includes(String(env[`${prefix}_FORCE_PATH_STYLE`] ?? '').trim().toLowerCase()) || env[`${prefix}_FORCE_PATH_STYLE`] === undefined,
        credentials: {
          accessKeyId: env[`${prefix}_ACCESS_KEY`].trim(),
          secretAccessKey: env[`${prefix}_SECRET_KEY`].trim(),
        },
      });
      return { sdk, client };
    });
    const { sdk, client } = await factory();
    const bucket = env[`${prefix}_BUCKET`].trim();
    const key = `_doctor/probe-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.txt`;
    const body = Buffer.from('storage-doctor probe');
    await client.send(new sdk.HeadBucketCommand({ Bucket: bucket }));
    await client.send(new sdk.PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentLength: body.length }));
    const got = await client.send(new sdk.GetObjectCommand({ Bucket: bucket, Key: key }));
    const chunks = [];
    for await (const c of got.Body ?? []) chunks.push(Buffer.from(c));
    const size = Buffer.concat(chunks).length;
    await client.send(new sdk.DeleteObjectCommand({ Bucket: bucket, Key: key }));
    if (size !== body.length) return { backend, check: 'probe', status: 'fail', detail: `round-trip size ${size} != ${body.length}` };
    return { backend, check: 'probe', status: 'ok', detail: 'HeadBucket + put/get/delete round-trip ok' };
  } catch (err) {
    return { backend, check: 'probe', status: 'fail', detail: `S3 probe failed: ${(err)?.name ?? ''} ${(err)?.message ?? ''}`.trim().slice(0, 200) };
  }
}

async function probeHotFtp(env, deps) {
  const missing = absent(env, ['MEDIA_HOT_FTP_HOST', 'MEDIA_HOT_FTP_USER', 'MEDIA_HOT_FTP_PASS']);
  if (missing.length > 0) return { backend: 'hot.ftp', check: 'probe', status: 'skip', detail: 'FTP env not configured' };
  let client = null;
  try {
    const factory = deps.ftpFactory ?? (async () => {
      const mod = await import('basic-ftp');
      return new mod.Client(20_000);
    });
    client = await factory();
    const tls = !['0', 'false', 'no', 'off'].includes(String(env.MEDIA_HOT_FTP_TLS ?? 'true').trim().toLowerCase());
    const allowSelfSigned = ['1', 'true', 'yes', 'on'].includes(String(env.MEDIA_HOT_FTP_ALLOW_SELF_SIGNED ?? '').trim().toLowerCase());
    await client.access({
      host: env.MEDIA_HOT_FTP_HOST.trim(),
      port: Number(env.MEDIA_HOT_FTP_PORT || 21),
      user: env.MEDIA_HOT_FTP_USER.trim(),
      password: env.MEDIA_HOT_FTP_PASS,
      secure: tls,
      ...(allowSelfSigned ? { secureOptions: { rejectUnauthorized: false } } : {}),
    });
    const root = (env.MEDIA_HOT_FTP_ROOT ?? '/').trim() || '/';
    await client.cd(root);
    const pwd = (await client.pwd()).replace(/\/+$/, '') || '/';
    const doctorDir = pwd === '/' ? '/.doctor' : `${pwd}/.doctor`;
    // basic-ftp's ensureDir creates the directory AND changes into it, so the
    // probe paths must be absolute (relative ones would nest `.doctor/.doctor`).
    await client.ensureDir(doctorDir);
    const here = (await client.pwd()).replace(/\/+$/, '');
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const tmp = `${here}/probe-${stamp}.part`;
    const final = `${here}/probe-${stamp}.bin`;
    const payload = Buffer.from('storage-doctor probe');
    await client.uploadFrom(Readable.from(payload), tmp);
    const uploaded = await client.size(tmp);
    if (uploaded !== payload.length) throw new Error(`SIZE after upload ${uploaded} != ${payload.length}`);
    await client.rename(tmp, final);
    const head = await client.size(final);
    await client.remove(final);
    return { backend: 'hot.ftp', check: 'probe', status: 'ok', detail: `PWD ${pwd}; put/SIZE/RNFR-RNTO/remove ${head} bytes ok` };
  } catch (err) {
    return { backend: 'hot.ftp', check: 'probe', status: 'fail', detail: `FTP probe failed: ${(err)?.message ?? ''}`.slice(0, 200) };
  } finally {
    try { client?.close(); } catch { /* ignore */ }
  }
}

async function probeHotHttp(env, deps) {
  const base = (env.MEDIA_HOT_PUBLIC_BASE ?? '').trim().replace(/\/+$/, '');
  if (!base) return { backend: 'hot.http', check: 'probe', status: 'skip', detail: 'MEDIA_HOT_PUBLIC_BASE is not configured' };
  const fetchImpl = deps.fetchImpl ?? fetch;
  const origin = (env.CORS_ORIGINS ?? '').split(',')[0]?.trim() || 'https://kanzhe.ir';
  try {
    const res = await fetchImpl(`${base}/`, {
      method: 'HEAD',
      headers: { Origin: origin },
      signal: AbortSignal.timeout(15_000),
    });
    const acao = res.headers.get('access-control-allow-origin');
    const reachable = res.status < 500;
    const detail = `HEAD ${res.status}; ACAO for ${origin}: ${acao ?? 'missing'}`;
    if (!reachable) return { backend: 'hot.http', check: 'probe', status: 'fail', detail };
    if (!acao) return { backend: 'hot.http', check: 'probe', status: 'warn', detail };
    return { backend: 'hot.http', check: 'probe', status: 'ok', detail };
  } catch (err) {
    return { backend: 'hot.http', check: 'probe', status: 'fail', detail: `HEAD failed: ${(err)?.message ?? 'network/TLS error'}` };
  }
}

/** Run every live probe. Without the matching env each probe is a clean skip. */
export async function runLiveProbes(env = process.env, deps = {}) {
  const checks = [];
  checks.push(await probeHotFtp(env, deps));
  checks.push(await probeHotHttp(env, deps));
  checks.push(await probeS3(env, 'MEDIA_MASTER_S3', 'master.s3', deps));
  checks.push(await probeS3(env, 'MEDIA_ARVAN_S3', 'arvan.s3', deps));
  checks.push(await probeUploadam(env, deps));
  return checks;
}

async function main() {
  for (const candidate of [path.join(ROOT, 'apps', 'api', '.env'), path.join(ROOT, '.env')]) loadEnvFile(candidate);
  const json = process.argv.includes('--json');
  const report = runChecks({ env: process.env, root: ROOT });
  if (!process.argv.includes('--no-live')) {
    const live = await runLiveProbes(process.env);
    report.checks.push(...live);
    report.failed = report.checks.filter((c) => c.status === 'fail' || c.status === 'missing').length;
    report.skipped = report.checks.filter((c) => c.status === 'skip').length;
  }
  console.log(json ? JSON.stringify(report, null, 2) : printText(report));
  if (report.checks.some((c) => c.status === 'fail')) process.exitCode = 1;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) main();
