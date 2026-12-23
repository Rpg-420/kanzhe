#!/usr/bin/env node
/**
 * Cover archive migration CLI (docs/STORAGE-CDN-PLAN-FA.md): upload mirrored
 * covers from the local cover store to Hot/Master and link tracks.
 *
 * Usage:
 *   node scripts/storage-covers.mjs --dry-run
 *   node scripts/storage-covers.mjs --to both --verify --manifest ./covers-manifest.json
 * Flags: --dry-run --verify --failed-only --limit N --cover-dir <dir> --manifest <file> --json
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(ROOT, 'apps', 'api', 'src', 'storage', 'migrate-covers-cli.ts');

const result = spawnSync(process.execPath, ['--import', 'tsx', cli, ...process.argv.slice(2)], {
  cwd: ROOT,
  stdio: 'inherit',
  env: process.env,
});
if (result.error) {
  console.error(`storage-covers could not start: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
