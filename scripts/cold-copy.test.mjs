import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { decryptFileChunked, deriveKey, keyIdFor } from './cold-crypto.mjs';
import { copyObjectToUploadam, planColdCopies, writeAccountManifest, GIB, MANIFEST_NAME } from './cold-copy.mjs';

test('planColdCopies applies the 95/150 GB capacity rule', () => {
  const three = planColdCopies({ totalBytes: 50 * GIB });
  assert.equal(three.copies, 3);
  assert.equal(three.fits, true);
  assert.deepEqual(three.accounts.map((a) => a.usedGiB), [50, 50, 50]);

  const two = planColdCopies({ totalBytes: 120 * GIB });
  assert.equal(two.copies, 2);
  assert.equal(two.fits, true);
  assert.ok(two.accounts.some((a) => a.copyIndex.includes(1)));
  assert.ok(two.recommendation.includes('two logical copies'));

  const one = planColdCopies({ totalBytes: 200 * GIB });
  assert.equal(one.copies, 1);
  assert.match(one.recommendation, /exceeds 150 GiB.*second cheap cold tier/);

  const tight = planColdCopies({ totalBytes: 90 * GIB, capacitiesGiB: [100, 100, 100] });
  assert.equal(tight.copies, 3);
  const impossible = planColdCopies({ totalBytes: 70 * GIB, capacitiesGiB: [64, 64, 64] });
  assert.equal(impossible.copies, 2, 'three 70 GiB copies (210 GiB) do not fit in 192 GiB; two do');
  assert.equal(impossible.fits, false);
  assert.equal(planColdCopies({ totalBytes: 0 }).copies, 0);
});

function fakeUploadam() {
  const endpoint = 'https://upload.am.test';
  const state = { files: new Map(), pending: new Map(), parts: new Map(), uploads: new Map(), puts: {}, nextId: 1, failPartOnce: null };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const notFound = () => json({ error: 'not_found' }, 404);
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = (init.method ?? 'GET').toUpperCase();
    if (u.pathname.startsWith('/put/')) {
      const id = u.pathname.slice(5);
      const p = state.pending.get(id);
      if (!p) return new Response('no token', { status: 404 });
      p.body = Buffer.from(init.body);
      state.puts[id] = (state.puts[id] ?? 0) + 1;
      return new Response(null, { status: 200 });
    }
    const mp = /^\/mp\/([^/]+)\/(\d+)$/.exec(u.pathname);
    if (mp) {
      const [, uploadId, part] = mp;
      if (state.failPartOnce === Number(part)) {
        state.failPartOnce = null;
        return new Response('boom', { status: 500 });
      }
      const up = state.uploads.get(uploadId);
      if (!up) return new Response('no upload', { status: 404 });
      up.parts.set(Number(part), Buffer.from(init.body));
      state.puts[`${uploadId}:${part}`] = (state.puts[`${uploadId}:${part}`] ?? 0) + 1;
      return new Response(null, { status: 200, headers: { ETag: `"etag-${part}"` } });
    }
    if (u.pathname === '/api/v1/upload/token' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      const id = `obj-${state.nextId++}`;
      state.pending.set(id, { name: body.file_name });
      return json({ upload_url: `${endpoint}/put/${id}`, object_key: id, public_uuid: `uuid-${id}`, node_id: 1 });
    }
    if (u.pathname === '/api/v1/upload/multipart/create' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      const id = `mp-${state.nextId++}`;
      state.uploads.set(`up-${id}`, { name: body.file_name, parts: new Map() });
      return json({ upload_id: `up-${id}`, object_key: id, public_uuid: `uuid-${id}`, node_id: 1 });
    }
    if (u.pathname === '/api/v1/upload/multipart/sign-part' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      return json({ url: `${endpoint}/mp/${body.upload_id}/${body.part_number}` });
    }
    if (u.pathname === '/api/v1/upload/multipart/complete' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      const key = body.object_key;
      const up = state.uploads.get(body.upload_id);
      if (!up) return json({ error: 'multipart_complete_rejected' }, 422);
      const ordered = [...up.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b);
      state.parts.set(key, Buffer.concat(ordered));
      return json({ status: 'ok' });
    }
    if (u.pathname === '/api/v1/upload/confirm' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      const pending = state.pending.get(body.object_key);
      const bytes = pending?.body ?? state.parts.get(body.object_key);
      if (!bytes) return json({ error: 'no bytes' }, 422);
      const uuid = `uuid-${body.object_key}`;
      state.files.set(uuid, { uuid, name: body.original_name, size_bytes: body.size_bytes, sha256: body.sha256, body: bytes });
      return json({ data: { uuid, name: body.original_name, size_bytes: body.size_bytes } });
    }
    if (u.pathname === '/api/v1/files' && method === 'GET') {
      const q = u.searchParams.get('q') ?? '';
      const list = [...state.files.values()].filter((f) => f.name === q).map((f) => { const copy = { ...f }; delete copy.body; return copy; });
      return json({ data: list });
    }
    return notFound();
  };
  return { endpoint, state, fetchImpl };
}

