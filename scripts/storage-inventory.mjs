#!/usr/bin/env node
/**
 * Read-only inventory of the LOCAL_FILE archive (the only media this project
 * actually owns — resolver/preview/podcast rows are not local files).
 *
 * Answers the questions the storage plan depends on and nothing else writes:
 *   - how many LOCAL_FILE track rows exist, and how many really have a file
 *   - bytes on disk, by extension, deduplicated by sha256
 *   - duplicate groups (same bytes, several rows) and the space they waste
 *   - files referenced by the DB but missing from disk, and rows whose
 *     sourceUrl points outside the import root
 *   - how full the configured host cap (default 200 GB) would be
 *
 * Usage:
 *   node scripts/storage-inventory.mjs [--json] [--out <file>] [--dir <root>]
 *                                      [--cap-gb 200] [--skip-hash] [--concurrency 4]
 *
 * Reads DATABASE_URL and KANZHE_IMPORT_DIR/KANZHE_IMPORT_ROOT from the process
 * environment, falling back to apps/api/.env (values are never printed).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LOCAL_MEDIA_PREFIX = '/api/v1/media/';

function parseArgs(argv) {
  const out = {};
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

/** Minimal KEY=VALUE reader: never overrides the real environment, never logs values. */
export function loadEnvFile(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    const key = m[1];
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined && value !== '') process.env[key] = value;
  }
}

