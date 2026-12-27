import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import {
  BACKUP_TABLES, BACKUP_EXCLUDED_MODELS, BACKUP_VERSION, BACKUP_NO_ID_TABLES, DELEGATES,
  backupKey, decryptBackup, parseBackupBody, sanitizeRestoredUsers,
  restoreBackup, writeChunk,
} from './backup';

// Offline coverage invariant: the snapshot used to cover 13 of 29 models, so a
// restore "succeeded" while silently losing profiles, collaborators, follows
// and the quality ladder. This test fails the moment a new Prisma model is
// neither snapshotted nor deliberately excluded.
test('every Prisma model is snapshotted or deliberately excluded', () => {
  const models = Prisma.dmmf.datamodel.models.map((m) => m.name);
  const covered = new Set<string>(BACKUP_TABLES.map(([model]) => model));
  const excluded = new Set<string>(BACKUP_EXCLUDED_MODELS);

  const missing = models.filter((m) => !covered.has(m) && !excluded.has(m));
  assert.deepEqual(missing, [], `add new models to BACKUP_TABLES or BACKUP_EXCLUDED_MODELS: ${missing.join(', ')}`);

  // No stale names on either side (a typo would hide a table from the check).
  for (const name of [...covered, ...excluded]) {
    assert.ok(models.includes(name), `unknown model in backup coverage: ${name}`);
  }

  // Snapshot keys must be unique — a duplicate would overwrite a table.
  const keys = BACKUP_TABLES.map(([, key]) => key);
  assert.equal(new Set(keys).size, keys.length);
});

test('credential and ephemeral-room models stay excluded', () => {
  const excluded = new Set<string>(BACKUP_EXCLUDED_MODELS);
  for (const name of ['Session', 'ApiKey', 'Room', 'RoomMember', 'RoomQueueItem', 'RoomMessage']) {
    assert.ok(excluded.has(name), `${name} must never be snapshotted`);
  }
});

// ── restore contract (no Postgres required) ────────────────────────────────

/** A table must never be captured without also being restorable (and vice versa). */
test('every snapshotted table has a restore delegate', () => {
  const keys = BACKUP_TABLES.map(([, key]) => key);
  assert.deepEqual(Object.keys(DELEGATES).sort(), [...keys].sort());
});

/** Tables without an `id` column must not issue a keyset query that logs an error. */
test('tables without an id column use offset paging from the start', () => {
  const models = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
  for (const [model, table] of BACKUP_TABLES) {
    const hasId = models.get(model)?.fields.some((f) => f.name === 'id') ?? false;
    assert.equal(BACKUP_NO_ID_TABLES.has(table), !hasId, `${model} has the wrong paging mode`);
  }
  for (const table of ['profileLikes', 'playlistMembers', 'userFollows', 'configs']) {
    assert.ok(BACKUP_NO_ID_TABLES.has(table), `${table} must use offset paging`);
  }
});

/** Parents must come before children: `createMany` cannot satisfy a missing FK. */
test('backup tables are ordered parents-first', () => {
  const idx = (key: string) => BACKUP_TABLES.findIndex(([, k]) => k === key);
  const modelOrder = new Map(BACKUP_TABLES.map(([model], i) => [model as string, i]));
  for (const model of Prisma.dmmf.datamodel.models) {
    for (const field of model.fields) {
      if (field.kind !== 'object' || !field.relationFromFields?.length) continue;
      const parent = modelOrder.get(field.type);
      const child = modelOrder.get(model.name);
      if (parent !== undefined && child !== undefined) assert.ok(parent < child, `${model.name} requires ${field.type} first`);
    }
  }
  assert.ok(idx('users') < idx('tracks'));
  assert.ok(idx('artists') < idx('tracks'));
  assert.ok(idx('playlists') < idx('playlistItems'));
  assert.ok(idx('tracks') < idx('likes'));
  assert.ok(idx('users') < idx('likes'));
  assert.ok(idx('profiles') < idx('profileLikes'));
  assert.ok(idx('webhooks') < idx('webhookDeliveries'));
});

const validBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  version: BACKUP_VERSION,
  createdAt: '2026-01-01T00:00:00.000Z',
  encrypted: false,
  restorable: false,
  counts: {},
  data: { users: [{ id: 'u1', email: 'a@example.com' }], tracks: [] },
  ...overrides,
});

