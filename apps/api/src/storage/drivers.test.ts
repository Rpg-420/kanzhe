import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { FTPError, type AccessOptions } from 'basic-ftp';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import type { StorageBackend } from './types';
import { createMockBackend } from './mock';
import { createLocalBackend } from './local';
import { createFtpHotBackend, type FtpClientLike } from './ftp-hot';
import { createS3Backend, type S3ClientLike } from './s3';
import { createUploadamBackend } from './uploadam';
import { sha256Buffer } from './types';

const sha = (buf: Buffer) => sha256Buffer(buf);
const KEY_A = `audio/v1/ab/${'ab'.repeat(32)}.mp3`;
const KEY_B = `audio/v1/cd/${'cd'.repeat(32)}.mp3`;
const BODY_A = Buffer.from('first-audio-body-0123456789');
const BODY_B = Buffer.from('second-audio-body-abcdefghij');

/** The six-operation contract every driver must satisfy. */
async function runContract(name: string, backend: StorageBackend) {
  const a = await backend.put(KEY_A, { data: BODY_A, contentType: 'audio/mpeg' });
  assert.equal(a.key, KEY_A, name);
  assert.equal(a.sizeBytes, BODY_A.length, name);
  assert.deepEqual(await backend.head(KEY_A), { key: KEY_A, sizeBytes: BODY_A.length }, name);
  assert.equal(await backend.head(KEY_B), null, name);

  const okVerify = await backend.verify(KEY_A, { sizeBytes: BODY_A.length, sha256: sha(BODY_A) });
  assert.equal(okVerify.ok, true, `${name}: ${okVerify.reason ?? ''}`);
  const wrongHash = await backend.verify(KEY_A, { sha256: 'f'.repeat(64) });
  assert.equal(wrongHash.ok, false, name);
  const wrongSize = await backend.verify(KEY_A, { sizeBytes: BODY_A.length + 1 });
  assert.equal(wrongSize.ok, false, name);

  // Idempotent re-put of the same bytes at the same content-addressed key.
  const again = await backend.put(KEY_A, { data: BODY_A });
  assert.equal(again.sizeBytes, BODY_A.length, name);
  assert.equal(await backend.verify(KEY_A, { sha256: sha(BODY_A) }).then((r) => r.ok), true, name);

  await backend.put(KEY_B, { data: BODY_B });
  assert.equal(await backend.head(KEY_B).then((h) => h?.sizeBytes), BODY_B.length, name);

  // Deleting B must not touch A; deleting a missing key succeeds.
  await backend.delete(KEY_B);
  assert.equal(await backend.head(KEY_B), null, name);
  assert.equal(await backend.head(KEY_A).then((h) => h?.sizeBytes), BODY_A.length, name);
  await backend.delete(KEY_B);
  await backend.delete(KEY_A);
  assert.equal(await backend.head(KEY_A), null, name);
}

test('mock backend satisfies the storage contract', async () => {
  await runContract('mock', createMockBackend());
});

test('local backend satisfies the storage contract and writes atomically', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'storage-local-'));
  try {
    const backend = createLocalBackend({ root: dir });
    await runContract('local', backend);
    await backend.put(KEY_A, { data: BODY_A });
    const leftover = (await fsp.readdir(path.join(dir, 'audio/v1/ab'))).filter((f) => f.includes('.part-'));
    assert.deepEqual(leftover, [], 'no .part temp files may be left behind');
    assert.equal(backend.publicUrl(KEY_A), null);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

/** In-memory FTP server fake implementing the subset basic-ftp uses. */
class FakeFtp implements FtpClientLike {
  static files = new Map<string, Buffer>();
  static dirs = new Set<string>(['/', '/audio', '/audio/v1', '/audio/v1/ab', '/audio/v1/cd']);
  static accesses: AccessOptions[] = [];
  static failUploads = 0;
  static truncateUploads = false;
  static missingRoot = false;
  static removed: string[] = [];
  files = FakeFtp.files;
  dirs = FakeFtp.dirs;
  reset() {
    FakeFtp.files = new Map();
    this.files = FakeFtp.files;
    FakeFtp.dirs = new Set(['/', '/audio', '/audio/v1', '/audio/v1/ab', '/audio/v1/cd']);
    this.dirs = FakeFtp.dirs;
    FakeFtp.accesses = [];
    FakeFtp.failUploads = 0;
    FakeFtp.truncateUploads = false;
    FakeFtp.missingRoot = false;
    FakeFtp.removed = [];
  }
  async access(options: AccessOptions) {
    FakeFtp.accesses.push(options);
  }
  close() {}
  async cd(remotePath: string) {
    if (FakeFtp.missingRoot || !this.dirs.has(remotePath)) throw new FTPError({ code: 550, message: '550 no dir' });
  }
  async pwd() {
    return '/';
  }
  async ensureDir(remotePath: string) {
    this.dirs.add(remotePath);
  }
  private notFound() {
    return new FTPError({ code: 550, message: '550 no file' });
  }
  async size(remotePath: string) {
    const file = this.files.get(remotePath);
    if (!file) throw this.notFound();
    return file.length;
  }
  async uploadFrom(source: Readable | string, toRemotePath: string) {
    if (FakeFtp.failUploads > 0) {
      FakeFtp.failUploads -= 1;
      throw new Error('421 transient ftp failure');
    }
    const chunks: Buffer[] = [];
    if (typeof source === 'string') chunks.push(await fsp.readFile(source));
    else for await (const chunk of source) chunks.push(Buffer.from(chunk as Buffer));
    const data = Buffer.concat(chunks);
    this.files.set(toRemotePath, FakeFtp.truncateUploads ? data.subarray(0, data.length - 3) : data);
  }
  async downloadTo(destination: Writable | string, fromRemotePath: string) {
    const file = this.files.get(fromRemotePath);
    if (!file) throw this.notFound();
    if (typeof destination === 'string') {
      await fsp.writeFile(destination, file);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      destination.write(file, (err) => (err ? reject(err) : resolve()));
      destination.end();
    });
  }
  async rename(from: string, to: string) {
    const file = this.files.get(from);
    if (!file) throw this.notFound();
    this.files.delete(from);
    this.files.set(to, file);
  }
  async remove(remotePath: string) {
    FakeFtp.removed.push(remotePath);
    if (!this.files.has(remotePath)) throw this.notFound();
    this.files.delete(remotePath);
  }
}

