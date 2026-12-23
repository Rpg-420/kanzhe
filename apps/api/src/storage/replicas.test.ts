import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../db';
import {
  claimReplica,
  ensureMediaObject,
  ensureReplica,
  findReadyReplica,
  markReplicaFailed,
  markReplicaReady,
  retireReplica,
} from './replicas';

/**
 * DB-backed tests for the MediaObject/MediaReplica state machine. They run only
 * when DATABASE_URL points at a live database (same guard as the other API
 * route tests) and clean up every row they create.
 */
let db = false;
const sha = crypto.randomBytes(32).toString('hex');
const key = `audio/v1/${sha.slice(0, 2)}/${sha}.mp3`;
let objectId = '';
let otherObjectId = '';

before(async () => {
  if (!process.env.DATABASE_URL) return;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    return;
  }
  const first = await ensureMediaObject({ sha256: sha, sizeBytes: 1234, mimeType: 'audio/mpeg', ext: 'mp3', bitrate: 192 });
  objectId = first.id;
  const other = await ensureMediaObject({ sha256: crypto.randomBytes(32).toString('hex'), sizeBytes: 99, mimeType: 'audio/mpeg', ext: 'mp3' });
  otherObjectId = other.id;
});

after(async () => {
  if (!db) return;
  await prisma.mediaReplica.deleteMany({ where: { objectId: { in: [objectId, otherObjectId].filter(Boolean) } } });
  await prisma.mediaObject.deleteMany({ where: { id: { in: [objectId, otherObjectId].filter(Boolean) } } });
});

const withDb = (name: string, fn: () => Promise<void>) =>
  test(name, async (t) => {
    if (!db) return t.skip('needs DATABASE_URL');
    await fn();
  });

withDb('ensureMediaObject is idempotent per sha256 and stores size as bigint-safe', async () => {
  const again = await ensureMediaObject({ sha256: sha, sizeBytes: 1234, mimeType: 'audio/mpeg', ext: 'mp3' });
  assert.equal(again.id, objectId);
  assert.equal(String(again.sizeBytes), '1234');
});

withDb('ensureReplica is idempotent per location and refuses a location owned by another object', async () => {
  const a = await ensureReplica({ objectId, backend: 'ftp-hot', key });
  const b = await ensureReplica({ objectId, backend: 'ftp-hot', key });
  assert.equal(a.id, b.id);
  assert.equal(a.status, 'PENDING');
  await assert.rejects(
    () => ensureReplica({ objectId: otherObjectId, backend: 'ftp-hot', key }),
    /already belongs to another object/,
  );
  // A second backend with the same object gets its own row.
  const master = await ensureReplica({ objectId, backend: 's3-master', bucket: 'c388443', key });
  assert.notEqual(master.id, a.id);
  await prisma.mediaReplica.deleteMany({ where: { id: master.id } });
});

withDb('a PENDING replica can never jump straight to READY', async () => {
  const replica = await ensureReplica({ objectId, backend: 'ftp-hot', key });
  await prisma.mediaReplica.update({ where: { id: replica.id }, data: { status: 'PENDING', leaseUntil: null, verifiedAt: null } });
  await assert.rejects(() => markReplicaReady(replica.id), /claimed \(UPLOADING\)/);
  const still = await prisma.mediaReplica.findUniqueOrThrow({ where: { id: replica.id } });
  assert.equal(still.status, 'PENDING');
  assert.equal(still.verifiedAt, null);
});

