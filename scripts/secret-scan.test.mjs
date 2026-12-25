import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanText, trackedEnvFiles } from './secret-scan.mjs';

test('scanText flags a literal value assigned to a storage secret variable', () => {
  const line = 'MEDIA_MASTER_S3_SECRET_KEY=AbCdEf1234567890XyZ';
  const found = scanText(line);
  assert.ok(found.some((f) => f.kind === 'secret env var literal'), JSON.stringify(found));
  // Same shape inside a TS/JS assignment.
  const js = "const MEDIA_COLD_UPLOADAM_TOKEN_ACC1 = 'tok_0123456789abcdef';";
  assert.ok(scanText(js).some((f) => f.kind === 'secret env var literal'));
});

test('scanText leaves empty values, placeholders and env references alone', () => {
  for (const ok of [
    'MEDIA_MASTER_S3_SECRET_KEY=',
    'MEDIA_MASTER_S3_SECRET_KEY=your-secret-key-here',
    'MEDIA_HOT_FTP_PASS=${MEDIA_HOT_FTP_PASS}',
    'const KANZHE_OFFSITE_KEY = process.env.KANZHE_OFFSITE_KEY;',
  ]) {
    assert.deepEqual(scanText(ok), [], ok);
  }
});

test('scanText flags a remote database URL with an inline password only', () => {
  const remote = 'DATABASE_URL=postgresql://kanzhe:s3cretPass@db.example.net:5432/kanzhe';
  assert.ok(scanText(remote).some((f) => f.kind === 'database URL with inline password'));
  assert.deepEqual(scanText('DATABASE_URL=postgresql://kanzhe:s3cretPass@localhost:5432/kanzhe'), [], 'loopback dev DB is allowed');
  assert.deepEqual(scanText('DATABASE_URL=postgresql://harmoniq@127.0.0.1:5434/kanzhe'), []);
  assert.deepEqual(scanText('DATABASE_URL=postgresql://user:${DB_PASS}@db.example.net:5432/x'), []);
});

test('scanText flags a long Bearer token and a storage URL with inline credentials', () => {
  assert.ok(scanText('Authorization: Bearer 0123456789abcdef0123456789abcdef0123456789').some((f) => f.kind === 'Bearer token'));
  assert.deepEqual(scanText('Authorization: Bearer ${TOKEN}'), []);
  assert.ok(scanText('https://acc:pass1234@s3.ir-central1.arvanstorage.ir/bucket').some((f) => f.kind === 'storage URL with inline credentials'));
});

test('trackedEnvFiles lists committed env files but never the example', () => {
  const files = ['.env', 'apps/api/.env', '.env.example', 'apps/api/.env.example', '.env.production', 'docs/.env', 'src/config.ts'];
  assert.deepEqual(trackedEnvFiles(files), ['.env', 'apps/api/.env', '.env.production', 'docs/.env']);
});
