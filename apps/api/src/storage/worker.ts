/**
 * Replica worker: drives a MediaReplica row through the verified upload:
 *
 *   claimReplica (PENDING/FAILED-due/expired lease → UPLOADING with lease)
 *     → driver.put(key, source)
 *     → driver.verify(key, { sizeBytes, sha256 })
 *     → markReplicaReady  (only on a clean verify)
 *     → or markReplicaFailed with an exponential nextAttemptAt
 *
 * Nothing here trusts an upload that was not verified: a truncated or corrupted
 * object never becomes READY, so the 302 bridge can never point at bad bytes.
 */
import fsp from 'node:fs/promises';
import { prisma } from '../db';
import { HOT_SERVING_BACKENDS } from './serve';
import {
  claimReplica,
  markReplicaFailed,
  markReplicaReady,
} from './replicas';
import { backendDriver, storageRuntime } from './registry';
import type { StorageBackend } from './types';
import type { StorageBackends } from './index';

export type BackendMap = Partial<Record<string, StorageBackend | null>>;

/** The default backend map from env/Config drivers. */
export function runtimeBackendMap(backends?: StorageBackends): BackendMap {
  const b = backends ?? storageRuntime().backends;
  const map: BackendMap = {
    'ftp-hot': b.hot,
    's3-master': b.master,
    arvan: b.arvan,
    uploadam: b.cold,
    local: b.local,
    mock: b.mock,
  };
  return map;
}

/**
 * The local file that holds an object's bytes. Only LOCAL_FILE tracks (and
 * variants derived from them) have `sourceUrl`; rows without one cannot be
 * uploaded by this worker and are failed explicitly instead of silently stuck.
 */
export async function resolveSourceForObject(objectId: string): Promise<string | null> {
  const track = await prisma.track.findFirst({
    where: { mediaObjectId: objectId },
    select: { sourceUrl: true },
  });
  if (track?.sourceUrl) {
    const st = await fsp.stat(track.sourceUrl).catch(() => null);
    if (st?.isFile()) return track.sourceUrl;
  }
  return null;
}

export interface SyncReplicaResult {
  status: 'ready' | 'failed' | 'skipped';
  reason?: string;
}

/** One replica row: claim, upload, verify, mark READY (or FAILED). */
export async function syncReplicaRow(
  replicaId: string,
  opts: { backends?: BackendMap; sourcePath?: string | null; leaseMs?: number; maxAttempts?: number } = {},
): Promise<SyncReplicaResult> {
  const claimed = await claimReplica(replicaId, opts.leaseMs ?? 15 * 60 * 1000);
  if (!claimed) return { status: 'skipped', reason: 'not claimable (lease held or status)' };

  const fail = async (reason: string, retryable: boolean): Promise<SyncReplicaResult> => {
    const delayMs = retryable
      ? Math.min(60 * 60 * 1000, 60 * 1000 * 2 ** Math.max(0, (claimed.attempts ?? 1) - 1))
      : 24 * 60 * 60 * 1000;
    const updated = await markReplicaFailed(replicaId, reason, new Date(Date.now() + delayMs), claimed.leaseUntil);
    if (!updated) return { status: 'skipped', reason: 'lease lost before recording failure' };
    return { status: 'failed', reason };
  };

  const backends = opts.backends ?? runtimeBackendMap();
  const driver = backends[claimed.backend] ?? null;
  if (!driver) return fail(`backend not configured: ${claimed.backend}`, true);

  const object = await prisma.mediaObject.findUnique({ where: { id: claimed.objectId } });
  if (!object) return fail('media object missing', false);

  // Locate the source bytes: an explicit path from the caller (transcoding
  // staging) or the track's local sourceUrl.
  let sourcePath = opts.sourcePath ?? null;
  if (!sourcePath) sourcePath = await resolveSourceForObject(claimed.objectId);
  if (!sourcePath) return fail('no local source file for object', true);
  const st = await fsp.stat(sourcePath).catch(() => null);
  if (!st?.isFile()) return fail('source file is missing on disk', true);

  try {
    await driver.put(claimed.key, {
      filePath: sourcePath,
      size: Number(object.sizeBytes),
      contentType: object.mimeType,
    });
    const verification = await driver.verify(claimed.key, {
      sizeBytes: Number(object.sizeBytes),
      sha256: object.sha256,
    });
    if (!verification.ok) {
      return fail(`verify after upload failed: ${verification.reason ?? 'unknown'}`, true);
    }
    await markReplicaReady(replicaId, claimed.leaseUntil);
    return { status: 'ready' };
  } catch (err) {
    const retryable = (err as { retryable?: boolean })?.retryable !== false;
    return fail((err as Error)?.message?.slice(0, 300) ?? 'upload failed', retryable);
  }
}

export interface ReplicaLoopReport {
  scanned: number;
  ready: number;
  failed: number;
  skipped: number;
}

/**
 * Drain due replica work: PENDING rows, FAILED rows past nextAttemptAt, and
 * UPLOADING rows whose lease expired. Called by the scheduled `storage.sync` job
 * and by the migration script's final pass.
 */
export async function runReplicaLoop(
  opts: { limit?: number; backends?: BackendMap; sourcePaths?: Record<string, string> } = {},
): Promise<ReplicaLoopReport> {
  const limit = Math.max(1, Math.min(opts.limit ?? 5, 50));
  const now = new Date();
  const due = await prisma.mediaReplica.findMany({
    where: {
      OR: [
        { status: 'PENDING' },
        { status: 'FAILED', OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        { status: 'UPLOADING', leaseUntil: { lt: now } },
      ],
    },
    orderBy: [{ updatedAt: 'asc' }],
    take: limit,
    select: { id: true, objectId: true },
  });
  const report: ReplicaLoopReport = { scanned: due.length, ready: 0, failed: 0, skipped: 0 };
  for (const row of due) {
    const res = await syncReplicaRow(row.id, {
      backends: opts.backends,
      sourcePath: opts.sourcePaths?.[row.objectId] ?? null,
    });
    if (res.status === 'ready') report.ready += 1;
    else if (res.status === 'failed') report.failed += 1;
    else report.skipped += 1;
  }
  return report;
}

/** Expose the Hot backend allow-list for callers that need it alongside the worker. */
export { HOT_SERVING_BACKENDS, backendDriver };
