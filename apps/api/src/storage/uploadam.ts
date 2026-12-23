/**
 * upload.am cold-copy backend (REST v1, Bearer token).
 *
 * Protocol (https://upload.am/docs/api):
 *   ≤ 8 MB : POST /api/v1/upload/token → PUT presigned URL → POST /api/v1/upload/confirm
 *   > 8 MB : POST /api/v1/upload/multipart/create → sign-part → PUT part → complete → confirm
 *   `sha256` is sent in confirm so the provider verifies it on download.
 *
 * upload.am stores files under a generated uuid rather than our namespace path,
 * so the key is carried in the file name (see `uploadamFileName`) and looked up
 * by `GET /api/v1/files?q=<name>&all=1`. This backend is private: `publicUrl` is
 * always null and playback never uses it.
 */
import { open } from 'node:fs/promises';
import {
  StorageError,
  type HeadResult,
  type PutResult,
  type PutSource,
  type StorageBackend,
  type VerifyExpectation,
  type VerifyResult,
} from './types';
import { sha256OfSource, sourceSize } from './source';
import { uploadamFileName } from './keys';

const SINGLE_UPLOAD_LIMIT = 8 * 1024 * 1024;
const DEFAULT_PART_SIZE = 32 * 1024 * 1024;
const MIN_PART_SIZE = 5 * 1024 * 1024;

export interface UploadamOptions {
  endpoint: string;
  token: string;
  /** Test seam. */
  fetchImpl?: typeof fetch;
  /** Files above this size use S3 multipart (default 8 MB). */
  multipartThresholdBytes?: number;
  /** Multipart part size (default 32 MiB, clamped to ≥ 5 MiB). */
  partSizeBytes?: number;
  attempts?: number;
  retryDelayMs?: number;
}

interface UploadamFile {
  uuid: string;
  name?: string;
  original_name?: string;
  size_bytes?: number;
  sha256?: string;
  [key: string]: unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function pickData(body: unknown): Record<string, unknown> {
  const rec = asRecord(body);
  return asRecord(rec.data ?? rec);
}

function listFrom(body: unknown): UploadamFile[] {
  if (Array.isArray(body)) return body as UploadamFile[];
  const rec = asRecord(body);
  for (const key of ['data', 'files', 'items']) {
    const value = rec[key];
    if (Array.isArray(value)) return value as UploadamFile[];
    if (value && typeof value === 'object') {
      const nested = listFrom(value);
      if (nested.length > 0) return nested;
    }
  }
  return [];
}

async function readSlice(source: PutSource, start: number, length: number): Promise<Buffer> {
  if (source.data) return source.data.subarray(start, start + length);
  if (!source.filePath) throw new StorageError('put source needs data or filePath', false);
  const handle = await open(source.filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buf, 0, length, start);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export function createUploadamBackend(opts: UploadamOptions): StorageBackend {
  const endpoint = opts.endpoint.replace(/\/+$/, '');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const attempts = opts.attempts ?? 3;
  const retryDelayMs = opts.retryDelayMs ?? 400;
  const multipartThreshold = opts.multipartThresholdBytes ?? SINGLE_UPLOAD_LIMIT;
  const partSize = Math.max(MIN_PART_SIZE, opts.partSizeBytes ?? DEFAULT_PART_SIZE);

  async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const method = init.method ?? 'GET';
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const res = await fetchImpl(`${endpoint}/api/v1${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${opts.token}`,
            ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        });
        if (res.status === 204) return undefined as T;
        const text = await res.text();
        const parsed: unknown = text ? (() => { try { return JSON.parse(text); } catch { return { raw: text }; } })() : {};
        if (!res.ok) {
          const retryable = res.status === 429 || res.status >= 500;
          throw new StorageError(`upload.am ${method} ${path} answered ${res.status}: ${String(asRecord(parsed).error ?? '').slice(0, 80)}`, retryable);
        }
        return parsed as T;
      } catch (err) {
        lastError = err;
        if (err instanceof StorageError && !err.retryable) throw err;
        if (attempt >= attempts) break;
        const delay = retryDelayMs > 0 ? retryDelayMs * 2 ** (attempt - 1) : 0;
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    throw lastError instanceof StorageError
      ? lastError
      : new StorageError(`upload.am ${method} ${path} failed: ${(lastError as Error)?.message ?? 'unknown'}`, true);
  }

  async function findByFileName(name: string): Promise<UploadamFile | null> {
    const body = await api(`/files?q=${encodeURIComponent(name)}&all=1`);
    const files = listFrom(body);
    return files.find((f) => (f.name ?? f.original_name) === name) ?? null;
  }

  async function putPresigned(url: string, body: Buffer, length: number): Promise<Response> {
    const res = await fetchImpl(url, {
      method: 'PUT',
      headers: { 'Content-Length': String(length) },
      body: body as BodyInit,
    });
    if (!res.ok) {
      const retryable = res.status >= 500 || res.status === 429;
      throw new StorageError(`upload.am presigned PUT answered ${res.status}`, retryable);
    }
    return res;
  }

  async function confirmUpload(input: {
    object_key: string;
    public_uuid: string;
    node_id: number | string;
    original_name: string;
    size_bytes: number;
    sha256: string;
  }): Promise<string> {
    const body = await api('/upload/confirm', { method: 'POST', body: input });
    const data = pickData(body);
    const uuid = data.uuid ?? input.public_uuid;
    return String(uuid);
  }

