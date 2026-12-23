/**
 * Hot backend: the ParsPack download host, reached over explicit FTPS.
 *
 * Hard rules from the plan:
 *   - Explicit TLS on port 21 (`secure: true`); TLS certificates are verified.
 *     `rejectUnauthorized: false` is only used when the operator explicitly sets
 *     MEDIA_HOT_FTP_ALLOW_SELF_SIGNED (never a blind default).
 *   - At most 1–2 concurrent connections; each operation reconnects, retries
 *     with backoff and closes.
 *   - Uploads go to `<key>.part-<rand>` in the SAME directory, are SIZE-checked,
 *     then RNFR/RNTO (`rename`) into place. A failed upload never sits under the
 *     final content-addressed key.
 *   - Keys are content-addressed, so an existing file of the same size is the
 *     same object and the PUT is skipped (idempotent).
 */
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { createHash } from 'node:crypto';
import { Client, FTPError, type AccessOptions } from 'basic-ftp';
import {
  StorageError,
  assertSafeKey,
  joinPublicUrl,
  type HeadResult,
  type PutResult,
  type PutSource,
  type StorageBackend,
  type VerifyExpectation,
  type VerifyResult,
} from './types';
import { sourceSize } from './source';
import { Semaphore, withRetry } from './concurrency';

/** The subset of basic-ftp's Client this driver uses (injectable for tests). */
export interface FtpClientLike {
  access(options: AccessOptions): Promise<unknown>;
  close(): void;
  cd(remotePath: string): Promise<unknown>;
  pwd(): Promise<string>;
  ensureDir(remotePath: string): Promise<unknown>;
  uploadFrom(source: Readable | string, toRemotePath: string): Promise<unknown>;
  downloadTo(destination: Writable | string, fromRemotePath: string): Promise<unknown>;
  size(remotePath: string): Promise<number>;
  rename(from: string, toRemotePath: string): Promise<unknown>;
  remove(remotePath: string): Promise<unknown>;
}

export interface FtpHotOptions {
  host: string;
  port?: number;
  user: string;
  password: string;
  root: string;
  /** Explicit TLS (default true). */
  tls?: boolean;
  allowSelfSigned?: boolean;
  publicBase: string;
  concurrency?: number;
  /** Total tries per operation (default 3). */
  attempts?: number;
  /** Base backoff in ms (default 400; tests pass 0). */
  retryDelayMs?: number;
  /** Test seam: replace the basic-ftp Client. */
  clientFactory?: () => FtpClientLike;
  /** Test seam: replace the sleep used by backoff. */
  sleep?: (ms: number) => Promise<void>;
}

function isNotFound(err: unknown): boolean {
  return err instanceof FTPError && err.code === 550;
}

function isPermanent(err: unknown): boolean {
  if (err instanceof StorageError && !err.retryable) return true;
  return err instanceof FTPError && (err.code === 530 || err.code === 534);
}