test('parseBackupBody accepts a valid snapshot', () => {
  const parsed = parseBackupBody(validBody());
  assert.equal(parsed.version, BACKUP_VERSION);
  assert.equal(parsed.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(parsed.encrypted, false);
  assert.equal(parsed.restorable, false);
  assert.equal(parsed.data.users?.length, 1);
  assert.deepEqual(parsed.data.tracks, []);
});

test('parseBackupBody rejects malformed snapshots', () => {
  assert.throws(() => parseBackupBody('not json'), /invalid JSON/);
  assert.throws(() => parseBackupBody('null'), /not a Kanzhe backup/);
  assert.throws(() => parseBackupBody('{}'), /not a Kanzhe backup/);
  assert.throws(() => parseBackupBody(JSON.stringify({ data: [], version: 3 })), /not a Kanzhe backup/);
  assert.throws(() => parseBackupBody(JSON.stringify({ data: {}, version: 0 })), /unknown backup version/);
  assert.throws(() => parseBackupBody(JSON.stringify({ data: {}, version: '3' })), /unknown backup version/);
  assert.throws(() => parseBackupBody(JSON.stringify({ data: {}, version: BACKUP_VERSION + 1 })), /unknown backup version/);
  assert.throws(() => parseBackupBody(validBody({ data: { nope: [] } })), /unknown table in backup/);
  assert.throws(() => parseBackupBody(validBody({ data: { users: 'not-an-array' } })), /bad rows for table/);
  assert.throws(() => parseBackupBody(validBody({ data: { users: [null] } })), /bad rows for table/);
});

/** Build an encrypted envelope the same way createBackup() does (GCM). */
function encryptBody(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return JSON.stringify({
    format: 'kanzhe-backup-encrypted-v1',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  });
}

test('encrypted snapshots round-trip and reject a wrong or missing key', () => {
  const original = process.env.KANZHE_BACKUP_KEY;
  const key = Buffer.from('a'.repeat(64), 'hex');
  const plain = validBody({ encrypted: true, restorable: true });
  try {
    process.env.KANZHE_BACKUP_KEY = key.toString('hex');
    const parsed = parseBackupBody(encryptBody(plain, key));
    assert.equal(parsed.version, BACKUP_VERSION);
    assert.equal(parsed.encrypted, true);
    assert.equal(parsed.restorable, true);
    assert.equal(parsed.data.users?.length, 1);

    // GCM authentication fails with a different key — no silent garbage restore.
    assert.throws(() => parseBackupBody(encryptBody(plain, Buffer.from('b'.repeat(64), 'hex'))));

    delete process.env.KANZHE_BACKUP_KEY;
    assert.throws(() => parseBackupBody(encryptBody(plain, key)), /KANZHE_BACKUP_KEY is not set/);

    assert.throws(() => decryptBackup('{}', key), /not an encrypted backup/);
  } finally {
    if (original === undefined) delete process.env.KANZHE_BACKUP_KEY;
    else process.env.KANZHE_BACKUP_KEY = original;
  }
});

test('backupKey derives a 32-byte key from the environment', () => {
  const original = process.env.KANZHE_BACKUP_KEY;
  try {
    delete process.env.KANZHE_BACKUP_KEY;
    assert.equal(backupKey(), null);

    process.env.KANZHE_BACKUP_KEY = 'a'.repeat(64);
    assert.equal(backupKey()?.toString('hex'), 'a'.repeat(64));

    process.env.KANZHE_BACKUP_KEY = '  pass phrase  ';
    assert.equal(backupKey()?.length, 32);
    assert.equal(backupKey()?.toString('hex'), crypto.createHash('sha256').update('pass phrase').digest('hex'));
  } finally {
    if (original === undefined) delete process.env.KANZHE_BACKUP_KEY;
    else process.env.KANZHE_BACKUP_KEY = original;
  }
});

test('sanitizeRestoredUsers keeps real hashes and marks stripped ones for reset', () => {
  const realHash = `${'a'.repeat(32)}:${'b'.repeat(128)}`;
  const needingReset: string[] = [];
  const rows = [
    { id: '1', email: 'ok@example.com', passwordHash: realHash },
    { id: '2', email: 'reset@example.com' },
    { id: '3', email: 'blank@example.com', passwordHash: '' },
  ];
  const out = sanitizeRestoredUsers(rows, needingReset);

  assert.equal(out[0].passwordHash, realHash, 'a real scrypt hash must survive unchanged');
  assert.match(out[1].passwordHash as string, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.match(out[2].passwordHash as string, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.deepEqual(needingReset, ['reset@example.com', 'blank@example.com']);
  // A fixed placeholder would give every stripped account the same password.
  assert.notEqual(out[1].passwordHash, out[2].passwordHash);
});

test('legacy enabled factors without a seed require explicit operator recovery', () => {
  const hash = `${'a'.repeat(32)}:${'b'.repeat(128)}`;
  assert.throws(() => sanitizeRestoredUsers([{ id: 'u', passwordHash: hash, totpEnabled: true }], []), /factor recovery/);
});

test('writeChunk writes sequentially and leaves no per-chunk error listeners', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kanzhe-backup-test-'));
  const file = path.join(dir, 'out.txt');
  const stream = fs.createWriteStream(file, { encoding: 'utf8', mode: 0o600 });
  try {
    await writeChunk(stream, 'hello ');
    assert.equal(stream.listenerCount('error'), 0);
    await writeChunk(stream, 'world');
    assert.equal(stream.listenerCount('error'), 0);
  } finally {
    await new Promise<void>((resolve, reject) => {
      stream.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
  }
  const content = await fs.promises.readFile(file, 'utf8');
  await fs.promises.rm(dir, { recursive: true, force: true });
  assert.equal(content, 'hello world');
});

test('writeChunk rejects when the stream write fails', async () => {
  const failing = {
    write: (_chunk: string, cb?: (err?: Error | null) => void) => {
      cb?.(new Error('disk full'));
      return false;
    },
  } as unknown as fs.WriteStream;
  await assert.rejects(() => writeChunk(failing, 'x'), /disk full/);
});

test('replace restore requires the explicit confirmReplace flag', async () => {
  await assert.rejects(
    () => restoreBackup('any.json', { dryRun: false, mode: 'replace' }),
    /confirmReplace/,
  );
});
