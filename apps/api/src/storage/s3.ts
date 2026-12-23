/**
 * Private S3 backend (ParsPack master + ArvanCloud recovery kit).
 *
 * Endpoint/bucket/region/keys come from env (path-style is the default because
 * ParsPack is confirmed path-style). Buckets stay private: `publicUrl` is null
 * and playback never comes from S3.
 */
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  StorageError,
  type HeadResult,
  type PutResult,
  type PutSource,
  type StorageBackend,
  type StorageBackendName,
  type VerifyExpectation,
  type VerifyResult,
} from './types';
import { sourceSize } from './source';

/** Minimal seam over S3Client#send for tests. */
export interface S3ClientLike {
  send(command: unknown): Promise<Record<string, unknown>>;
}

export interface S3BackendOptions {
  name: Extract<StorageBackendName, 's3-master' | 'arvan'>;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  clientFactory?: () => S3ClientLike;
  attempts?: number;
  retryDelayMs?: number;
}

function statusOf(err: unknown): number | undefined {
  const e = err as { $metadata?: { httpStatusCode?: number }; name?: string };
  return e?.$metadata?.httpStatusCode;
}

function isNotFound(err: unknown): boolean {
  const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.Code === 'NoSuchKey'
    || e?.$metadata?.httpStatusCode === 404;
}

function isRetryable(err: unknown): boolean {
  if (err instanceof StorageError) return err.retryable;
  const status = statusOf(err);
  return status === undefined || status >= 500 || status === 429;
}

async function hashStream(body: unknown): Promise<{ sha256: string; sizeBytes: number }> {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  const iterable = body as AsyncIterable<Uint8Array> | undefined;
  if (!iterable || typeof iterable[Symbol.asyncIterator] !== 'function') {
    throw new StorageError('S3 GetObject body is not a stream', true);
  }
  for await (const chunk of iterable) {
    hash.update(chunk);
    sizeBytes += chunk.length;
  }
  return { sha256: hash.digest('hex'), sizeBytes };
}

export function createS3Backend(opts: S3BackendOptions): StorageBackend {
  const attempts = opts.attempts ?? 3;
  const retryDelayMs = opts.retryDelayMs ?? 400;
  const client: S3ClientLike = opts.clientFactory
    ? opts.clientFactory()
    : new S3Client({
        endpoint: opts.endpoint,
        region: opts.region,
        forcePathStyle: opts.forcePathStyle !== false,
        credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
      });

  async function call<T = Record<string, unknown>>(command: unknown): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return (await client.send(command)) as T;
      } catch (err) {
        lastError = err;
        if (attempt >= attempts || !isRetryable(err)) break;
        const delay = retryDelayMs > 0 ? retryDelayMs * 2 ** (attempt - 1) : 0;
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    const message = lastError instanceof Error ? lastError.message : String(lastError);
    const wrapped = new StorageError(`S3 ${opts.name} request failed: ${message}`, isRetryable(lastError)) as StorageError & { cause?: unknown };
    wrapped.cause = lastError;
    throw wrapped;
  }

  return {
    name: opts.name,
    bucket: opts.bucket,
    publicUrl() {
      return null;
    },
    async put(key: string, source: PutSource): Promise<PutResult> {
      const sizeBytes = await sourceSize(source);
      const existing = await this.head(key);
      if (existing && existing.sizeBytes === sizeBytes) return { key, sizeBytes, url: null };
      const Body = source.data ? source.data : source.filePath ? createReadStream(source.filePath) : undefined;
      if (!Body) throw new StorageError('put source needs data or filePath', false);
      await call(new PutObjectCommand({
        Bucket: opts.bucket,
        Key: key,
        Body,
        ContentLength: sizeBytes,
        ...(source.contentType ? { ContentType: source.contentType } : {}),
      }));
      return { key, sizeBytes, url: null };
    },
    async head(key: string): Promise<HeadResult | null> {
      try {
        const res = await call<{ ContentLength?: number }>(new HeadObjectCommand({ Bucket: opts.bucket, Key: key }));
        return { key, sizeBytes: Number(res.ContentLength ?? 0) };
      } catch (err) {
        const cause = (err as StorageError & { cause?: unknown }).cause;
        if (isNotFound(err) || isNotFound(cause)) return null;
        throw err;
      }
    },
    async delete(key: string): Promise<void> {
      try {
        await call(new DeleteObjectCommand({ Bucket: opts.bucket, Key: key }));
      } catch (err) {
        if (!isNotFound(err)) throw err;
      }
    },
    async healthy(): Promise<boolean> {
      try {
        await call(new HeadBucketCommand({ Bucket: opts.bucket }));
        return true;
      } catch {
        return false;
      }
    },
    async verify(key: string, expect: VerifyExpectation): Promise<VerifyResult> {
      let head: HeadResult | null;
      try {
        head = await this.head(key);
      } catch (err) {
        return { ok: false, reason: `head failed: ${(err as Error).message}` };
      }
      if (!head) return { ok: false, reason: 'object missing' };
      if (expect.sizeBytes !== undefined && expect.sizeBytes !== head.sizeBytes) {
        return { ok: false, sizeBytes: head.sizeBytes, reason: `size mismatch: expected ${expect.sizeBytes}, got ${head.sizeBytes}` };
      }
      if (expect.sha256 === undefined) return { ok: true, sizeBytes: head.sizeBytes };
      try {
        const res = await call<{ Body?: unknown }>(new GetObjectCommand({ Bucket: opts.bucket, Key: key }));
        const { sha256 } = await hashStream(res.Body);
        if (sha256 !== expect.sha256) return { ok: false, sizeBytes: head.sizeBytes, sha256, reason: 'sha256 mismatch' };
        return { ok: true, sizeBytes: head.sizeBytes, sha256 };
      } catch (err) {
        return { ok: false, reason: `verify read failed: ${(err as Error).message}` };
      }
    },
  };
}
