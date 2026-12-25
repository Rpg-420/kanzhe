#!/usr/bin/env node
/**
 * "Recovery kit" builder (Phase 4): the small, self-describing bundle that lives
 * in the Arvan 5 GB bucket (and can be copied to a cold account).
 *
 * Contents: the latest DB dumps + latest encrypted JSON snapshots + the storage
 * manifest + an optional covers archive + a README with restore steps. Every
 * file is encrypted with the chunked AES-256-GCM envelope (`cold-crypto.mjs`)
 * before it leaves the server; the kit manifest records hashes and the keyId
 * (never the key). Total size is capped (default 2 GiB) so the kit always fits
 * the free bucket.
 *
 * Usage:
 *   node scripts/recovery-kit.mjs --out <dir> [--max-gb 2]
 *        [--db-dump <file> ...] [--json-backup <file> ...]
 *        [--storage-manifest <file>] [--covers-archive <file>]
 * Key: KANZHE_RECOVERY_KEY or KANZHE_OFFSITE_KEY (≥ 32 chars recommended).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveKey, encryptFileChunked, keyIdFor } from './cold-crypto.mjs';

export const DEFAULT_MAX_BYTES = 2 * 1024 ** 3;
const MAX_DUMPS = 3;

function newestFirst(files) {
  return [...files]
    .filter((f) => {
      try { return fs.statSync(f).isFile(); } catch { return false; }
    })
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
}

const README = (manifest) => `Kanzhe recovery kit
===================
generated: ${manifest.generatedAt}
keyId: ${manifest.keyId}   (the key itself is NOT in this kit; keep it offline)

Files (all *.enc are KZCOLD1 chunked AES-256-GCM envelopes):
${manifest.files.map((f) => `- ${f.name}  ${f.bytes} bytes  (plain sha256 ${f.plainSha256})`).join('\n')}

How to restore a file (run on a trusted machine that holds the key):
  node scripts/cold-crypto.mjs decrypt <file>.enc <output>
  (KANZHE_COLD_KEY or KANZHE_OFFSITE_KEY must be set)

Restore order for a full disaster (see docs/RECOVERY-RUNBOOK-FA.md):
  1. Restore the newest .enc database dump, verify its sha256 against kit-manifest.json.
  2. Load the newest JSON snapshot through the API restore endpoint (superadmin).
  3. Recreate storage replicas from the storage manifest / Master bucket.
  4. Point MEDIA_HOT_* / mediaRouting at the rebuilt Hot host and verify with
     scripts/storage-doctor.mjs and scripts/check-cdn.mjs.
`;

/**
 * Encrypt the given inputs into `outDir` and write the manifest + README.
 * Returns `{ ok, outDir, files, totalBytes, manifest }`.
 */
export async function buildRecoveryKit({
  outDir, key, dbDumps = [], jsonBackups = [], storageManifest = null, coversArchive = null,
  maxBytes = DEFAULT_MAX_BYTES, now = new Date(),
}) {
  const inputs = [
    ...newestFirst(dbDumps).slice(0, MAX_DUMPS).map((file) => ({ kind: 'db-dump', file })),
    ...newestFirst(jsonBackups).slice(0, MAX_DUMPS).map((file) => ({ kind: 'json-backup', file })),
    ...(storageManifest ? [{ kind: 'storage-manifest', file: storageManifest }] : []),
    ...(coversArchive ? [{ kind: 'covers-archive', file: coversArchive }] : []),
  ];
  await fsp.mkdir(outDir, { recursive: true });
  const files = [];
  let totalBytes = 0;
  const usedNames = new Set();
  for (const item of inputs) {
    if (!fs.existsSync(item.file)) throw new Error(`input missing: ${path.basename(item.file)}`);
    let name = `${path.basename(item.file)}.enc`;
    let n = 1;
    while (usedNames.has(name)) { name = `${path.basename(item.file)}.${n}.enc`; n += 1; }
    usedNames.add(name);
    const dest = path.join(outDir, name);
    const meta = await encryptFileChunked(item.file, dest, key);
    totalBytes += meta.ciphertextBytes;
    if (totalBytes > maxBytes) {
      await fsp.rm(dest, { force: true }).catch(() => undefined);
      throw new Error(`recovery kit would exceed ${(maxBytes / 1024 ** 3).toFixed(2)} GiB (add space or drop the covers archive)`);
    }
    files.push({
      kind: item.kind, name, source: path.basename(item.file), bytes: meta.ciphertextBytes,
      plainSize: meta.plainSize, plainSha256: meta.plainSha256, ciphertextSha256: meta.ciphertextSha256,
      chunks: meta.chunkCount,
    });
  }
  const manifest = {
    version: 1, kind: 'kanzhe-recovery-kit', generatedAt: now.toISOString(),
    keyId: keyIdFor(key), files, totalBytes,
  };
  await fsp.writeFile(path.join(outDir, 'kit-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await fsp.writeFile(path.join(outDir, 'README.txt'), README(manifest));
  return { ok: true, outDir, files, totalBytes, manifest };
}

export { keyIdFor, deriveKey };

function parseArgs(argv) {
  const out = { dbDump: [], jsonBackup: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (key === 'db-dump') { if (next && !next.startsWith('--')) { out.dbDump.push(next); i += 1; } continue; }
    if (key === 'json-backup') { if (next && !next.startsWith('--')) { out.jsonBackup.push(next); i += 1; } continue; }
    if (!next || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i += 1; }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out || typeof args.out !== 'string') {
    console.error('usage: recovery-kit.mjs --out <dir> [--db-dump f ...] [--json-backup f ...] [--storage-manifest f] [--covers-archive f] [--max-gb N]');
    process.exit(1);
  }
  const rawKey = process.env.KANZHE_RECOVERY_KEY ?? process.env.KANZHE_OFFSITE_KEY ?? '';
  const key = deriveKey(rawKey);
  const maxBytes = Math.round(Number(args['max-gb'] ?? DEFAULT_MAX_BYTES / 1024 ** 3) * 1024 ** 3);
  const result = await buildRecoveryKit({
    outDir: args.out, key,
    dbDumps: args.dbDump, jsonBackups: args.jsonBackup,
    storageManifest: typeof args['storage-manifest'] === 'string' ? args['storage-manifest'] : null,
    coversArchive: typeof args['covers-archive'] === 'string' ? args['covers-archive'] : null,
    maxBytes,
  });
  console.log(JSON.stringify({ ok: true, outDir: result.outDir, totalBytes: result.totalBytes, files: result.files.map((f) => f.name) }));
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`recovery-kit failed: ${err.message}`);
    process.exit(1);
  });
}
