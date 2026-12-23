/**
 * Local filesystem backend: the development / fallback destination. Objects land
 * under `<root>/<key>` written to a `.part-*` temp file first and renamed into
 * place only after the bytes are flushed, so a crash never leaves a truncated
 * object under the final key.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  StorageError,
  assertSafeKey,
  type HeadResult,
  type PutResult,
  type PutSource,
  type StorageBackend,
  type VerifyExpectation,
  type VerifyResult,
} from './types';
import { readSourceBytes, sourceSize } from './source';

export interface LocalBackendOptions {
  root: string;
  /** Optional public base (rare; local is usually private). */
  publicBase?: string | null;
}

export function createLocalBackend(opts: LocalBackendOptions): StorageBackend {
  const root = path.resolve(opts.root);

  function resolveKey(key: string): string {
    assertSafeKey(key);
    const full = path.resolve(root, key);
    if (full !== root && !full.startsWith(root + path.sep)) {
      throw new StorageError('storage key escapes the local root', false);
    }
    return full;
  }

  async function sha256File(filePath: string): Promise<{ sha256: string; sizeBytes: number }> {
    const hash = createHash('sha256');
    let sizeBytes = 0;
    for await (const chunk of createReadStream(filePath)) {
      hash.update(chunk as Buffer);
      sizeBytes += (chunk as Buffer).length;
    }
    return { sha256: hash.digest('hex'), sizeBytes };
  }

  return {
    name: 'local',
    publicUrl(key) {
      return opts.publicBase ? `${opts.publicBase.replace(/\/+$/, '')}/${assertSafeKey(key)}` : null;
    },
    async put(key: string, source: PutSource): Promise<PutResult> {
      const full = resolveKey(key);
      const expected = await sourceSize(source);
      // Idempotent: an existing file of the same size is the same object.
      try {
        const st = await fsp.stat(full);
        if (st.isFile() && st.size === expected) return { key, sizeBytes: expected, url: this.publicUrl(key) };
      } catch { /* not there yet */ }
      const data = await readSourceBytes(source);
      if (data.length !== expected) throw new StorageError('source size changed while reading', true);
      await fsp.mkdir(path.dirname(full), { recursive: true });
      const tmp = `${full}.part-${process.pid}-${Date.now()}`;
      try {
        await fsp.writeFile(tmp, data);
        await fsp.rename(tmp, full);
      } catch (err) {
        await fsp.rm(tmp, { force: true }).catch(() => undefined);
        throw new StorageError(`local put failed: ${(err as Error).message}`, true);
      }
      return { key, sizeBytes: data.length, url: this.publicUrl(key) };
    },
    async head(key: string): Promise<HeadResult | null> {
      try {
        const st = await fsp.stat(resolveKey(key));
        return st.isFile() ? { key, sizeBytes: st.size } : null;
      } catch {
        return null;
      }
    },
    async delete(key: string): Promise<void> {
      await fsp.rm(resolveKey(key), { force: true });
    },
    async healthy(): Promise<boolean> {
      try {
        await fsp.mkdir(root, { recursive: true });
        await fsp.access(root, fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
    async verify(key: string, expect: VerifyExpectation): Promise<VerifyResult> {
      const full = resolveKey(key);
      try {
        const { sha256, sizeBytes } = await sha256File(full);
        if (expect.sizeBytes !== undefined && expect.sizeBytes !== sizeBytes) {
          return { ok: false, sizeBytes, sha256, reason: `size mismatch: expected ${expect.sizeBytes}, got ${sizeBytes}` };
        }
        if (expect.sha256 !== undefined && expect.sha256 !== sha256) {
          return { ok: false, sizeBytes, sha256, reason: 'sha256 mismatch' };
        }
        return { ok: true, sizeBytes, sha256 };
      } catch (err) {
        return { ok: false, reason: `read failed: ${(err as Error).message}` };
      }
    },
  };
}