withDb('claim → verify → READY, with one worker holding the lease at a time', async () => {
  const replica = await ensureReplica({ objectId, backend: 'ftp-hot', key });
  await prisma.mediaReplica.update({ where: { id: replica.id }, data: { status: 'PENDING', leaseUntil: null, attempts: 0 } });

  const claimed = await claimReplica(replica.id, 60_000);
  assert.ok(claimed);
  assert.equal(claimed!.status, 'UPLOADING');
  assert.equal(claimed!.attempts, 1);
  // A second worker must not steal a live lease.
  assert.equal(await claimReplica(replica.id, 60_000), null);

  const ready = await markReplicaReady(replica.id);
  assert.equal(ready.status, 'READY');
  assert.ok(ready.verifiedAt instanceof Date);
  assert.equal(ready.leaseUntil, null);

  const found = await findReadyReplica(objectId, ['ftp-hot']);
  assert.equal(found?.id, replica.id);
  assert.equal(await findReadyReplica(objectId, ['s3-master']), null);
});

withDb('an expired lease can be re-claimed; failures schedule a retry window', async () => {
  const replica = await ensureReplica({ objectId, backend: 'ftp-hot', key });
  await prisma.mediaReplica.update({
    where: { id: replica.id },
    data: { status: 'UPLOADING', leaseUntil: new Date(Date.now() - 1000), attempts: 1 },
  });
  const reclaimed = await claimReplica(replica.id, 60_000);
  assert.ok(reclaimed, 'expired lease must be reclaimable');
  assert.equal(reclaimed!.attempts, 2);

  const future = new Date(Date.now() + 60_000);
  const failed = await markReplicaFailed(replica.id, 'x'.repeat(900), future);
  assert.ok(failed);
  assert.equal(failed!.status, 'FAILED');
  assert.equal(failed.lastError?.length, 500);
  assert.equal(await claimReplica(replica.id, 60_000), null, 'not due before nextAttemptAt');

  await markReplicaFailed(replica.id, 'retry now', new Date(Date.now() - 1000));
  const dueAgain = await claimReplica(replica.id, 60_000);
  assert.ok(dueAgain, 'claimable once due');
});

withDb('retired replicas are never returned as READY', async () => {
  const replica = await ensureReplica({ objectId, backend: 's3-master', bucket: 'c388443', key });
  await prisma.mediaReplica.update({ where: { id: replica.id }, data: { status: 'UPLOADING', leaseUntil: new Date(Date.now() + 60_000) } });
  await markReplicaReady(replica.id);
  const retired = await retireReplica(replica.id);
  assert.equal(retired.status, 'RETIRED');
  assert.equal(await findReadyReplica(objectId, ['s3-master']), null);
  assert.equal(await claimReplica(replica.id, 60_000), null, 'a retired row is not claimable');
});

withDb('a stale worker that lost its lease can neither mark READY nor overwrite FAILED', async () => {
  const replica = await ensureReplica({ objectId, backend: 'ftp-hot', key });
  await prisma.mediaReplica.update({ where: { id: replica.id }, data: { status: 'PENDING', leaseUntil: null, attempts: 0 } });

  // Worker A claims with a 1ms lease; it expires, worker B re-claims with 60s.
  const first = await claimReplica(replica.id, 1);
  assert.ok(first);
  await new Promise((resolve) => setTimeout(resolve, 15));
  const second = await claimReplica(replica.id, 60_000);
  assert.ok(second, 'expired lease must be re-claimable by another worker');
  assert.notEqual(second!.leaseUntil?.getTime(), first!.leaseUntil?.getTime());

  // Worker A's old lease token is rejected for READY and for FAILED.
  await assert.rejects(() => markReplicaReady(replica.id, first!.leaseUntil), /still own its lease/);
  const staleFail = await markReplicaFailed(replica.id, 'worker A failed late', new Date(), first!.leaseUntil);
  assert.equal(staleFail, null, 'stale worker must not overwrite the new lease owner');
  const still = await prisma.mediaReplica.findUniqueOrThrow({ where: { id: replica.id } });
  assert.equal(still.status, 'UPLOADING');
  assert.equal(still.attempts, 2);

  // Worker B still owns the row and can finish it.
  const ready = await markReplicaReady(replica.id, second!.leaseUntil);
  assert.equal(ready.status, 'READY');
});