test('ftp-hot backend satisfies the contract over a fake FTP server', async () => {
  const fake = new FakeFtp();
  fake.reset();
  let created = 0;
  const backend = createFtpHotBackend({
    host: 'dl2.example.ir',
    user: 'kanzhe',
    password: 'pw',
    root: '/',
    publicBase: 'https://dl2.example.ir',
    retryDelayMs: 0,
    clientFactory: () => { created += 1; return fake; },
  });
  await runContract('ftp-hot', backend);
  assert.ok(created > 0);
  assert.equal(backend.publicUrl(KEY_A), `https://dl2.example.ir/${KEY_A}`);
  // The first connection must be explicit TLS and must not disable verification.
  assert.equal(FakeFtp.accesses[0]?.secure, true);
  assert.equal(FakeFtp.accesses[0]?.secureOptions, undefined, 'TLS verification is not blindly disabled');
});

test('ftp-hot uploads to .part, checks SIZE and renames into the final key', async () => {
  const fake = new FakeFtp();
  fake.reset();
  const backend = createFtpHotBackend({
    host: 'h', user: 'u', password: 'p', root: '/', publicBase: 'https://dl2.example.ir',
    retryDelayMs: 0, clientFactory: () => fake,
  });
  await backend.put(KEY_A, { data: BODY_A });
  assert.ok(FakeFtp.files.has(`/${KEY_A}`));
  assert.deepEqual([...FakeFtp.files.keys()].filter((k) => k.includes('.part-')), [], 'no temp object may remain');
  assert.equal(FakeFtp.removed.includes(`/${KEY_A}.part-`), false);
});

test('ftp-hot refuses a truncated upload and never publishes the final key', async () => {
  const fake = new FakeFtp();
  fake.reset();
  FakeFtp.truncateUploads = true;
  const backend = createFtpHotBackend({
    host: 'h', user: 'u', password: 'p', root: '/', publicBase: 'https://dl2.example.ir',
    retryDelayMs: 0, attempts: 2, clientFactory: () => fake,
  });
  await assert.rejects(() => backend.put(KEY_A, { data: BODY_A }), /size mismatch/);
  assert.equal(FakeFtp.files.has(`/${KEY_A}`), false, 'final key must not exist after a failed upload');
  assert.ok(FakeFtp.removed.some((p) => p.includes('.part-')), 'the temp file is cleaned up');
});

test('ftp-hot retries a transient upload failure and succeeds', async () => {
  const fake = new FakeFtp();
  fake.reset();
  FakeFtp.failUploads = 1;
  const backend = createFtpHotBackend({
    host: 'h', user: 'u', password: 'p', root: '/', publicBase: 'https://dl2.example.ir',
    retryDelayMs: 0, attempts: 3, clientFactory: () => fake,
  });
  const res = await backend.put(KEY_A, { data: BODY_A });
  assert.equal(res.sizeBytes, BODY_A.length);
  assert.ok(FakeFtp.files.has(`/${KEY_A}`));
});