test('copyObjectToUploadam uploads an encrypted object, is idempotent, and round-trips', async () => {
  const fake = fakeUploadam();
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'coldcopy-'));
  try {
    const file = path.join(dir, 'track.mp3');
    const original = Buffer.concat([Buffer.from('ID3'), crypto.randomBytes(4000)]);
    await fsp.writeFile(file, original);
    const key = deriveKey('offsite-passphrase-'.repeat(2));
    const opts = { filePath: file, key, endpoint: fake.endpoint, token: 'tok', fetchImpl: fake.fetchImpl };

    const first = await copyObjectToUploadam(opts);
    assert.equal(first.skipped, false);
    assert.equal(first.name, `${first.plainSha256}.enc`);
    assert.equal(first.keyId, keyIdFor(key));
    const stored = fake.state.files.get(first.uuid);
    assert.ok(stored);
    assert.equal(stored.sha256, first.ciphertextSha256, 'confirm receives the ciphertext sha256');
    assert.equal(stored.name, first.name);
    assert.equal(stored.body.subarray(0, 8).toString(), 'KZCOLD1\n');

    // Decrypt what actually landed on upload.am and compare with the original.
    const encFile = path.join(dir, 'downloaded.enc');
    const outFile = path.join(dir, 'plain.out');
    await fsp.writeFile(encFile, stored.body);
    const dec = await decryptFileChunked(encFile, outFile, key);
    assert.equal(dec.plainSha256, first.plainSha256);
    assert.deepEqual(await fsp.readFile(outFile), original);

    const second = await copyObjectToUploadam(opts);
    assert.equal(second.skipped, true);
    assert.equal(second.uuid, first.uuid);
    assert.equal(fake.state.files.size, 1, 'no duplicate file row on re-run');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('multipart copy resumes from the state file after a failed part', async () => {
  const fake = fakeUploadam();
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'coldcopy-mp-'));
  try {
    const file = path.join(dir, 'big.mp3');
    await fsp.writeFile(file, crypto.randomBytes(6 * 1024 * 1024));
    const key = deriveKey('k'.repeat(40));
    const statePath = path.join(dir, 'upload.state.json');
    const opts = {
      filePath: file, key, endpoint: fake.endpoint, token: 'tok', fetchImpl: fake.fetchImpl,
      singleLimitBytes: 1024, partSizeBytes: 5 * 1024 * 1024, statePath,
    };
    fake.state.failPartOnce = 2;
    await assert.rejects(() => copyObjectToUploadam(opts), /presigned PUT|→ 500/);
    assert.ok(fs.existsSync(statePath), 'state file survives the failure');
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.ok(saved.parts['1'], 'part 1 ETag was saved');

    const part1PutsBefore = Object.entries(fake.state.puts).filter(([k]) => k.endsWith(':1')).reduce((a, [, n]) => a + n, 0);
    const res = await copyObjectToUploadam(opts);
    assert.equal(res.skipped, false);
    const part1PutsAfter = Object.entries(fake.state.puts).filter(([k]) => k.endsWith(':1')).reduce((a, [, n]) => a + n, 0);
    assert.equal(part1PutsAfter, part1PutsBefore, 'the already-uploaded part is not sent again');
    assert.equal(fs.existsSync(statePath), false, 'state file removed after success');
    const stored = fake.state.files.get(res.uuid);
    const outFile = path.join(dir, 'roundtrip.mp3');
    const encFile = path.join(dir, 'enc.bin');
    await fsp.writeFile(encFile, stored.body);
    await decryptFileChunked(encFile, outFile, key);
    assert.deepEqual(await fsp.readFile(outFile), await fsp.readFile(file));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('writeAccountManifest uploads _kanzhe__manifest.json with entries', async () => {
  const fake = fakeUploadam();
  const res = await writeAccountManifest({
    entries: [{ name: 'abc.enc', uuid: 'uuid-1', size: 10 }],
    endpoint: fake.endpoint, token: 'tok', fetchImpl: fake.fetchImpl, keyId: 'kid',
  });
  assert.equal(res.name, MANIFEST_NAME);
  assert.equal(res.skipped, false);
  const stored = fake.state.files.get(res.uuid);
  assert.equal(stored.name, MANIFEST_NAME);
  const parsed = JSON.parse(stored.body.toString('utf8'));
  assert.equal(parsed.kind, 'kanzhe-cold-manifest');
  assert.equal(parsed.keyId, 'kid');
  assert.equal(parsed.entries.length, 1);
});
