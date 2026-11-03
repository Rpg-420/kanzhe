/**
 * Restore a snapshot written by `createBackup()`.
 *
 *   npx tsx scripts/restore-backup.ts ../backups/jamio-....json
 *
 * Encrypted backups need the same `JAMIO_BACKUP_KEY` that wrote them. The script
 * is intentionally additive (`createMany` + `skipDuplicates`): restoring into a
 * live database never deletes rows that are not in the snapshot. Accounts whose
 * snapshot had no `passwordHash` (a plaintext backup) are inserted with an
 * unusable placeholder hash, so every one of them must reset its password.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { prisma } from '../src/db';
import { backupKey, decryptBackup } from '../src/backup';

type Snapshot = {
  version?: number;
  restorable?: boolean;
  data?: Record<string, unknown[]>;
  [key: string]: unknown;
};

function readSnapshot(file: string): Snapshot {
  const raw = fs.readFileSync(file, 'utf8');
  let text = raw;
  if (raw.includes('jamio-backup-encrypted-v1')) {
    const material = backupKey();
    if (!material) throw new Error('این بکاپ رمزگذاری شده است — JAMIO_BACKUP_KEY را ست کن.');
    text = decryptBackup(raw, material);
  }
  const parsed = JSON.parse(text) as Snapshot;
  if (!parsed || typeof parsed !== 'object') throw new Error('فایل بکاپ معتبر نیست.');
  return parsed;
}

/** Snapshot v2 nests tables under `data`; v1 stored them at the top level. */
function tables(snapshot: Snapshot): Record<string, unknown[]> {
  const source = (snapshot.data ?? snapshot) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(source).filter(([, value]) => Array.isArray(value)),
  ) as Record<string, unknown[]>;
}

const PLACEHOLDER_HASH = `${crypto.randomBytes(16).toString('hex')}:${crypto.randomBytes(64).toString('hex')}`;

async function main() {
  const fileArg = process.argv[2];
  if (!fileArg) {
    console.error('usage: tsx scripts/restore-backup.ts <backup.json>');
    process.exit(2);
  }
  const file = path.resolve(process.cwd(), fileArg);
  const snapshot = readSnapshot(file);
  if (snapshot.restorable === false) {
    console.warn('[restore] این بکاپ restorable=false است (بدون passwordHash) — بعد از بازیابی رمز همهٔ حساب‌ها را بازنشانی کن.');
  }
  const t = tables(snapshot);

  const users = (t.users ?? []).map((row) => {
    const user = row as Record<string, unknown>;
    return { ...user, passwordHash: typeof user.passwordHash === 'string' && user.passwordHash.includes(':') ? user.passwordHash : PLACEHOLDER_HASH };
  });

  // Dependency order: artists before tracks, users before everything user-owned.
  const order: Array<[string, unknown[]]> = [
    ['user', users],
    ['artist', t.artists ?? []],
    ['track', t.tracks ?? []],
    ['playlist', t.playlists ?? []],
    ['playlistItem', t.playlistItems ?? []],
    ['artistFollow', t.artistFollows ?? []],
    ['like', t.likes ?? []],
    ['playEvent', t.playEvents ?? []],
    ['sourceConfig', t.sourceConfigs ?? []],
    ['config', t.configs ?? []],
    ['downloadTask', t.downloadTasks ?? []],
    ['deviceSync', t.deviceSyncs ?? []],
    ['scheduledJob', t.scheduledJobs ?? []],
  ];

  let total = 0;
  for (const [model, rows] of order) {
    if (rows.length === 0) continue;
    const delegate = (prisma as unknown as Record<string, { createMany?: (args: unknown) => Promise<{ count: number }> }>)[model];
    if (!delegate?.createMany) {
      console.warn(`[restore] ${model}: createMany در دسترس نیست، رد شد.`);
      continue;
    }
    const result = await delegate.createMany({ data: rows, skipDuplicates: true });
    total += result.count;
    console.log(`[restore] ${model}: ${result.count}/${rows.length}`);
  }
  console.log(`[restore] done — ${total} row(s) inserted (duplicates skipped).`);
}

main()
  .catch((err) => {
    console.error('[restore] failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect().catch(() => undefined));
