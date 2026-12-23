#!/usr/bin/env node
/**
 * Idempotent archive migration CLI (docs/STORAGE-CDN-PLAN-FA.md, Phase 3).
 *
 * Thin launcher: the engine lives in apps/api/src/storage/migrate.ts so it shares
 * the TypeScript drivers with the API process (tsx is a workspace dependency).
 *
 * Usage:
 *   node scripts/storage-migrate.mjs --dry-run
 *   node scripts/storage-migrate.mjs --to hot --ladder --manifest ./storage-manifest.json
 *   node scripts/storage-migrate.mjs --verify --to both
 *   node scripts/storage-migrate.mjs --source resolver --to hot --limit 50
 *
 * Flags: --dry-run --verify --limit N --concurrency N --batch N --source local|resolver
 *        --to hot|master|both --ladder --include-320 --manifest <file> --json
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(ROOT, 'apps', 'api', 'src', 'storage', 'migrate-cli.ts');

const result = spawnSync(process.execPath, ['--import', 'tsx', cli, ...process.argv.slice(2)], {
  cwd: ROOT,
  stdio: 'inherit',
  env: process.env,
});

if (result.error) {
  console.error(`storage-migrate could not start: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
