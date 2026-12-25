import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { runChecks, envGroupCheck, runLiveProbes } from './storage-doctor.mjs';

test('an empty environment is all-skip/missing-local, never a failure by default', () => {
  const report = runChecks({ env: {}, root: '/nonexistent-root-for-test' });
  assert.equal(report.mode, 'local');
  assert.equal(report.hotEnabled, false);
  const hot = report.checks.find((c) => c.backend === 'hot.ftp' && c.check === 'env');
  assert.equal(hot.status, 'skip');
  const master = report.checks.find((c) => c.backend === 'master.s3');
  assert.equal(master.status, 'skip');
  const cold = report.checks.find((c) => c.backend === 'cold.uploadam' && c.check === 'tokens');
  assert.equal(cold.status, 'skip');
  assert.equal(report.checks.some((c) => c.status === 'fail'), false);
});

test('partially configured hot reports the missing variable names, never values', () => {
  const env = {
    MEDIA_HOT_FTP_HOST: 'dl2.example.ir',
    MEDIA_HOT_FTP_USER: 'u',
    MEDIA_HOT_FTP_PASS: 'super-secret-value',
    MEDIA_HOT_FTP_PORT: 'not-a-port',
  };
  const report = runChecks({ env, root: '/nonexistent-root-for-test' });
  const hot = report.checks.find((c) => c.backend === 'hot.ftp' && c.check === 'env');
  assert.equal(hot.status, 'missing');
  assert.deepEqual(hot.missing, ['MEDIA_HOT_PUBLIC_BASE']);
  assert.ok(hot.present.includes('MEDIA_HOT_FTP_HOST'));
  assert.equal(JSON.stringify(report).includes('super-secret-value'), false, 'the secret must never appear in output');
  const port = report.checks.find((c) => c.check === 'env.port');
  assert.equal(port.status, 'fail');
});

test('a full hot + master config passes env validation and URL shape checks', () => {
  const env = {
    MEDIA_STORAGE_MODE: 'hot',
    MEDIA_HOT_ENABLED: 'true',
    MEDIA_HOT_FTP_HOST: 'h', MEDIA_HOT_FTP_USER: 'u', MEDIA_HOT_FTP_PASS: 'p',
    MEDIA_HOT_PUBLIC_BASE: 'https://dl2.kanzhe.ir', MEDIA_HOT_DIRECT_BASE: 'https://dl2.kanzhe.ir',
    MEDIA_MASTER_S3_ENDPOINT: 'https://c388443.parspack.net', MEDIA_MASTER_S3_BUCKET: 'c388443',
    MEDIA_MASTER_S3_ACCESS_KEY: 'k', MEDIA_MASTER_S3_SECRET_KEY: 's',
  };
  const report = runChecks({ env, root: '/nonexistent-root-for-test' });
  assert.equal(report.mode, 'hot');
  assert.equal(report.hotEnabled, true);
  for (const backend of ['hot.ftp', 'master.s3']) {
    const c = report.checks.find((x) => x.backend === backend && x.check === 'env');
    assert.equal(c.status, 'ok', backend);
  }
  assert.equal(report.checks.filter((c) => c.status === 'fail').length, 0);
  const gc = envGroupCheck(env, 'global', 'global');
  assert.equal(gc.status, 'ok');
});

test('a writable local import root is reported ok', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'doctor-root-'));
  try {
    const report = runChecks({ env: { DIR: dir }, root: '/x' });
    const local = report.checks.find((c) => c.backend === 'local');
    assert.equal(local.status, 'ok');
    assert.ok(fs.existsSync(dir));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});


test('live probes are clean skips when no storage env is configured', async () => {
  const checks = await runLiveProbes({}, {});
  assert.equal(checks.length, 5);
  assert.ok(checks.every((c) => c.status === 'skip'), JSON.stringify(checks));
});

test('upload.am probe calls GET /api/v1/me with the bearer token and never echoes it', async () => {
  const token = 'ua_live_super_secret_token_value';
  let seenAuth = '';
  const fetchImpl = async (url, init) => {
    assert.match(String(url), /\/api\/v1\/me$/);
    seenAuth = init?.headers?.Authorization ?? '';
    return new Response('{}', { status: 200 });
  };
  const checks = await runLiveProbes(
    { MEDIA_COLD_UPLOADAM_ENDPOINT: 'https://upload.am', MEDIA_COLD_UPLOADAM_TOKEN_ACC1: token },
    { fetchImpl },
  );
  const c = checks.find((x) => x.backend === 'cold.uploadam');
  assert.equal(c.status, 'ok');
  assert.equal(seenAuth, `Bearer ${token}`);
  assert.equal(JSON.stringify(c).includes(token), false);
});

