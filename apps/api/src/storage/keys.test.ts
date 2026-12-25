import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  audioKey,
  backupKey,
  coverKey,
  uploadamFileName,
  uploadamManifestKey,
} from './keys';
import { readStorageConfig, STORAGE_ENV_NAMES } from './env';
import { assertSafeKey, StorageError } from './types';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SHA = 'a'.repeat(64);
const SHA2 = '0123456789abcdef'.repeat(4);

test('audio keys are content-addressed and sharded by the first two hex chars', () => {
  assert.equal(audioKey(SHA, 'mp3'), `audio/v1/aa/${SHA}.mp3`);
  assert.equal(audioKey(SHA2, '.FLAC'), `audio/v1/01/${SHA2}.flac`);
  assert.throws(() => audioKey('not-a-sha', 'mp3'), StorageError);
  assert.throws(() => audioKey(SHA.toUpperCase(), 'mp3'), StorageError);
  assert.throws(() => audioKey(SHA, 'exe'), StorageError);
  for (const key of [audioKey(SHA, 'mp3'), coverKey(SHA, 'jpg'), backupKey('db', '2026-12-21T03:04:05Z', 'kanzhe'), uploadamManifestKey('2026-12-21')]) {
    assert.equal(key.includes('?'), false);
    assert.equal(key.startsWith('/'), false);
  }
});

test('cover keys keep the image extension whitelist', () => {
  assert.equal(coverKey(SHA, 'png'), `covers/v1/${SHA}.png`);
  assert.throws(() => coverKey(SHA, 'svg'), StorageError);
});

test('backup keys are chronological and reject traversal in the name', () => {
  assert.equal(backupKey('db', '2026-12-21T03:04:05.000Z', 'kanzhe-db.sql.enc'), 'backups/db/20261221T030405Z-kanzhe-db.sql.enc');
  assert.equal(backupKey('json', new Date('2026-01-02T03:04:05Z'), 'snapshot'), 'backups/json/20260102T030405Z-snapshot.enc');
  assert.throws(() => backupKey('evil', '2026-12-21T03:04:05Z', 'x'), StorageError);
  assert.throws(() => backupKey('db', '2026-12-21T03:04:05Z', '../x'), StorageError);
  assert.throws(() => backupKey('db', 'yesterday', 'x'), StorageError);
});

test('upload.am file names encode the key and manifests are dated', () => {
  assert.equal(uploadamFileName(`audio/v1/aa/${SHA}.mp3`), `audio__v1__aa__${SHA}.mp3`);
  assert.equal(uploadamManifestKey(new Date('2026-12-21T23:00:00Z')), '_kanzhe/manifest-2026-12-21.json');
  assert.equal(uploadamFileName(`covers/v1/${SHA}.jpg`).includes('/'), false);
});

test('assertSafeKey refuses escaping, empty segments and unsafe characters', () => {
  for (const bad of ['', '/abs', 'a//b', 'a/../b', './a', 'a/', 'a\\b', 'a b', 'a?b', 'a#b']) {
    assert.throws(() => assertSafeKey(bad), StorageError, bad);
  }
  assert.equal(assertSafeKey('audio/v1/aa/x.mp3'), 'audio/v1/aa/x.mp3');
});

test('readStorageConfig defaults to local with everything off and no errors', () => {
  const cfg = readStorageConfig({});
  assert.equal(cfg.mode, 'local');
  assert.equal(cfg.hotEnabled, false);
  assert.equal(cfg.hot, null);
  assert.equal(cfg.hotConfigured, false);
  assert.equal(cfg.master, null);
  assert.equal(cfg.cold, null);
  assert.equal(cfg.bandwidthMeter, false);
  assert.deepEqual(cfg.errors, []);
});

