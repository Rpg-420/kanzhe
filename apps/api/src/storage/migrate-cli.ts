/**
 * CLI entry for the storage migration engine (invoked by scripts/storage-migrate.mjs
 * through tsx so the TypeScript drivers are shared with the API).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { migrateArchive, type MigrateOptions } from './migrate';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

function parseArgs(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i += 1; }
  }
  return out;
}

function num(value: string | true | undefined): number | undefined {
  if (typeof value !== 'string') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function printText(r: Awaited<ReturnType<typeof migrateArchive>>): string {
  const lines = [
    `storage-migrate${r.dryRun ? ' (dry-run)' : ''}  source=${r.source} to=${r.to}`,
    `  scanned=${r.scanned} planned=${r.planned} duplicates=${r.duplicates} missing=${r.missingFiles} unsupported=${r.unsupported} uncached=${r.skippedUncached}`,
    `  uploaded=${r.uploaded} alreadyReady=${r.alreadyReady} verifyOk=${r.verifyOk} verifyFailed=${r.verifyFailed} uploadFailed=${r.uploadFailed}`,
    `  linkedTracks=${r.linkedTracks} derivatives=${r.derivativesBuilt}`,
    ...(r.manifestPath ? [`  manifest=${r.manifestPath}`] : []),
    ...(r.operationId ? [`  adminOperation=${r.operationId}`] : []),
    `  duration=${(r.durationMs / 1000).toFixed(1)}s`,
  ];
  if (r.errors.length > 0) {
    lines.push('  errors:');
    for (const e of r.errors) lines.push(`    - ${e}`);
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  dotenv.config({ path: path.join(ROOT, 'apps/api/.env') });
  dotenv.config({ path: path.join(ROOT, '.env') });
  const args = parseArgs(process.argv.slice(2));
  const source = args.source === 'resolver' ? 'resolver' : 'local';
  const to = args.to === 'master' || args.to === 'both' || args.to === 'hot' ? args.to : 'hot';
  const opts: MigrateOptions = {
    dryRun: args['dry-run'] === true,
    verify: args.verify === true,
    limit: num(args.limit),
    concurrency: num(args.concurrency),
    batch: num(args.batch),
    source,
    to,
    ladder: args.ladder === true,
    include320: args['include-320'] === true,
    manifestPath: typeof args.manifest === 'string' ? args.manifest : undefined,
  };
  const report = await migrateArchive(opts);
  console.log(args.json === true ? JSON.stringify(report, null, 2) : printText(report));
  if (report.uploadFailed > 0 || report.verifyFailed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`storage-migrate failed: ${(err as Error)?.message ?? err}`);
  process.exit(1);
});

// Keep the shared engine importable for tooling that resolves this module.
export type { MigrateOptions };