/** The import root the API uses, resolved the same way (KANZHE_IMPORT_DIR or cwd/imports). */
export function resolveImportRoot(env, which = ROOT) {
  const configured = (env.KANZHE_IMPORT_DIR ?? env.KANZHE_IMPORT_ROOT ?? '').trim();
  return path.resolve(configured.length > 0 ? configured : path.join(which, 'apps', 'api', 'imports'));
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Scan one DB row's file. `insideRoot` is checked on the realpath so a symlink
 * elsewhere on the host cannot be counted as archive media.
 */
export async function scanRow(row, { importRoot, hash, realRoot }) {
  const raw = typeof row.sourceUrl === 'string' ? row.sourceUrl.trim() : '';
  const entry = {
    id: row.id,
    slug: row.slug ?? null,
    path: null,
    sizeBytes: 0,
    ext: null,
    sha256: null,
    status: 'missing',
  };
  if (!raw) return entry;
  const resolved = path.isAbsolute(raw) ? raw : path.resolve(importRoot, raw);
  entry.path = resolved;
  let real;
  try {
    real = await fsp.realpath(resolved);
  } catch {
    return entry;
  }
  try {
    const st = await fsp.stat(real);
    if (!st.isFile()) return entry;
    if (realRoot && !(real === realRoot || real.startsWith(realRoot + path.sep))) {
      entry.status = 'outside-root';
      return entry;
    }
    entry.sizeBytes = st.size;
    entry.ext = path.extname(real).toLowerCase() || '(none)';
    entry.status = 'ok';
    if (hash) {
      try {
        entry.sha256 = await sha256File(real);
      } catch {
        entry.status = 'unreadable';
        entry.sha256 = null;
      }
    }
  } catch {
    return entry;
  }
  return entry;
}

/** Aggregate scan entries into the report shape (pure; used by tests). */
export function summarise(entries, { capBytes = 200 * 1024 ** 3, importRoot = null } = {}) {
  const byExt = {};
  const groups = new Map();
  let filesFound = 0;
  let totalBytes = 0;
  let missing = 0;
  let outsideRoot = 0;
  let unreadable = 0;
  let unhashed = 0;
  for (const e of entries) {
    if (e.status === 'missing') { missing += 1; continue; }
    if (e.status === 'outside-root') { outsideRoot += 1; continue; }
    if (e.status === 'unreadable') { unreadable += 1; continue; }
    filesFound += 1;
    totalBytes += e.sizeBytes;
    const ext = e.ext ?? '(none)';
    byExt[ext] ??= { files: 0, bytes: 0 };
    byExt[ext].files += 1;
    byExt[ext].bytes += e.sizeBytes;
    if (e.sha256) {
      if (!groups.has(e.sha256)) groups.set(e.sha256, []);
      groups.get(e.sha256).push(e);
    } else {
      unhashed += 1;
    }
  }
  const duplicates = [];
  let duplicateBytes = 0;
  let uniqueBytes = 0;
  for (const [sha, list] of groups) {
    uniqueBytes += list[0].sizeBytes;
    if (list.length > 1) {
      const wasted = list.slice(1).reduce((sum, e) => sum + e.sizeBytes, 0);
      duplicateBytes += wasted;
      duplicates.push({
        sha256: sha,
        sizeBytes: list[0].sizeBytes,
        copies: list.length,
        wastedBytes: wasted,
        tracks: list.map((e) => ({ id: e.id, slug: e.slug, path: e.path })),
      });
    }
  }
  duplicates.sort((a, b) => b.wastedBytes - a.wastedBytes);
  const cap = Number.isFinite(capBytes) && capBytes > 0 ? capBytes : null;
  return {
    tracks: entries.length,
    filesFound,
    missing,
    outsideRoot,
    unreadable,
    hashed: groups.size > 0 ? entries.filter((e) => e.sha256).length : 0,
    unhashed,
    totalBytes,
    uniqueBytes: groups.size > 0 ? uniqueBytes : totalBytes,
    duplicateGroups: duplicates.length,
    duplicateBytes,
    byExt,
    filesystem: {
      inodes: filesFound,
      note: importRoot ? `import root: ${importRoot}` : undefined,
    },
    cap: cap === null ? null : {
      bytes: cap,
      usedPct: cap > 0 ? Number(((totalBytes / cap) * 100).toFixed(2)) : 0,
      uniqueUsedPct: cap > 0 ? Number((((groups.size > 0 ? uniqueBytes : totalBytes) / cap) * 100).toFixed(2)) : 0,
      headroomBytes: Math.max(0, cap - totalBytes),
      overCap: totalBytes > cap,
    },
    duplicates: duplicates.slice(0, 20),
  };
}

async function mapLimit(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      out[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return out;
}

/** Parse --size human units from the CLI (GB by default). */
function capFromArgs(args) {
  const gb = args['cap-gb'] === undefined ? 200 : Number(args['cap-gb']);
  if (!Number.isFinite(gb) || gb <= 0) throw new Error('--cap-gb must be a positive number');
  return Math.round(gb * 1024 ** 3);
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return String(n);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = n;
  let u = 0;
  while (value >= 1024 && u < units.length - 1) { value /= 1024; u += 1; }
  return `${value.toFixed(u === 0 ? 0 : 1)} ${units[u]}`;
}

export async function runInventory({ args = {}, env = process.env, databaseUrl = env.DATABASE_URL } = {}) {
  if (!databaseUrl) throw new Error('DATABASE_URL is required (env or apps/api/.env)');
  const importRoot = args.dir ? path.resolve(String(args.dir)) : resolveImportRoot(env);
  let realRoot = null;
  try { realRoot = await fsp.realpath(importRoot); } catch { realRoot = null; }
  const { Client } = await import('pg');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  let rows;
  try {
    const res = await client.query(
      `SELECT id, slug, "sourceUrl", "streamUrl" FROM "Track"
        WHERE "streamUrl" LIKE $1 OR source = 'LOCAL_FILE'
        ORDER BY id`,
      [`${LOCAL_MEDIA_PREFIX}%`],
    );
    rows = res.rows;
  } finally {
    await client.end().catch(() => undefined);
  }
  const entries = await mapLimit(rows, Number(args.concurrency ?? 4), (row) =>
    scanRow(row, { importRoot, hash: !args['skip-hash'], realRoot }),
  );
  const report = summarise(entries, { capBytes: capFromArgs(args), importRoot });
  return { report, entries };
}

function printText(report) {
  const lines = [];
  lines.push('storage-inventory (read-only)');
  lines.push(`  tracks (LOCAL_FILE)     : ${report.tracks}`);
  lines.push(`  files found             : ${report.filesFound}`);
  lines.push(`  missing on disk         : ${report.missing}`);
  lines.push(`  outside import root     : ${report.outsideRoot}`);
  lines.push(`  unreadable              : ${report.unreadable}`);
  lines.push(`  total bytes             : ${formatBytes(report.totalBytes)}`);
  lines.push(`  unique bytes (sha256)   : ${formatBytes(report.uniqueBytes)}`);
  lines.push(`  duplicate groups        : ${report.duplicateGroups} (${formatBytes(report.duplicateBytes)} wasted)`);
  if (report.cap) {
    lines.push(`  cap ${formatBytes(report.cap.bytes)}          : used ${report.cap.usedPct}% (unique ${report.cap.uniqueUsedPct}%)${report.cap.overCap ? '  ** OVER CAP **' : ''}`);
  }
  const exts = Object.entries(report.byExt).sort((a, b) => b[1].bytes - a[1].bytes);
  if (exts.length > 0) {
    lines.push('  by extension:');
    for (const [ext, v] of exts) lines.push(`    ${ext.padEnd(8)} ${String(v.files).padStart(6)} files  ${formatBytes(v.bytes)}`);
  }
  if (report.duplicates.length > 0) {
    lines.push('  top duplicate groups:');
    for (const d of report.duplicates.slice(0, 5)) {
      lines.push(`    ${d.sha256.slice(0, 12)}… x${d.copies} (${formatBytes(d.wastedBytes)} wasted) - ${d.tracks.map((t) => t.slug).join(', ')}`);
    }
  }
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  for (const candidate of [path.join(ROOT, 'apps', 'api', '.env'), path.join(ROOT, '.env')]) {
    loadEnvFile(candidate);
  }
  const { report } = await runInventory({ args });
  const text = args.json ? JSON.stringify(report, null, 2) : printText(report);
  if (typeof args.out === 'string') {
    fs.writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`wrote ${args.out}`);
  }
  console.log(text);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`storage-inventory failed: ${err.message}`);
    process.exit(1);
  });
}
