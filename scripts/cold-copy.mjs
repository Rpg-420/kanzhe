#!/usr/bin/env node
/**
 * upload.am cold-copy (Phase 4): one encrypted object per archive object on each
 * of the three accounts, each self-describing (`<plain-sha256>.enc`), plus a
 * manifest file `_kanzhe__manifest.json` (the upload.am file-name form of
 * `_kanzhe/manifest.json`, since upload.am flattens names and stores by uuid).
 *
 * Format: scripts/cold-crypto.mjs chunked AES-256-GCM (KZCOLD1). The upload uses
 * the documented REST flow: POST /upload/token → presigned PUT → /upload/confirm
 * for files ≤ 8 MB, S3 multipart (create/sign-part/complete) above that, with
 * `sha256` of the ciphertext sent in confirm. A multipart upload can be resumed
 * from a local state file (`--state <file>` or opts.statePath).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decryptFileChunked,
  deriveKey,
  encryptFileChunked,
  keyIdFor,
} from './cold-crypto.mjs';

export const GIB = 1024 ** 3;
export const SINGLE_LIMIT = 8 * 1024 * 1024;
export const DEFAULT_PART_SIZE = 32 * 1024 * 1024;
const MIN_PART_SIZE = 5 * 1024 * 1024;
export const MANIFEST_NAME = '_kanzhe__manifest.json';

/**
 * Capacity decision from the storage plan:
 *   ≤ 95 GB  → three independent copies (one per account)
 *   95–150 GB → two logical copies, packed across the accounts
 *   > 150 GB → one full copy + explicit recommendation for a second cold tier
 * Pure so the decision is testable without touching the network.
 */
export function planColdCopies({ totalBytes, capacitiesGiB = [100, 125, 100] }) {
  const totalGiB = totalBytes / GIB;
  const capacityGiB = capacitiesGiB.reduce((a, b) => a + b, 0);
  const accounts = capacitiesGiB.map((sizeGiB, index) => ({ account: `acc${index + 1}`, capacityGiB: sizeGiB, usedGiB: 0, copyIndex: [] }));
  if (!(totalGiB > 0)) return { totalGiB: 0, capacityGiB, copies: 0, accounts, fits: true, recommendation: 'nothing to copy' };

  const placeCopy = (copyIndex) => {
    const need = totalGiB;
    // Try to pack the copy into a single account first (keeps each copy in one place),
    // otherwise split it across accounts with free space.
    const single = accounts.find((a) => a.copyIndex.length === 0 && a.capacityGiB - a.usedGiB >= need)
      ?? accounts.find((a) => a.capacityGiB - a.usedGiB >= need);
    if (single) { single.usedGiB += need; single.copyIndex.push(copyIndex); return true; }
    let remaining = need;
    const plan = [];
    for (const a of accounts) {
      const free = a.capacityGiB - a.usedGiB;
      if (free <= 0) continue;
      const take = Math.min(free, remaining);
      plan.push([a, take]);
      remaining -= take;
      if (remaining <= 0) break;
    }
    // Commit only when the whole copy fits; otherwise leave the plan untouched.
    if (remaining > 1e-9) return false;
    for (const [a, take] of plan) { a.usedGiB += take; if (!a.copyIndex.includes(copyIndex)) a.copyIndex.push(copyIndex); }
    return true;
  };

  let targetCopies;
  if (totalGiB <= 95) targetCopies = 3;
  else if (totalGiB <= 150) targetCopies = 2;
  else targetCopies = 1;
  let copies = 0;
  for (let i = 0; i < targetCopies; i += 1) {
    if (placeCopy(copies + 1)) copies += 1;
    else break;
  }
  const maxPossible = Math.floor(capacityGiB / totalGiB + 1e-9);
  let recommendation = '';
  if (totalGiB <= 95 && copies === 3) recommendation = 'three independent copies fit (one per account)';
  else if (totalGiB <= 150 && copies >= 2) recommendation = 'two logical copies fit across the three accounts';
  else if (copies < Math.min(targetCopies, maxPossible)) recommendation = `only ${copies} full cop${copies === 1 ? 'y' : 'ies'} fit in ${capacityGiB} GiB; reduce per-account use or add cold space`;
  if (totalGiB > 150) recommendation = `archive ${totalGiB.toFixed(1)} GiB exceeds 150 GiB: one cold copy fits — add a second cheap cold tier outside Iran before relying on this alone`;
  return { totalGiB: Number(totalGiB.toFixed(2)), capacityGiB, copies, accounts, fits: copies === targetCopies, recommendation };
}

