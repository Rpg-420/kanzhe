import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { StorageError, type PutSource } from './types';

/** Read a PutSource fully into memory (mock/local drivers and tests). */
export async function readSourceBytes(source: PutSource): Promise<Buffer> {
  if (Buffer.isBuffer(source.data)) return source.data;
  if (source.data) return Buffer.from(source.data);
  if (source.filePath) {
    const st = await stat(source.filePath);
    if (!st.isFile()) throw new StorageError('source path is not a file', false);
    // Only small sources are read whole; callers pass buffers for those.
    if (st.size > 64 * 1024 * 1024) {
      throw new StorageError('source is too large to buffer; pass a buffer or use a streaming driver', false);
    }
    const { readFile } = await import('node:fs/promises');
    return readFile(source.filePath);
  }
  throw new StorageError('put source needs data or filePath', false);
}

/** Size of a source without reading the bytes. */
export async function sourceSize(source: PutSource): Promise<number> {
  if (typeof source.size === 'number' && source.size >= 0) return source.size;
  if (source.data) return Buffer.byteLength(source.data);
  if (source.filePath) {
    const st = await stat(source.filePath);
    if (!st.isFile()) throw new StorageError('source path is not a file', false);
    return st.size;
  }
  throw new StorageError('put source needs data, filePath or size', false);
}

/** Streaming sha256 + byte count of a source (no full read into memory). */
export async function sha256OfSource(source: PutSource): Promise<{ sha256: string; sizeBytes: number }> {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  if (source.data) {
    hash.update(source.data);
    return { sha256: hash.digest('hex'), sizeBytes: source.data.length };
  }
  if (!source.filePath) throw new StorageError('put source needs data or filePath', false);
  for await (const chunk of createReadStream(source.filePath)) {
    hash.update(chunk as Buffer);
    sizeBytes += (chunk as Buffer).length;
  }
  return { sha256: hash.digest('hex'), sizeBytes };
}

/** sha256 + size of a local file (used by local verify and tests). */
export function sha256File(filePath: string): Promise<{ sha256: string; sizeBytes: number }> {
  return sha256OfSource({ filePath });
}
