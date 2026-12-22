/**
 * Storage admin endpoints (Phase 5): status, manual replica sync, doctor and
 * bandwidth usage. Every route is ACL-gated; state-changing calls are audited.
 * Responses contain counts, booleans and base URLs only — never a credential.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from '../db';
import { requirePermission } from '../acl';
import { auditFromReq } from '../audit';
import { IMPORT_ROOT } from '../lib/media-input';
import { storageRuntime, backendDriver } from './registry';
import { diskStatus } from './policy';
import { runReplicaLoop } from './worker';
import { bandwidthMeterEnabled, bandwidthReport, flushBandwidth } from './bandwidth';
import { getMediaRouting } from '../config';

async function replicaSummary() {
  const [groups, objects, lastReady] = await Promise.all([
    prisma.mediaReplica.groupBy({ by: ['backend', 'status'], _count: { _all: true } }),
    prisma.mediaObject.count(),
    prisma.mediaReplica.aggregate({ where: { status: 'READY' }, _max: { verifiedAt: true } }),
  ]);
  return {
    objects,
    replicas: groups.map((g) => ({ backend: g.backend, status: g.status, count: g._count._all })),
    lastVerifiedAt: lastReady._max.verifiedAt ?? null,
  };
}

export async function registerStorageAdminRoutes(app: FastifyInstance): Promise<void> {
  /** Combined archive/storage view for /admin/storage: DB progress + storage posture. */
  app.get('/api/v1/admin/storage/overview', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const rt = storageRuntime();
    const directSources = ['radiojavan', 'tehranmusic', 'mifamusic', 'irmusic', 'sahandmusic', 'nex1music', 'MIFAMUSIC', 'TEHRANMUSIC', 'IRMUSIC', 'SAHANDMUSIC', 'NEX1MUSIC'];
    const directWhere = { source: { in: directSources }, streamUrl: { startsWith: 'http' } } as const;
    const [summary, routing, totalTracks, archivedTracks, directTotal, directArchived, audioAgg, coverAgg, failedReplicas, pendingBySource] = await Promise.all([
      replicaSummary(),
      getMediaRouting().catch(() => null),
      prisma.track.count(),
      prisma.track.count({ where: { mediaObjectId: { not: null } } }),
      prisma.track.count({ where: directWhere }),
      prisma.track.count({ where: { ...directWhere, mediaObjectId: { not: null } } }),
      prisma.mediaObject.aggregate({ where: { kind: 'audio' }, _sum: { sizeBytes: true }, _count: { _all: true } }),
      prisma.mediaObject.aggregate({ where: { kind: 'cover' }, _sum: { sizeBytes: true }, _count: { _all: true } }),
      prisma.mediaReplica.findMany({
        where: { status: 'FAILED' },
        select: { id: true, backend: true, key: true, lastError: true, attempts: true, updatedAt: true },
        orderBy: { updatedAt: 'desc' },
        take: 10,
      }),
      prisma.track.groupBy({
        by: ['source'],
        where: { ...directWhere, mediaObjectId: null },
        _count: { _all: true },
        orderBy: { _count: { source: 'desc' } },
        take: 10,
      }).catch(() => []),
    ]);
    return {
      mode: rt.config.mode,
      hotConfigured: rt.config.hotConfigured,
      masterConfigured: Boolean(rt.config.master),
      coldAccounts: rt.config.cold?.tokens.length ?? 0,
      hotPublicBase: rt.config.hot?.publicBase ?? null,
      coverBase: rt.config.hot?.coverBase ?? null,
      envErrors: rt.config.errors,
      disk: diskStatus(IMPORT_ROOT),
      routing,
      replicas: summary.replicas,
      lastVerifiedAt: summary.lastVerifiedAt,
      objects: summary.objects,
      audio: { count: audioAgg._count._all, bytes: Number(audioAgg._sum.sizeBytes ?? 0n) },
      cover: { count: coverAgg._count._all, bytes: Number(coverAgg._sum.sizeBytes ?? 0n) },
      tracks: {
        total: totalTracks,
        archived: archivedTracks,
        directTotal,
        directArchived,
        directPending: Math.max(0, directTotal - directArchived),
        pendingBySource: pendingBySource.map((g) => ({ source: g.source, count: g._count._all })),
      },
      failedReplicas: failedReplicas.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() })),
    };
  });

  /** Read-only storage posture: config booleans, replica counts, disk, meter. */
  app.get('/api/v1/admin/storage/status', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const rt = storageRuntime();
    const summary = await replicaSummary();
    return {
      mode: rt.config.mode,
      hotConfigured: rt.config.hotConfigured,
      masterConfigured: Boolean(rt.config.master),
      arvanConfigured: Boolean(rt.config.arvan),
      coldAccounts: rt.config.cold?.tokens.length ?? 0,
      hotPublicBase: rt.config.hot?.publicBase ?? null,
      coverBase: rt.config.hot?.coverBase ?? null,
      bandwidthMeter: bandwidthMeterEnabled(),
      envErrors: rt.config.errors,
      disk: diskStatus(IMPORT_ROOT),
      ...summary,
    };
  });

  /**
   * Manual replica sync: claim due PENDING/FAILED/expired-lease replicas and run
   * upload → verify → READY. Audited because it writes objects to storage hosts.
   */
  app.post('/api/v1/admin/storage/sync', async (req, reply) => {
    if (!(await requirePermission(req, 'jobs', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const rt = storageRuntime();
    if (!rt.config.hotConfigured && !rt.config.master && (rt.config.cold?.tokens.length ?? 0) === 0) {
      // Nothing is configured to upload to: claiming due rows would only mark
      // them FAILED ("backend not configured"), so refuse before touching them.
      return reply.code(400).send({ error: 'no storage backend configured (set MEDIA_HOT_* / MEDIA_MASTER_S3_*)' });
    }
    const body = (req.body ?? {}) as { limit?: unknown };
    const limit = Math.max(1, Math.min(Number(body.limit) || 5, 50));
    const report = await runReplicaLoop({ limit });
    await auditFromReq(req, 'storage.sync', { type: 'storage', id: 'replicas' }, undefined, report);
    return { ok: true, ...report };
  });

  /**
   * Doctor: env validation + a small live health check per configured driver
   * (`healthy()`), disk status and replica summary. No credentials in output.
   */
  app.post('/api/v1/admin/storage/doctor', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const rt = storageRuntime();
    const names = ['ftp-hot', 's3-master', 'arvan', 'uploadam', 'local'] as const;
    const checks: Array<{ backend: string; configured: boolean; healthy: boolean | null }> = [];
    for (const name of names) {
      const driver = backendDriver(rt.backends, name);
      // The local filesystem backend is only a real storage target in local
      // mode (or when MEDIA_LOCAL_ROOT is explicitly set). In a hot/remote
      // deployment its default dir may sit on a read-only mount; reporting it
      // as a configured-but-unhealthy backend made the whole doctor green/red
      // status misleading.
      const localUnused = name === 'local' && rt.config.mode !== 'local' && !(process.env.MEDIA_LOCAL_ROOT ?? '').trim();
      if (!driver || localUnused) {
        checks.push({ backend: name, configured: false, healthy: null });
        continue;
      }
      let healthy = false;
      try {
        healthy = await Promise.race([
          driver.healthy(),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10_000)),
        ]);
      } catch {
        healthy = false;
      }
      checks.push({ backend: name, configured: true, healthy });
    }
    const summary = await replicaSummary();
    return {
      ok: rt.config.errors.length === 0 && checks.every((c) => !c.configured || c.healthy === true),
      mode: rt.config.mode,
      envErrors: rt.config.errors,
      checks,
      disk: diskStatus(IMPORT_ROOT),
      ...summary,
    };
  });

  /** Daily bandwidth rollup (default 30 days, max 90). */
  app.get('/api/v1/admin/storage/usage', async (req, reply) => {
    if (!(await requirePermission(req, 'analytics', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const q = (req.query ?? {}) as { days?: string };
    const report = await bandwidthReport({ days: Number(q.days) || 30 });
    return { meterEnabled: bandwidthMeterEnabled(), ...report };
  });

  /** Flush in-memory bandwidth counters now (also runs from the scheduled job). */
  app.post('/api/v1/admin/storage/bandwidth/flush', async (req, reply) => {
    if (!(await requirePermission(req, 'jobs', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const res = await flushBandwidth();
    await auditFromReq(req, 'storage.bandwidth-flush', { type: 'storage', id: 'bandwidth' }, undefined, res);
    return { ok: true, ...res };
  });
}
