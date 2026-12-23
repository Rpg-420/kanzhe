/**
 * CLI entry for the cover migration engine (invoked by scripts/storage-covers.mjs).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { migrateCovers } from './migrate-covers';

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

async function main(): Promise<void> {
  dotenv.config({ path: path.join(ROOT, 'apps/api/.env') });
  dotenv.config({ path: path.join(ROOT, '.env') });
  const args = parseArgs(process.argv.slice(2));
  const report = await migrateCovers({
    dryRun: args['dry-run'] === true,
    verify: args.verify === true,
    failedOnly: args['failed-only'] === true || args['failedOnly'] === true,
    limit: typeof args.limit === 'string' ? Number(args.limit) : undefined,
    coverDir: typeof args['cover-dir'] === 'string' ? args['cover-dir'] : undefined,
    manifestPath: typeof args.manifest === 'string' ? args.manifest : undefined,
  });
  if (args.json === true) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const lines = [
      `storage-covers${report.dryRun ? ' (dry-run)' : ''}`,
      `  scanned=${report.filesScanned} planned=${report.planned} missing=${report.missing} unsupported=${report.unsupported} skipped=${report.skipped}`,
      `  uploaded=${report.uploaded} alreadyReady=${report.alreadyReady} verifyOk=${report.verifyOk} verifyFailed=${report.verifyFailed} uploadFailed=${report.uploadFailed}`,
      `  linkedTracks=${report.tracksLinked}`,
      ...(report.manifestPath ? [`  manifest=${report.manifestPath}`] : []),
      `  duration=${(report.durationMs / 1000).toFixed(1)}s`,
    ];
    if (report.errors.length > 0) {
      lines.push('  errors:');
      for (const e of report.errors) lines.push(`    - ${e}`);
    }
    console.log(lines.join('\n'));
  }
  if (report.uploadFailed > 0 || report.verifyFailed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`storage-covers failed: ${(err as Error)?.message ?? err}`);
  process.exit(1);
});
