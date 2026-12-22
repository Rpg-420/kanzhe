#!/usr/bin/env node
/**
 * Run the full test suite against a real PostgreSQL database so the
 * DATABASE_URL-gated integration suites are not silently skipped.
 *
 * Usage: npm run test:db   (DATABASE_URL overrides the local default)
 */
import { spawnSync } from 'node:child_process';

const databaseUrl = process.env.DATABASE_URL?.trim()
  || 'postgresql://harmoniq@127.0.0.1:5434/jamiomusic?schema=public';
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
console.log(`test:db → ${databaseUrl.replace(/:\/\/[^@]*@/, '://***@')}`);
const result = spawnSync(npm, ['test'], {
  stdio: 'inherit',
  // Windows cannot spawn npm.cmd without a shell (Node throws EINVAL/ENOENT).
  shell: process.platform === 'win32',
  env: { ...process.env, DATABASE_URL: databaseUrl },
});
if (result.error) {
  console.error(`test:db could not start npm: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
