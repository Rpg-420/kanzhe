/**
 * MediaObject / MediaReplica persistence helpers (Phase 1 data model).
 *
 * The state machine is enforced here so no caller can mark an object READY
 * without a verified upload:
 *   PENDING → UPLOADING (claimed with a lease) → READY (only via markReplicaReady,
 *   which requires status UPLOADING + a successful verify)
 *   UPLOADING → FAILED (retry later) or back to PENDING if the lease expires.
 */
import type { MediaReplica } from '@prisma/client';
import { prisma } from '../db';

export type ReplicaStatus = 'PENDING' | 'UPLOADING' | 'READY' | 'FAILED' | 'RETIRED';

export interface MediaObjectInput {
  sha256: string;
  sizeBytes: number | bigint;
  mimeType: string;
  kind?: string;
  ext: string;
  bitrate?: number | null;
  durationMs?: number | null;
  sourceObjectId?: string | null;
}

export interface EnsureReplicaInput {
  objectId: string;
  backend: string;
  bucket?: string;
  key: string;
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === 'P2002';
}

/** Upsy by content hash; concurrent callers converge on one row. */
export async function ensureMediaObject(input: MediaObjectInput) {
  const data = {
    sha256: input.sha256,
    sizeBytes: BigInt(input.sizeBytes),
    mimeType: input.mimeType,
    kind: input.kind ?? 'audio',
    ext: input.ext,
    bitrate: input.bitrate ?? null,
    durationMs: input.durationMs ?? null,
    sourceObjectId: input.sourceObjectId ?? null,
  };
  const existing = await prisma.mediaObject.findUnique({ where: { sha256: input.sha256 } });
  if (existing) return existing;
  try {
    return await prisma.mediaObject.create({ data });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    return prisma.mediaObject.findUniqueOrThrow({ where: { sha256: input.sha256 } });
  }
}

/** Upsy a replica row by its storage location; idempotent for retries. */
export async function ensureReplica(input: EnsureReplicaInput) {
  const bucket = input.bucket ?? '';
  const where = { backend_bucket_key: { backend: input.backend, bucket, key: input.key } };
  const existing = await prisma.mediaReplica.findUnique({ where });
  if (existing) {
    if (existing.objectId !== input.objectId) {
      throw new Error(`replica location ${input.backend}:${bucket}/${input.key} already belongs to another object`);
    }
    return existing;
  }
  try {
    return await prisma.mediaReplica.create({
      data: { objectId: input.objectId, backend: input.backend, bucket, key: input.key, status: 'PENDING' },
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    return prisma.mediaReplica.findUniqueOrThrow({ where });
  }
}

/**
 * Atomically claim a replica for upload: PENDING/FAILED due, or an expired
 * UPLOADING lease. Returns the claimed row, or null when another worker holds it.
 */
export async function claimReplica(id: string, leaseMs = 15 * 60 * 1000) {
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + leaseMs);
  const claimed = await prisma.mediaReplica.updateMany({
    where: {
      id,
      OR: [
        { status: 'PENDING' },
        { status: 'FAILED', OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        { status: 'UPLOADING', leaseUntil: { lt: now } },
      ],
    },
    data: { status: 'UPLOADING', leaseUntil, attempts: { increment: 1 }, lastError: null },
  });
  if (claimed.count !== 1) return null;
  return prisma.mediaReplica.findUnique({ where: { id } });
}

/**
 * Mark a replica READY. Only an UPLOADING row that still owns its lease can
 * transition — a pending, failed, retired or re-claimed row never becomes
 * servable from a stale worker. Pass the `leaseUntil` returned by claimReplica
 * to prove ownership; without it the lease must at least still be unexpired.
 */
export async function markReplicaReady(id: string, leaseUntil?: Date | null) {
  const updated = await prisma.mediaReplica.updateMany({
    where: {
      id,
      status: 'UPLOADING',
      ...(leaseUntil ? { leaseUntil } : { leaseUntil: { gt: new Date() } }),
    },
    data: { status: 'READY', verifiedAt: new Date(), leaseUntil: null, nextAttemptAt: null, lastError: null },
  });
  if (updated.count !== 1) throw new Error('replica must be claimed (UPLOADING) and still own its lease before READY');
  return prisma.mediaReplica.findUniqueOrThrow({ where: { id } });
}

/**
 * Record a failed attempt; the row becomes FAILED and retryable after `retryAt`.
 * When `leaseUntil` is supplied (the worker path) the update only applies if
 * this caller still owns the lease; returns null when the lease was lost so a
 * stale worker cannot overwrite the newer worker's state.
 */
export async function markReplicaFailed(
  id: string,
  error: string,
  retryAt: Date | null = null,
  leaseUntil?: Date | null,
): Promise<MediaReplica | null> {
  const data = { status: 'FAILED' as const, leaseUntil: null, lastError: error.slice(0, 500), nextAttemptAt: retryAt };
  if (leaseUntil) {
    const updated = await prisma.mediaReplica.updateMany({
      where: { id, status: 'UPLOADING', leaseUntil },
      data,
    });
    if (updated.count !== 1) return null;
    return prisma.mediaReplica.findUniqueOrThrow({ where: { id } });
  }
  return prisma.mediaReplica.update({ where: { id }, data });
}

export async function retireReplica(id: string) {
  return prisma.mediaReplica.update({ where: { id }, data: { status: 'RETIRED', leaseUntil: null } });
}

/** First READY replica for an object on one of the allowed backends. */
export async function findReadyReplica(objectId: string, backends: string[]) {
  if (backends.length === 0) return null;
  return prisma.mediaReplica.findFirst({
    where: { objectId, status: 'READY', backend: { in: backends } },
    orderBy: { verifiedAt: 'desc' },
  });
}