test('hot http probe reports reachability and the CORS header for the web origin', async () => {
  const okFetch = async (url, init) => {
    assert.equal(init.headers.Origin, 'https://kanzhe.ir');
    return new Response(null, { status: 200, headers: { 'access-control-allow-origin': 'https://kanzhe.ir' } });
  };
  const ok = await runLiveProbes({ MEDIA_HOT_PUBLIC_BASE: 'https://dl2.kanzhe.ir', CORS_ORIGINS: 'https://kanzhe.ir' }, { fetchImpl: okFetch });
  assert.equal(ok.find((x) => x.backend === 'hot.http').status, 'ok');

  const noCors = await runLiveProbes(
    { MEDIA_HOT_PUBLIC_BASE: 'https://dl2.kanzhe.ir' },
    { fetchImpl: async () => new Response(null, { status: 200 }) },
  );
  assert.equal(noCors.find((x) => x.backend === 'hot.http').status, 'warn');
});

test('hot ftp probe runs put/SIZE/rename/delete against an injected client', async () => {
  const files = new Map();
  const calls = [];
  let cwd = '/';
  const fakeClient = {
    async access(opts) { calls.push(['access', opts.secure]); },
    close() { calls.push(['close']); },
    async cd(p) { calls.push(['cd', p]); cwd = p; },
    async pwd() { return cwd; },
    async list() { return []; },
    async ensureDir(d) { files.set(`${d}/`, Buffer.alloc(0)); cwd = d; },
    async uploadFrom(source, remote) {
      const chunks = [];
      for await (const c of source) chunks.push(Buffer.from(c));
      files.set(remote, Buffer.concat(chunks));
    },
    async size(remote) {
      const f = files.get(remote);
      if (!f) throw new Error('550 missing');
      return f.length;
    },
    async rename(from, to) { files.set(to, files.get(from)); files.delete(from); },
    async remove(remote) { files.delete(remote); },
  };
  const checks = await runLiveProbes(
    {
      MEDIA_HOT_FTP_HOST: 'h', MEDIA_HOT_FTP_USER: 'u', MEDIA_HOT_FTP_PASS: 'pw',
      MEDIA_HOT_FTP_ROOT: '/', MEDIA_HOT_PUBLIC_BASE: '',
    },
    { ftpFactory: async () => fakeClient, fetchImpl: async () => new Response(null, { status: 200 }) },
  );
  const ftp = checks.find((x) => x.backend === 'hot.ftp');
  assert.equal(ftp.status, 'ok', ftp.detail);
  assert.equal(JSON.stringify(ftp).includes('pw'), false);
  assert.ok(calls.some(([name, secure]) => name === 'access' && secure === true));
  assert.deepEqual([...files.keys()].filter((k) => k.includes('probe-')), [], 'probe file is removed');
});

test('s3 probe does a HeadBucket + put/get/delete round-trip with an injected client', async () => {
  const store = new Map();
  const fakeSdk = {
    HeadBucketCommand: class { constructor(input) { this.input = input; } },
    PutObjectCommand: class { constructor(input) { this.input = input; } },
    GetObjectCommand: class { constructor(input) { this.input = input; } },
    DeleteObjectCommand: class { constructor(input) { this.input = input; } },
  };
  const client = {
    async send(cmd) {
      const name = cmd.constructor.name;
      const key = `${cmd.input.Bucket}/${cmd.input.Key ?? ''}`;
      if (name === 'PutObjectCommand') { store.set(key, Buffer.from(cmd.input.Body)); return {}; }
      if (name === 'GetObjectCommand') return { Body: Readable.from([store.get(key)]) };
      if (name === 'DeleteObjectCommand') { store.delete(key); return {}; }
      return {};
    },
  };
  const env = {
    MEDIA_MASTER_S3_ENDPOINT: 'https://c388443.parspack.net', MEDIA_MASTER_S3_BUCKET: 'c388443',
    MEDIA_MASTER_S3_ACCESS_KEY: 'k', MEDIA_MASTER_S3_SECRET_KEY: 's', MEDIA_MASTER_S3_REGION: 'us-east-1',
  };
  const checks = await runLiveProbes(env, { s3Factory: async () => ({ sdk: fakeSdk, client }), fetchImpl: async () => new Response(null, { status: 200 }) });
  const c = checks.find((x) => x.backend === 'master.s3');
  assert.equal(c.status, 'ok', c.detail);
  const arvan = checks.find((x) => x.backend === 'arvan.s3');
  assert.equal(arvan.status, 'skip');
  assert.equal(JSON.stringify(checks).includes('c388443'), false, 'bucket names/values are not echoed');
});