test('readStorageConfig validates hot env and never leaks secret values in errors', () => {
  const cfg = readStorageConfig({
    MEDIA_STORAGE_MODE: 'hot',
    MEDIA_HOT_FTP_HOST: 'dl2.example.ir',
    MEDIA_HOT_FTP_USER: 'kanzhe',
    MEDIA_HOT_FTP_PASS: 'super-secret-pw',
    MEDIA_HOT_FTP_PORT: 'abc',
  });
  assert.equal(cfg.mode, 'hot');
  assert.equal(cfg.hotEnabled, true);
  assert.equal(cfg.hotConfigured, false);
  assert.equal(cfg.hot, null);
  const text = cfg.errors.join(' | ');
  assert.match(text, /MEDIA_HOT_PUBLIC_BASE/);
  assert.match(text, /MEDIA_HOT_FTP_PORT/);
  assert.equal(text.includes('super-secret-pw'), false, 'secrets must never appear in validation errors');
  assert.equal(text.includes('dl2.example.ir'), false, 'host values are not echoed');

  const ok = readStorageConfig({
    MEDIA_HOT_ENABLED: 'true',
    MEDIA_HOT_FTP_HOST: 'dl2.example.ir',
    MEDIA_HOT_FTP_USER: 'kanzhe',
    MEDIA_HOT_FTP_PASS: 'pw',
    MEDIA_HOT_PUBLIC_BASE: 'https://dl2.example.ir/',
    MEDIA_HOT_FTP_CONCURRENCY: '5',
    MEDIA_HOT_FTP_PORT: '2121',
  });
  assert.equal(ok.hotConfigured, true);
  assert.equal(ok.hot?.publicBase, 'https://dl2.example.ir');
  // concurrency is clamped to the plan's 1–2 and an out-of-range value is an error
  assert.equal(ok.hot?.concurrency, 1);
  assert.ok(ok.errors.some((e) => e.includes('MEDIA_HOT_FTP_CONCURRENCY')));
  assert.equal(ok.hot?.port, 2121);
  assert.equal(ok.hot?.tls, true, 'explicit TLS is the default');
  assert.equal(ok.hot?.allowSelfSigned, false);
});

test('readStorageConfig treats a partial S3 group as an error, not a silent skip', () => {
  const cfg = readStorageConfig({
    MEDIA_MASTER_S3_ENDPOINT: 'https://c388443.parspack.net',
    MEDIA_MASTER_S3_BUCKET: 'c388443',
  });
  assert.equal(cfg.master, null);
  assert.ok(cfg.errors.some((e) => e.startsWith('MEDIA_MASTER_S3_ACCESS_KEY')));
  assert.ok(cfg.errors.some((e) => e.startsWith('MEDIA_MASTER_S3_SECRET_KEY')));

  const full = readStorageConfig({
    MEDIA_MASTER_S3_ENDPOINT: 'https://c388443.parspack.net',
    MEDIA_MASTER_S3_BUCKET: 'c388443',
    MEDIA_MASTER_S3_ACCESS_KEY: 'k',
    MEDIA_MASTER_S3_SECRET_KEY: 's',
  });
  assert.equal(full.errors.length, 0);
  assert.equal(full.master?.region, 'us-east-1');
  assert.equal(full.master?.forcePathStyle, true);
});

test('cold upload.am tokens collect across accounts and endpoint defaults safely', () => {
  const cfg = readStorageConfig({
    MEDIA_COLD_UPLOADAM_TOKEN_ACC1: 't1',
    MEDIA_COLD_UPLOADAM_TOKEN_ACC3: 't3',
  });
  assert.ok(cfg.cold);
  assert.equal(cfg.cold?.endpoint, 'https://upload.am');
  assert.deepEqual(cfg.cold?.tokens, ['t1', 't3']);
});


test('every storage env variable is documented in .env.example', () => {
  const examplePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../.env.example');
  const example = readFileSync(examplePath, 'utf8');
  const documented = new Set(
    [...example.matchAll(/^\s*(?:#\s*)?([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]),
  );
  const missing = STORAGE_ENV_NAMES.filter((name) => !documented.has(name));
  assert.deepEqual(missing, [], 'add the missing MEDIA_* names to .env.example');
});