export function createFtpHotBackend(opts: FtpHotOptions): StorageBackend {
  const rawRoot = (opts.root || '/').trim();
  const root = `/${rawRoot.replace(/^\/+|\/+$/g, '')}`; // '/' or '/dir'
  const sem = new Semaphore(Math.min(2, Math.max(1, opts.concurrency ?? 1)));
  const attempts = opts.attempts ?? 3;
  const retryDelayMs = opts.retryDelayMs ?? 400;
  const factory = opts.clientFactory ?? (() => new Client(20_000) as unknown as FtpClientLike);

  function remotePath(key: string): string {
    assertSafeKey(key);
    return root === '/' ? `/${key}` : `${root}/${key}`;
  }

  async function sizeOrNull(client: FtpClientLike, remote: string): Promise<number | null> {
    try {
      const size = await client.size(remote);
      return Number.isFinite(size) ? size : null;
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async function withClient<T>(fn: (client: FtpClientLike) => Promise<T>): Promise<T> {
    return sem.run(() =>
      withRetry(
        async () => {
          const client = factory();
          try {
            const accessOptions: AccessOptions = {
              host: opts.host,
              port: opts.port ?? 21,
              user: opts.user,
              password: opts.password,
              secure: opts.tls !== false,
              ...(opts.allowSelfSigned ? { secureOptions: { rejectUnauthorized: false } } : {}),
            };
            await client.access(accessOptions);
            // The configured root must exist; a typo must not silently write to
            // the FTP home directory.
            try {
              await client.cd(root);
            } catch {
              throw new StorageError(`FTP root directory is not reachable: ${root}`, false);
            }
            return await fn(client);
          } finally {
            try { client.close(); } catch { /* already closed */ }
          }
        },
        {
          attempts,
          baseDelayMs: retryDelayMs,
          isRetryable: (err) => !isPermanent(err),
        },
      ),
    );
  }

  return {
    name: 'ftp-hot',
    publicUrl(key) {
      return joinPublicUrl(opts.publicBase, key);
    },
    async put(key: string, source: PutSource): Promise<PutResult> {
      const remote = remotePath(key);
      const expected = await sourceSize(source);
      return withClient(async (client) => {
        const existing = await sizeOrNull(client, remote);
        if (existing === expected) {
          return { key, sizeBytes: expected, url: this.publicUrl(key) };
        }
        const dir = path.posix.dirname(remote);
        await client.ensureDir(dir);
        const tmp = `${remote}.part-${process.pid}-${Date.now().toString(36)}`;
        try {
          const stream: Readable = source.data
            ? Readable.from(source.data)
            : createReadStream(source.filePath as string);
          await client.uploadFrom(stream, tmp);
          const uploaded = await sizeOrNull(client, tmp);
          if (uploaded !== expected) {
            throw new StorageError(`FTP upload size mismatch: expected ${expected}, server has ${uploaded ?? 'nothing'}`, true);
          }
          // Replace an object only when its bytes changed; same-size is handled
          // above. RNFR/RNTO stays inside the same directory.
          if (existing !== null) {
            try { await client.remove(remote); } catch (err) { if (!isNotFound(err)) throw err; }
          }
          await client.rename(tmp, remote);
        } catch (err) {
          try { await client.remove(tmp); } catch { /* best effort cleanup */ }
          throw err;
        }
        return { key, sizeBytes: expected, url: this.publicUrl(key) };
      });
    },
    async head(key: string): Promise<HeadResult | null> {
      const remote = remotePath(key);
      const size = await withClient((client) => sizeOrNull(client, remote));
      return size === null ? null : { key, sizeBytes: size };
    },
    async delete(key: string): Promise<void> {
      const remote = remotePath(key);
      await withClient(async (client) => {
        try {
          await client.remove(remote);
        } catch (err) {
          if (!isNotFound(err)) throw err;
        }
      });
    },
    async healthy(): Promise<boolean> {
      try {
        await withClient(async (client) => {
          const where = await client.pwd();
          if (typeof where !== 'string') throw new StorageError('FTP PWD returned no path', true);
        });
        return true;
      } catch {
        return false;
      }
    },
    async verify(key: string, expect: VerifyExpectation): Promise<VerifyResult> {
      const remote = remotePath(key);
      try {
        return await withClient(async (client) => {
          const hash = createHash('sha256');
          let sizeBytes = 0;
          const sink = new Writable({
            write(chunk, _enc, cb) {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
              hash.update(buf);
              sizeBytes += buf.length;
              cb();
            },
          });
          await client.downloadTo(sink, remote);
          const sha256 = hash.digest('hex');
          if (expect.sizeBytes !== undefined && expect.sizeBytes !== sizeBytes) {
            return { ok: false, sizeBytes, sha256, reason: `size mismatch: expected ${expect.sizeBytes}, got ${sizeBytes}` };
          }
          if (expect.sha256 !== undefined && expect.sha256 !== sha256) {
            return { ok: false, sizeBytes, sha256, reason: 'sha256 mismatch' };
          }
          return { ok: true, sizeBytes, sha256 };
        });
      } catch (err) {
        if (isNotFound(err)) return { ok: false, reason: 'object missing' };
        return { ok: false, reason: `download failed: ${(err as Error).message}` };
      }
    },
  };
}