test('ftp-hot fails when the configured root directory does not exist', async () => {
  const fake = new FakeFtp();
  fake.reset();
  FakeFtp.missingRoot = true;
  const backend = createFtpHotBackend({
    host: 'h', user: 'u', password: 'p', root: '/wrong', publicBase: 'https://dl2.example.ir',
    retryDelayMs: 0, attempts: 3, clientFactory: () => fake,
  });
  await assert.rejects(() => backend.healthy().then((ok) => { if (!ok) throw new Error('unhealthy'); }), /unhealthy/);
  await assert.rejects(() => backend.put(KEY_A, { data: BODY_A }), /root directory/);
});

/** In-memory S3 fake keyed by bucket/key. */
class FakeS3 {
  objects = new Map<string, Buffer>();
  failNext = 0;
  async send(command: unknown): Promise<Record<string, unknown>> {
    const cmd = command as { input: Record<string, unknown> };
    const bucket = String(cmd.input.Bucket ?? '');
    const key = String(cmd.input.Key ?? '');
    const id = `${bucket}/${key}`;
    if (this.failNext > 0 && !(command instanceof HeadBucketCommand)) {
      this.failNext -= 1;
      throw Object.assign(new Error('503 slow down'), { $metadata: { httpStatusCode: 503 } });
    }
    if (command instanceof PutObjectCommand) {
      const body = cmd.input.Body as Buffer | AsyncIterable<Buffer>;
      const chunks: Buffer[] = [];
      if (Buffer.isBuffer(body)) chunks.push(body);
      else for await (const c of body) chunks.push(Buffer.from(c));
      this.objects.set(id, Buffer.concat(chunks));
      return { ETag: '"x"' };
    }
    if (command instanceof HeadObjectCommand) {
      const data = this.objects.get(id);
      if (!data) throw Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
      return { ContentLength: data.length };
    }
    if (command instanceof GetObjectCommand) {
      const data = this.objects.get(id);
      if (!data) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
      return { Body: Readable.from([data]) };
    }
    if (command instanceof DeleteObjectCommand) {
      this.objects.delete(id);
      return {};
    }
    if (command instanceof HeadBucketCommand) return {};
    throw new Error(`unexpected S3 command ${String((command as object).constructor?.name)}`);
  }
}

test('s3 backend satisfies the contract and never exposes a public URL', async () => {
  const fake = new FakeS3();
  const client: S3ClientLike = { send: (cmd) => fake.send(cmd) };
  const backend = createS3Backend({
    name: 's3-master', endpoint: 'https://c388443.parspack.net', region: 'us-east-1',
    bucket: 'c388443', accessKeyId: 'k', secretAccessKey: 's', clientFactory: () => client, retryDelayMs: 0,
  });
  await runContract('s3', backend);
  assert.equal(backend.publicUrl(KEY_A), null);
  assert.equal(await backend.healthy(), true);
});

test('s3 backend retries a transient 503 and reports missing objects as null', async () => {
  const fake = new FakeS3();
  fake.failNext = 1;
  const backend = createS3Backend({
    name: 'arvan', endpoint: 'https://s3.ir-central1.arvanstorage.ir', region: 'ir-thr-at1',
    bucket: 'kanzhe-meta-backup', accessKeyId: 'k', secretAccessKey: 's',
    clientFactory: () => ({ send: (cmd) => fake.send(cmd) }), retryDelayMs: 0, attempts: 3,
  });
  const res = await backend.put(KEY_A, { data: BODY_A });
  assert.equal(res.sizeBytes, BODY_A.length);
  assert.equal(await backend.head(KEY_B), null);
});

