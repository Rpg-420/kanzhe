/**
 * Apply the committed Prisma migrations, baselining a database that predates
 * them (created with `prisma db push` by v0.1 self-hosters). Run from the repo
 * root: `npx tsx apps/api/scripts/migrate.ts`.
 *
 * `prisma migrate deploy` refuses to touch a non-empty database without a
 * migration history, so we mark the initial migration as applied when the
 * tables exist but `_prisma_migrations` does not. The phase4-7 migrations after
 * the baseline are idempotent (IF NOT EXISTS / guarded constraints), so deploy
 * over an already-pushed schema really is a no-op.
 */
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

const SCHEMA = 'apps/api/prisma/schema.prisma';
const MIGRATIONS_DIR = 'apps/api/prisma/migrations';

function prisma(...args: string[]) {
  console.log(`[migrate] prisma ${args.join(' ')}`);
  execFileSync('npx', ['prisma', ...args], { stdio: 'inherit', shell: process.platform === 'win32' });
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');

  const migrations = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => fs.statSync(path.join(MIGRATIONS_DIR, name)).isDirectory())
    .sort();
  if (migrations.length === 0) throw new Error(`no migrations found in ${MIGRATIONS_DIR}`);

  const client = new Client({ connectionString: url });
  await client.connect();
  const { rows } = await client.query<{ history: string | null; schema: string | null }>(
    `select to_regclass('public._prisma_migrations')::text as history,
            to_regclass('public."Track"')::text as schema`,
  );
  await client.end();

  const [state] = rows;
  if (!state?.history && state?.schema) {
    const baseline = migrations[0];
    console.log(`[migrate] schema exists without migration history — baselining ${baseline}`);
    console.log('[migrate] phase4-7 migrations use IF NOT EXISTS / DO $$ ... $$ guard blocks,');
    console.log('[migrate] so re-applying them over an existing schema is a no-op.');
    prisma('migrate', 'resolve', '--applied', baseline, '--schema', SCHEMA);
  }

  prisma('migrate', 'deploy', '--schema', SCHEMA);

  // A deploy that "succeeds" can still leave the database disagreeing with
  // schema.prisma (an empty or drifted migration file). Ask Prisma itself with
  // `--exit-code`: exit 2 means drift. String-sniffing the SQL was broken — the
  // old check split on a literal backslash-n and so never detected anything.
  // CI runs the same parity check independently on a clean database.
  const diffArgs = [
    'prisma', 'migrate', 'diff',
    '--from-url', url,
    '--to-schema-datamodel', SCHEMA,
    '--exit-code',
  ];
  const spawnOpts = {
    encoding: 'utf8' as const,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
  };
  let drift = false;
  let diffOut = '';
  try {
    diffOut = execFileSync('npx', diffArgs, spawnOpts);
  } catch (err) {
    if ((err as { status?: number })?.status === 2) {
      drift = true;
      diffOut = String((err as { stdout?: unknown })?.stdout ?? '');
    } else {
      console.warn('[migrate] parity check skipped:', err instanceof Error ? err.message : err);
      return;
    }
  }
  // `--exit-code` still prints the SQL it would apply. Split on REAL newlines.
  const sql = diffOut.split('\n')
    .filter((line) => line.trim() && !line.trim().startsWith('--'))
    .join('\n')
    .trim();
  if (drift || sql) {
    console.warn('[migrate] ⚠ schema drift: the deployed database does not match schema.prisma.');
    if (sql) console.warn(sql.slice(0, 2000));
    if (process.env.MIGRATE_FAIL_ON_DRIFT === '1') {
      throw new Error('schema drift: deployed database does not match schema.prisma');
    }
  } else {
    console.log('[migrate] parity ok — schema.prisma matches the deployed migrations');
  }
}

main().catch((err) => {
  console.error('[migrate] failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
