/**
 * Apply the committed Prisma migrations, baselining a database that predates
 * them (created with `prisma db push` by v0.1 self-hosters). Run from the repo
 * root: `npx tsx apps/api/scripts/migrate.ts`.
 *
 * `prisma migrate deploy` refuses to touch a non-empty database without a
 * migration history, so we mark the initial migration as applied when the
 * tables exist but `_prisma_migrations` does not.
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
    prisma('migrate', 'resolve', '--applied', baseline, '--schema', SCHEMA);
  }

  prisma('migrate', 'deploy', '--schema', SCHEMA);
}

main().catch((err) => {
  console.error('[migrate] failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
