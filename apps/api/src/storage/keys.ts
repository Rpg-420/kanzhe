/**
 * Object key builders. Every backend uses the same namespace and every cacheable
 * key is content-addressed: the CDN has no purge and caches immutably, so a key
 * must never be rewritten with different bytes.
 */
import { StorageError, assertSafeKey } from './types';

export const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'flac', 'ogg', 'oga', 'opus', 'wav', 'aac', 'weba'] as const;
export const COVER_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'] as const;
export const BACKUP_KINDS = ['db', 'json', 'manifest', 'covers', 'meta'] as const;

const SHA256_RE = /^[a-f0-9]{64}$/;
const SAFE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function assertSha(sha: string): string {
  if (!SHA256_RE.test(sha)) throw new StorageError('sha256 must be 64 lowercase hex chars', false);
  return sha;
}

function assertExt(ext: string, allowed: readonly string[]): string {
  const clean = ext.replace(/^\./, '').toLowerCase();
  if (!allowed.includes(clean)) throw new StorageError(`unsupported extension: ${clean || '(empty)'}`, false);
  return clean;
}

/** `audio/v1/<sha[0:2]>/<sha>.<ext>` */
export function audioKey(sha256: string, ext: string): string {
  const sha = assertSha(sha256);
  return assertSafeKey(`audio/v1/${sha.slice(0, 2)}/${sha}.${assertExt(ext, AUDIO_EXTENSIONS)}`);
}

/** `covers/v1/<sha>.<ext>` */
export function coverKey(sha256: string, ext: string): string {
  const sha = assertSha(sha256);
  return assertSafeKey(`covers/v1/${sha}.${assertExt(ext, COVER_EXTENSIONS)}`);
}

/**
 * `backups/<kind>/<timestamp>-<name>.enc` — timestamp is UTC `YYYYMMDDTHHMMSSZ`
 * so lexical order is chronological.
 */
export function backupKey(kind: string, timestamp: Date | string, name: string): string {
  if (!(BACKUP_KINDS as readonly string[]).includes(kind)) {
    throw new StorageError(`unknown backup kind: ${kind}`, false);
  }
  const stamp = typeof timestamp === 'string' ? timestamp : timestamp.toISOString();
  const compact = stamp.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace(/\+00:00$/, 'Z');
  if (!/^\d{8}T\d{6}Z$/.test(compact)) throw new StorageError('backup timestamp must be an ISO instant', false);
  const safeName = name.endsWith('.enc') ? name.slice(0, -4) : name;
  if (!SAFE_NAME_RE.test(safeName)) throw new StorageError('backup name has unsupported characters', false);
  return assertSafeKey(`backups/${kind}/${compact}-${safeName}.enc`);
}

/** `_kanzhe/manifest-<YYYY-MM-DD>.json` inside each upload.am account. */
export function uploadamManifestKey(date: Date | string): string {
  const day = typeof date === 'string' ? date.slice(0, 10) : date.toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new StorageError('manifest date must be YYYY-MM-DD', false);
  return assertSafeKey(`_kanzhe/manifest-${day}.json`);
}

/**
 * upload.am stores files by generated uuid, not by our namespace path, so the
 * key is carried in the file name (slashes become `__`). Stable per key.
 */
export function uploadamFileName(key: string): string {
  assertSafeKey(key);
  return key.replace(/\//g, '__');
}
