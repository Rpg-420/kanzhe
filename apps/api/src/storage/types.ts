import { createHash } from 'node:crypto';

/**
 * Storage driver contract.
 *
 * The media storage plan (docs/STORAGE-CDN-PLAN-FA.md) keeps one interface for
 * every destination: the local disk during development, the Hot download host
 * over explicit FTPS, the private S3 buckets (master + Arvan recovery kit), the
 * upload.am cold copy and an in-memory mock for tests. Nothing in this module
 * touches the network; every driver implements the same six operations so the
 * pipeline, the doctor and the contract tests stay backend-agnostic.
 */
export type StorageBackendName = 'local' | 'ftp-hot' | 's3-master' | 'arvan' | 'uploadam' | 'mock';

/** Either an in-memory buffer or a path to a real file. */
export interface PutSource {
  data?: Buffer;
  filePath?: string;
  /** Byte length, when known without a stat (required for streamed bodies). */
  size?: number;
  contentType?: string;
}

export interface PutResult {
  key: string;
  sizeBytes: number;
  /** Public URL when the backend serves public files (Hot/CDN); null when private. */
  url: string | null;
}

export interface HeadResult {
  key: string;
  sizeBytes: number;
}

export interface VerifyExpectation {
  sizeBytes?: number;
  sha256?: string;
}

export interface VerifyResult {
  ok: boolean;
  sizeBytes?: number;
  sha256?: string;
  reason?: string;
}

export interface StorageBackend {
  readonly name: StorageBackendName;
  /** Bucket segment for replica uniqueness ('' for flat backends like FTP/local). */
  readonly bucket?: string;
  /** Upload (or confirm an existing identical object). Idempotent per key. */
  put(key: string, source: PutSource): Promise<PutResult>;
  /** Object metadata, or null when the key does not exist. */
  head(key: string): Promise<HeadResult | null>;
  /** Remove the object; deleting a missing key succeeds. */
  delete(key: string): Promise<void>;
  /** Public base + key, or null when the backend is private. */
  publicUrl(key: string): string | null;
  /** Cheap reachability probe used by storage:doctor. */
  healthy(): Promise<boolean>;
  /** Re-download/-read the object and compare size and/or sha256. */
  verify(key: string, expect: VerifyExpectation): Promise<VerifyResult>;
}

/** Base class for driver errors; `retryable` drives the pipeline backoff. */
export class StorageError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable = true) {
    super(message);
    this.name = 'StorageError';
    this.retryable = retryable;
  }
}

/** Reject keys that could escape a backend namespace or break a URL. */
export function assertSafeKey(key: string): string {
  if (typeof key !== 'string' || key.length === 0 || key.length > 512) {
    throw new StorageError('storage key must be a non-empty string under 512 chars', false);
  }
  if (key.startsWith('/') || key.endsWith('/') || key.includes('\\') || key.includes('\0')) {
    throw new StorageError('storage key must be a relative POSIX path', false);
  }
  if (key.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new StorageError('storage key may not contain empty, "." or ".." segments', false);
  }
  if (!/^[A-Za-z0-9._/-]+$/.test(key)) {
    throw new StorageError('storage key contains unsupported characters', false);
  }
  return key;
}

/** Join a base URL and a key without doubling slashes. */
export function joinPublicUrl(base: string, key: string): string {
  return `${base.replace(/\/+$/, '')}/${assertSafeKey(key)}`;
}

/** sha256 of a buffer. */
export function sha256Buffer(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}