function readSlice(filePath, start, length) {
  return new Promise((resolve, reject) => {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(length);
    fs.read(fd, buf, 0, length, start, (err, bytesRead) => {
      fs.closeSync(fd);
      if (err) reject(err);
      else resolve(buf.subarray(0, bytesRead));
    });
  });
}

function makeApi(endpoint, token, fetchImpl) {
  const root = endpoint.replace(/\/+$/, '');
  return {
    async call(pathname, method = 'GET', body) {
      const res = await fetchImpl(`${root}/api/v1${pathname}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      if (res.status === 204) return {};
      const text = await res.text();
      let parsed = {};
      try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
      if (!res.ok) throw new Error(`upload.am ${method} ${pathname} → ${res.status} ${String(parsed.error ?? '').slice(0, 60)}`);
      return parsed;
    },
    async putPresigned(url, buf) {
      const res = await fetchImpl(url, { method: 'PUT', headers: { 'Content-Length': String(buf.length) }, body: buf });
      if (!res.ok) throw new Error(`presigned PUT → ${res.status}`);
      return res;
    },
  };
}

async function findFile(api, name) {
  const body = await api.call(`/files?q=${encodeURIComponent(name)}&all=1`);
  const list = Array.isArray(body) ? body : (body.data ?? body.files ?? body.items ?? []);
  const arr = Array.isArray(list) ? list : (list.data ?? []);
  return arr.find((f) => (f.name ?? f.original_name) === name) ?? null;
}

async function confirm(api, info, name, sizeBytes, sha256) {
  const body = await api.call('/upload/confirm', 'POST', {
    object_key: info.object_key,
    public_uuid: info.public_uuid,
    node_id: info.node_id,
    original_name: name,
    size_bytes: sizeBytes,
    sha256,
  });
  const data = body.data ?? body;
  return String(data.uuid ?? info.public_uuid);
}

async function uploadSingle(api, name, filePath, sizeBytes, sha256) {
  const tokenRes = await api.call('/upload/token', 'POST', { file_name: name, file_size: sizeBytes });
  const info = tokenRes.data ?? tokenRes;
  if (!info.upload_url || !info.object_key) throw new Error('upload/token response is missing upload_url/object_key');
  const bytes = await fsp.readFile(filePath);
  await api.putPresigned(info.upload_url, bytes);
  return confirm(api, info, name, sizeBytes, sha256);
}

async function uploadMultipart(api, name, filePath, sizeBytes, sha256, { partSize, statePath }) {
  const partBytes = Math.max(MIN_PART_SIZE, partSize ?? DEFAULT_PART_SIZE);
  let state = null;
  if (statePath && fs.existsSync(statePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (parsed.name === name && parsed.cipherSha256 === sha256 && parsed.sizeBytes === sizeBytes) state = parsed;
    } catch { /* start over */ }
  }
  const saveState = () => {
    if (!statePath || !state) return;
    const tmp = `${statePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, statePath);
  };
  if (!state) {
    const created = await api.call('/upload/multipart/create', 'POST', { file_name: name, file_size: sizeBytes });
    const info = created.data ?? created;
    if (!info.upload_id || !info.object_key) throw new Error('multipart/create response is missing upload_id/object_key');
    state = {
      name, cipherSha256: sha256, sizeBytes,
      upload_id: info.upload_id, object_key: info.object_key, public_uuid: info.public_uuid, node_id: info.node_id,
      parts: {},
    };
    saveState();
  }
  const totalParts = Math.ceil(sizeBytes / partBytes);
  for (let n = 1; n <= totalParts; n += 1) {
    if (state.parts[n]) continue;
    const signed = await api.call('/upload/multipart/sign-part', 'POST', {
      node_id: state.node_id, object_key: state.object_key, upload_id: state.upload_id, part_number: n,
    });
    const sInfo = signed.data ?? signed;
    const url = sInfo.url ?? sInfo.upload_url;
    if (!url) throw new Error('sign-part response has no url');
    const start = (n - 1) * partBytes;
    const chunk = await readSlice(filePath, start, Math.min(partBytes, sizeBytes - start));
    const res = await api.putPresigned(url, chunk);
    const etag = res.headers.get('etag');
    if (!etag) throw new Error(`part ${n} upload returned no ETag`);
    state.parts[n] = etag;
    saveState();
  }
  const parts = Object.entries(state.parts)
    .map(([n, etag]) => ({ PartNumber: Number(n), ETag: etag }))
    .sort((a, b) => a.PartNumber - b.PartNumber);
  await api.call('/upload/multipart/complete', 'POST', {
    node_id: state.node_id, object_key: state.object_key, upload_id: state.upload_id, parts,
  });
  const uuid = await confirm(api, state, name, sizeBytes, sha256);
  if (statePath) fs.rmSync(statePath, { force: true });
  return uuid;
}

/**
 * Encrypt one file and copy it to one upload.am account. Returns the manifest
 * entry; re-running skips an object already present with the same size.
 */
export async function copyObjectToUploadam({
  filePath, key, endpoint, token, fetchImpl = fetch, partSizeBytes, singleLimitBytes, statePath,
}) {
  let work = null;
  // A state file means the encrypted object must survive a failed multipart run:
  // keep it at `<state>.enc` and reuse those exact bytes (and their ciphertext
  // sha256) so an already-uploaded part stays valid.
  const persistentEnc = statePath ? `${statePath}.enc` : null;
  let encPath = null;
  let meta = null;
  if (statePath && persistentEnc && fs.existsSync(statePath) && fs.existsSync(persistentEnc)) {
    try {
      const st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      const size = fs.statSync(persistentEnc).size;
      if (st && typeof st.name === 'string' && st.name.endsWith('.enc') && st.sizeBytes === size && typeof st.cipherSha256 === 'string') {
        meta = {
          plainSha256: st.name.slice(0, -4),
          ciphertextSha256: st.cipherSha256,
          ciphertextBytes: size,
          keyId: st.keyId ?? null,
          chunkCount: st.chunks ?? null,
        };
        encPath = persistentEnc;
      }
    } catch { /* corrupt state → start over */ }
  }
  if (!meta || !encPath) {
    if (persistentEnc) {
      encPath = persistentEnc;
    } else {
      work = await fsp.mkdtemp(path.join(os.tmpdir(), 'kanzhe-cold-'));
      encPath = path.join(work, 'object.enc');
    }
    meta = await encryptFileChunked(filePath, encPath, key, { chunkSize: partSizeBytes ? Math.max(1024, partSizeBytes) : undefined });
  }
  const name = `${meta.plainSha256}.enc`;
  const cleanup = async () => {
    if (work) await fsp.rm(work, { recursive: true, force: true }).catch(() => undefined);
  };
  const cleanupState = async () => {
    if (statePath) {
      fs.rmSync(statePath, { force: true });
      fs.rmSync(`${statePath}.enc`, { force: true });
    }
  };
  try {
    const api = makeApi(endpoint, token, fetchImpl);
    const existing = await findFile(api, name);
    if (existing && Number(existing.size_bytes) === meta.ciphertextBytes) {
      await cleanupState();
      return {
        name, uuid: String(existing.uuid), skipped: true, plainSha256: meta.plainSha256,
        ciphertextSha256: meta.ciphertextSha256, ciphertextBytes: meta.ciphertextBytes, keyId: meta.keyId,
        chunks: meta.chunkCount,
      };
    }
    const limit = singleLimitBytes ?? SINGLE_LIMIT;
    const uuid = meta.ciphertextBytes <= limit
      ? await uploadSingle(api, name, encPath, meta.ciphertextBytes, meta.ciphertextSha256)
      : await uploadMultipart(api, name, encPath, meta.ciphertextBytes, meta.ciphertextSha256, { partSize: partSizeBytes, statePath });
    await cleanupState();
    return {
      name, uuid, skipped: false, plainSha256: meta.plainSha256,
      ciphertextSha256: meta.ciphertextSha256, ciphertextBytes: meta.ciphertextBytes, keyId: meta.keyId,
      chunks: meta.chunkCount,
    };
  } finally {
    await cleanup();
  }
}

/**
 * Write (upload) the account manifest file `_kanzhe__manifest.json` with the
 * given entries. upload.am keeps file versions, so a replaced manifest stays
 * auditable there.
 */
export async function writeAccountManifest({ entries, endpoint, token, fetchImpl = fetch, keyId = null }) {
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'kanzhe-cold-manifest-'));
  const file = path.join(work, MANIFEST_NAME);
  try {
    const manifest = { version: 1, kind: 'kanzhe-cold-manifest', generatedAt: new Date().toISOString(), keyId, entries };
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    const api = makeApi(endpoint, token, fetchImpl);
    const existing = await findFile(api, MANIFEST_NAME);
    const bytes = fs.statSync(file).size;
    if (existing && Number(existing.size_bytes) === bytes) {
      const same = existing;
      // We cannot read an upload.am file without the wait-gated download API; a
      // same-size manifest may still differ, so re-upload when entries exist.
      if (Array.isArray(entries) && entries.length === 0) return { name: MANIFEST_NAME, uuid: String(same.uuid), skipped: true };
    }
    const crypto = await import('node:crypto');
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const uuid = bytes <= SINGLE_LIMIT
      ? await uploadSingle(api, MANIFEST_NAME, file, bytes, sha256)
      : await uploadMultipart(api, MANIFEST_NAME, file, bytes, sha256, {});
    return { name: MANIFEST_NAME, uuid, skipped: false, manifest };
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

export { decryptFileChunked, deriveKey, keyIdFor };

async function main() {
  const args = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) args[a.slice(2)] = true;
    else { args[a.slice(2)] = next; i += 1; }
  }
  if (args.plan) {
    const totalBytes = Number(args['total-gb'] ?? 0) * GIB;
    const caps = [args['acc1-gib'], args['acc2-gib'], args['acc3-gib']].map((v) => Number(v ?? 0)).filter((n) => n > 0);
    console.log(JSON.stringify(planColdCopies({ totalBytes, ...(caps.length === 3 ? { capacitiesGiB: caps } : {}) }), null, 2));
    return;
  }
  if (!args.file || !args.account) {
    console.error('usage: cold-copy.mjs --file <path> --account acc1|acc2|acc3 [--endpoint url] [--state file]  |  --plan --total-gb <n>');
    process.exit(1);
  }
  const idx = /^acc([123])$/.exec(String(args.account));
  if (!idx) throw new Error('--account must be acc1, acc2 or acc3');
  const endpoint = args.endpoint ?? process.env.MEDIA_COLD_UPLOADAM_ENDPOINT ?? 'https://upload.am';
  const token = process.env[`MEDIA_COLD_UPLOADAM_TOKEN_ACC${idx[1]}`];
  if (!token) throw new Error(`MEDIA_COLD_UPLOADAM_TOKEN_ACC${idx[1]} is not set`);
  const key = deriveKey(process.env.KANZHE_COLD_KEY ?? process.env.KANZHE_OFFSITE_KEY);
  const entry = await copyObjectToUploadam({
    filePath: args.file, key, endpoint, token,
    statePath: typeof args.state === 'string' ? args.state : undefined,
  });
  console.log(JSON.stringify({ account: args.account, ...entry }));
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`cold-copy failed: ${err.message}`);
    process.exit(1);
  });
}