/** Fetch fake for upload.am REST + presigned PUTs. */
function fakeUploadamFetch() {
  const endpoint = 'https://upload.am';
  const state = {
    pending: new Map<string, { name: string; size: number; body?: Buffer }>(),
    files: new Map<string, { uuid: string; name: string; size_bytes: number; sha256: string }>(),
    multipart: new Map<string, { name: string; size: number; parts: Map<number, Buffer> }>(),
    assembled: new Map<string, Buffer>(),
    meCalls: 0,
    singleUploads: 0,
    multipartUploads: 0,
    nextId: 1,
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const u = new URL(url);
    if (u.pathname.startsWith('/mp/')) {
      // presigned part PUT
      const [, , uploadId, part] = u.pathname.split('/');
      const entry = state.multipart.get(uploadId);
      if (!entry) return new Response('no upload', { status: 404 });
      entry.parts.set(Number(part), Buffer.from(init?.body as Buffer));
      return new Response(null, { status: 200, headers: { ETag: `"etag-${part}"` } });
    }
    if (u.pathname.startsWith('/put/')) {
      const id = u.pathname.slice('/put/'.length);
      const entry = state.pending.get(id);
      if (!entry) return new Response('no token', { status: 404 });
      state.singleUploads += 1;
      entry.body = Buffer.from(init?.body as Buffer);
      return new Response(null, { status: 200 });
    }
    if (u.pathname === '/api/v1/me') {
      state.meCalls += 1;
      return json({ data: { email: 'test@example.invalid' } });
    }
    if (u.pathname === '/api/v1/upload/token' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { file_name: string; file_size: number };
      const id = `obj-${state.nextId++}`;
      state.pending.set(id, { name: body.file_name, size: body.file_size });
      return json({ upload_url: `${endpoint}/put/${id}`, object_key: id, public_uuid: `uuid-${id}`, node_id: 1 });
    }
    if (u.pathname === '/api/v1/upload/confirm' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { object_key: string; original_name: string; size_bytes: number; sha256: string; public_uuid: string };
      const uuid = `uuid-${body.object_key}`;
      state.files.set(uuid, { uuid, name: body.original_name, size_bytes: body.size_bytes, sha256: body.sha256 });
      return json({ data: { uuid, name: body.original_name, size_bytes: body.size_bytes } });
    }
    if (u.pathname === '/api/v1/upload/multipart/create' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { file_name: string; file_size: number };
      const id = `obj-${state.nextId++}`;
      state.multipart.set(id, { name: body.file_name, size: body.file_size, parts: new Map() });
      return json({ upload_id: `up-${id}`, object_key: id, public_uuid: `uuid-${id}`, node_id: 1 });
    }
    if (u.pathname === '/api/v1/upload/multipart/sign-part' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { upload_id: string; part_number: number };
      const id = body.upload_id.replace(/^up-/, '');
      return json({ url: `${endpoint}/mp/${id}/${body.part_number}` });
    }
    if (u.pathname === '/api/v1/upload/multipart/complete' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { upload_id: string; object_key: string; parts: Array<{ PartNumber: number }> };
      const entry = state.multipart.get(body.object_key);
      if (!entry) return json({ error: 'multipart_complete_rejected' }, 422);
      const ordered = [...entry.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b);
      state.assembled.set(body.object_key, Buffer.concat(ordered));
      state.multipartUploads += 1;
      return json({ status: 'ok' });
    }
    if (u.pathname === '/api/v1/files' && method === 'GET') {
      const q = u.searchParams.get('q') ?? '';
      const list = [...state.files.values()].filter((f) => f.name === q);
      return json({ data: list });
    }
    const fileMatch = /^\/api\/v1\/files\/([^/]+)$/.exec(u.pathname);
    if (fileMatch) {
      const uuid = decodeURIComponent(fileMatch[1]);
      if (method === 'DELETE') {
        state.files.delete(uuid);
        return new Response(null, { status: 204 });
      }
      const file = state.files.get(uuid);
      return file ? json({ data: file }) : json({ error: 'not_found' }, 404);
    }
    return json({ error: 'unhandled' }, 404);
  }) as typeof fetch;
  return { endpoint, state, fetchImpl };
}

test('uploadam backend satisfies the contract with single-file uploads', async () => {
  const fake = fakeUploadamFetch();
  const backend = createUploadamBackend({
    endpoint: fake.endpoint, token: 'test-token', fetchImpl: fake.fetchImpl, retryDelayMs: 0,
  });
  await runContract('uploadam', backend);
  assert.equal(fake.state.singleUploads > 0, true);
  assert.equal(backend.publicUrl(KEY_A), null);
  assert.equal(await backend.healthy(), true);
  assert.ok(fake.state.meCalls > 0);
});

test('uploadam backend switches to multipart above the threshold and confirms sha256', async () => {
  const fake = fakeUploadamFetch();
  const big = Buffer.alloc(64 * 1024, 7);
  const backend = createUploadamBackend({
    endpoint: fake.endpoint, token: 'test-token', fetchImpl: fake.fetchImpl,
    multipartThresholdBytes: 1024, partSizeBytes: 5 * 1024 * 1024, retryDelayMs: 0,
  });
  const res = await backend.put(KEY_A, { data: big });
  assert.equal(res.sizeBytes, big.length);
  assert.equal(fake.state.multipartUploads, 1);
  assert.equal(fake.state.files.get(`uuid-obj-1`)?.sha256, sha(big));
  const verified = await backend.verify(KEY_A, { sizeBytes: big.length, sha256: sha(big) });
  assert.equal(verified.ok, true, verified.reason);
});

test('uploadam backend reports a missing object and deletes by uuid', async () => {
  const fake = fakeUploadamFetch();
  const backend = createUploadamBackend({ endpoint: fake.endpoint, token: 't', fetchImpl: fake.fetchImpl, retryDelayMs: 0 });
  assert.equal(await backend.head(KEY_A), null);
  assert.deepEqual(await backend.verify(KEY_A, { sha256: sha(BODY_A) }), { ok: false, reason: 'object missing' });
  await backend.delete(KEY_B); // no-op when missing
  await backend.put(KEY_A, { data: BODY_A });
  await backend.delete(KEY_A);
  assert.equal(await backend.head(KEY_A), null);
});