  async function uploadSingle(name: string, source: PutSource, sizeBytes: number, sha256: string): Promise<PutResult> {
    const token = await api('/upload/token', { method: 'POST', body: { file_name: name, file_size: sizeBytes } });
    const info = pickData(token);
    const uploadUrl = String(info.upload_url ?? '');
    const objectKey = String(info.object_key ?? '');
    const publicUuid = String(info.public_uuid ?? '');
    const nodeId = info.node_id as number | string | undefined;
    if (!uploadUrl || !objectKey || !publicUuid || nodeId === undefined) {
      throw new StorageError('upload.am upload/token response is missing upload_url/object_key/public_uuid/node_id', false);
    }
    const bytes = source.data ?? await readSlice(source, 0, sizeBytes);
    await putPresigned(uploadUrl, bytes, sizeBytes);
    await confirmUpload({ object_key: objectKey, public_uuid: publicUuid, node_id: nodeId, original_name: name, size_bytes: sizeBytes, sha256 });
    return { key: name, sizeBytes, url: null };
  }

  async function uploadMultipart(name: string, source: PutSource, sizeBytes: number, sha256: string): Promise<PutResult> {
    const created = pickData(await api('/upload/multipart/create', { method: 'POST', body: { file_name: name, file_size: sizeBytes } }));
    const uploadId = String(created.upload_id ?? '');
    const objectKey = String(created.object_key ?? '');
    const publicUuid = String(created.public_uuid ?? '');
    const nodeId = created.node_id as number | string | undefined;
    if (!uploadId || !objectKey || !publicUuid || nodeId === undefined) {
      throw new StorageError('upload.am multipart/create response is missing upload_id/object_key/public_uuid/node_id', false);
    }
    const parts: Array<{ PartNumber: number; ETag: string }> = [];
    const totalParts = Math.ceil(sizeBytes / partSize);
    for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
      const start = (partNumber - 1) * partSize;
      const length = Math.min(partSize, sizeBytes - start);
      const signed = pickData(await api('/upload/multipart/sign-part', {
        method: 'POST',
        body: { node_id: nodeId, object_key: objectKey, upload_id: uploadId, part_number: partNumber },
      }));
      const url = String(signed.url ?? signed.upload_url ?? '');
      if (!url) throw new StorageError('upload.am sign-part response has no url', false);
      const chunk = await readSlice(source, start, length);
      const res = await putPresigned(url, chunk, chunk.length);
      const etag = res.headers.get('etag');
      if (!etag) throw new StorageError('upload.am part upload returned no ETag', true);
      parts.push({ PartNumber: partNumber, ETag: etag });
    }
    await api('/upload/multipart/complete', {
      method: 'POST',
      body: { node_id: nodeId, object_key: objectKey, upload_id: uploadId, parts },
    });
    await confirmUpload({ object_key: objectKey, public_uuid: publicUuid, node_id: nodeId, original_name: name, size_bytes: sizeBytes, sha256 });
    return { key: name, sizeBytes, url: null };
  }

  return {
    name: 'uploadam',
    publicUrl() {
      return null;
    },
    async put(key: string, source: PutSource): Promise<PutResult> {
      const name = uploadamFileName(key);
      const sizeBytes = await sourceSize(source);
      const existing = await findByFileName(name);
      if (existing && Number(existing.size_bytes) === sizeBytes) {
        return { key, sizeBytes, url: null };
      }
      const { sha256 } = await sha256OfSource(source);
      const result = sizeBytes <= multipartThreshold
        ? await uploadSingle(name, source, sizeBytes, sha256)
        : await uploadMultipart(name, source, sizeBytes, sha256);
      return { key, sizeBytes: result.sizeBytes, url: null };
    },
    async head(key: string): Promise<HeadResult | null> {
      const file = await findByFileName(uploadamFileName(key));
      return file ? { key, sizeBytes: Number(file.size_bytes ?? 0) } : null;
    },
    async delete(key: string): Promise<void> {
      const file = await findByFileName(uploadamFileName(key));
      if (!file) return;
      await api(`/files/${encodeURIComponent(String(file.uuid))}`, { method: 'DELETE' });
    },
    async healthy(): Promise<boolean> {
      try {
        await api('/me');
        return true;
      } catch {
        return false;
      }
    },
    async verify(key: string, expect: VerifyExpectation): Promise<VerifyResult> {
      try {
        const file = await findByFileName(uploadamFileName(key));
        if (!file) return { ok: false, reason: 'object missing' };
        const sizeBytes = Number(file.size_bytes ?? 0);
        if (expect.sizeBytes !== undefined && expect.sizeBytes !== sizeBytes) {
          return { ok: false, sizeBytes, reason: `size mismatch: expected ${expect.sizeBytes}, got ${sizeBytes}` };
        }
        let sha256 = typeof file.sha256 === 'string' ? file.sha256 : undefined;
        if (!sha256 && expect.sha256 !== undefined) {
          const detail = pickData(await api(`/files/${encodeURIComponent(String(file.uuid))}`));
          if (typeof detail.sha256 === 'string') sha256 = detail.sha256;
        }
        if (expect.sha256 !== undefined && sha256 !== undefined && sha256 !== expect.sha256) {
          return { ok: false, sizeBytes, sha256, reason: 'sha256 mismatch' };
        }
        return { ok: true, sizeBytes, ...(sha256 ? { sha256 } : {}) };
      } catch (err) {
        return { ok: false, reason: `verify failed: ${(err as Error).message}` };
      }
    },
  };
}
