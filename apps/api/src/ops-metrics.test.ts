import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { latestBackup } from './ops-metrics';

test('latestBackup reports the newest snapshot and its age', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanzhe-backup-'));
  try {
    const older = new Date('2026-01-01T00:00:00Z');
    const newer = new Date('2026-01-02T00:00:00Z');
    const a = path.join(dir, 'kanzhe-2026-01-01T00-00-00-000Z.json');
    const b = path.join(dir, 'kanzhe-2026-01-02T00-00-00-000Z.json');
    fs.writeFileSync(a, JSON.stringify({ version: 3, restorable: true }));
    fs.writeFileSync(b, JSON.stringify({ version: 3, restorable: true }));
    fs.utimesSync(a, older, older);
    fs.utimesSync(b, newer, newer);
    const got = latestBackup(dir, new Date('2026-01-02T00:01:00Z'));
    assert.equal(got.latestName, 'kanzhe-2026-01-02T00-00-00-000Z.json');
    assert.equal(got.ageSeconds, 60);
    assert.equal(got.restorable, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('latestBackup is safe when the directory is missing or empty', () => {
  const got = latestBackup('/definitely/not/a/real/backup/dir', new Date());
  assert.deepEqual(got, { latestName: null, latestAt: null, ageSeconds: null, bytes: null, restorable: false });
});

test('latestBackup sees pg_dump and media archives, ignores zero-byte and .tmp files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanzhe-backup-'));
  try {
    const gz = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 0x03, 0x00]);
    const base = new Date('2026-02-01T00:00:00Z');
    const write = (name: string, data: Buffer | string, offsetSec: number) => {
      const p = path.join(dir, name);
      fs.writeFileSync(p, data);
      const when = new Date(base.getTime() + offsetSec * 1000);
      fs.utimesSync(p, when, when);
    };
    write('kanzhe-2026-02-01T00-00-00-000Z.json', JSON.stringify({ version: 3, restorable: true }), 0);
    write('kanzhe-db-20260201-010000.sql.gz', gz, 3600);
    write('db-20260201-020000.sql.gz', gz, 7200);
    write('kanzhe-media-20260201-010000.tar.gz', gz, 3600);
    write('kanzhe-2026-02-02T00-00-00-000Z.json', Buffer.alloc(0), 90000); // zero-byte must be ignored
    write('kanzhe-2026-02-03T00-00-00-000Z.json.tmp', '{"partial":', 100000); // tmp must be ignored
    const got = latestBackup(dir, new Date('2026-02-01T02:01:00Z'));
    assert.equal(got.latestName, 'db-20260201-020000.sql.gz');
    assert.equal(got.ageSeconds, 60);
    assert.equal(got.restorable, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('latestBackup requires the backup key for encrypted JSON and rejects corrupt gzip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanzhe-backup-'));
  const prev = process.env.KANZHE_BACKUP_KEY;
  try {
    delete process.env.KANZHE_BACKUP_KEY;
    const when = new Date('2026-02-01T00:00:00Z');
    const enc = path.join(dir, 'kanzhe-2026-02-01T00-00-00-000Z.json.enc');
    fs.writeFileSync(enc, 'KZOFFS1\nencrypted-bytes');
    fs.utimesSync(enc, when, when);
    assert.equal(latestBackup(dir, when).restorable, false, 'encrypted without key is not restorable');
    process.env.KANZHE_BACKUP_KEY = 'test-key';
    assert.equal(latestBackup(dir, when).restorable, true, 'encrypted with key is restorable');

    const later = new Date('2026-02-01T01:00:00Z');
    const bad = path.join(dir, 'db-20260201-010000.sql.gz');
    fs.writeFileSync(bad, 'not gzip');
    fs.utimesSync(bad, later, later);
    assert.equal(latestBackup(dir, later).latestName, 'db-20260201-010000.sql.gz');
    assert.equal(latestBackup(dir, later).restorable, false, 'a non-gzip dump is not restorable');
  } finally {
    if (prev === undefined) delete process.env.KANZHE_BACKUP_KEY; else process.env.KANZHE_BACKUP_KEY = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
