/**
 * In-memory backend for contract tests and CI: no network, no credentials.
 * It can be told to fail the first N puts to exercise retry/backoff logic.
 */
import {
  StorageError,
  joinPublicUrl,
  sha256Buffer,
  type HeadResult,
  type PutResult,
  type PutSource,
  type StorageBackend,
  type StorageBackendName,
  type VerifyExpectation,
  type VerifyResult,
} from './types';
import { readSourceBytes } from './source';

export interface MockBackendOptions {
  name?: StorageBackendName;
  /** Public base URL when the backend should expose public URLs (Hot/CDN). */
  publicBase?: string | null;
  /** Fail the first N put calls (transient), then succeed. */
  failPutTimes?: number;
  /** Fail every put (permanent). */
  failPutAlways?: boolean;
  failVerify?: boolean;
}

export interface MockBackend extends StorageBackend {
  readonly store: Map<string, Buffer>;
  readonly calls: { put: number; head: number; delete: number; verify: number; healthy: number };
}

export function createMockBackend(opts: MockBackendOptions = {}): MockBackend {
  const store = new Map<string, Buffer>();
  const calls = { put: 0, head: 0, delete: 0, verify: 0, healthy: 0 };
  let putFailuresLeft = opts.failPutTimes ?? 0;
  return {
    name: opts.name ?? 'mock',
    store,
    calls,
    publicUrl(key) {
      return opts.publicBase ? joinPublicUrl(opts.publicBase, key) : null;
    },
    async put(key: string, source: PutSource): Promise<PutResult> {
      calls.put += 1;
      if (opts.failPutAlways || putFailuresLeft > 0) {
        if (putFailuresLeft > 0) putFailuresLeft -= 1;
        throw new StorageError(`mock put failed for ${key}`, true);
      }
      const data = await readSourceBytes(source);
      store.set(key, data);
      return { key, sizeBytes: data.length, url: this.publicUrl(key) };
    },
    async head(key: string): Promise<HeadResult | null> {
      calls.head += 1;
      const data = store.get(key);
      return data ? { key, sizeBytes: data.length } : null;
    },
    async delete(key: string): Promise<void> {
      calls.delete += 1;
      store.delete(key);
    },
    async healthy(): Promise<boolean> {
      calls.healthy += 1;
      return true;
    },
    async verify(key: string, expect: VerifyExpectation): Promise<VerifyResult> {
      calls.verify += 1;
      if (opts.failVerify) return { ok: false, reason: 'mock verify failure' };
      const data = store.get(key);
      if (!data) return { ok: false, reason: 'object missing' };
      const sha = sha256Buffer(data);
      if (expect.sizeBytes !== undefined && expect.sizeBytes !== data.length) {
        return { ok: false, sizeBytes: data.length, sha256: sha, reason: `size mismatch: expected ${expect.sizeBytes}, got ${data.length}` };
      }
      if (expect.sha256 !== undefined && expect.sha256 !== sha) {
        return { ok: false, sizeBytes: data.length, sha256: sha, reason: 'sha256 mismatch' };
      }
      return { ok: true, sizeBytes: data.length, sha256: sha };
    },
  };
}
