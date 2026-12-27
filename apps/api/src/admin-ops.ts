/**
 * Admin Operations Center — system dependency health, storage inspector,
 * comment moderation queue, and live listening room monitor.
 */
import type { FastifyInstance } from 'fastify';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { prisma } from './db';
import { requirePermission } from './acl';
import { auditFromReq, paginationLimit, paginationOffset } from './audit';
import { IMPORT_ROOT } from './lib/media-input';
import { storageRuntime } from './storage/registry';
import { diskStatus } from './storage/policy';
import { bandwidthMeterEnabled } from './storage/bandwidth';
import { clearRoomMutes, closeSocketsForRoom, isMemberOnline } from './rooms-ws';
import { resolveAndMirrorCover } from './covers';

const execFileAsync = promisify(execFile);

/**
 * `system-health` is polled by the admin panel, and each poll spawned `ffmpeg
 * -version` plus `yt-dlp --version` for every visitor. A binary cannot appear or
 * vanish mid-minute, so the answer is memoized for a short window.
 */
const BIN_PROBE_OK_TTL_MS = 5 * 60_000;
/**
 * A failed probe is remembered for seconds, not minutes. `ffmpeg -version` can take
 * longer than the timeout on a box that is mid-remux or under load, and caching
 * that single hiccup for a minute turned the admin strip red for no reason.
 */
const BIN_PROBE_FAIL_TTL_MS = 15_000;
const BIN_PROBE_TIMEOUT_MS = 8_000;
const binProbeCache = new Map<string, { ok: boolean; at: number; reason?: string }>();

interface Probe {
  ok: boolean;
  reason?: string;
}

async function probeBinary(bin: string, args: string[]): Promise<Probe> {
  const cacheKey = `${bin} ${args.join(' ')}`;
  const hit = binProbeCache.get(cacheKey);
  if (hit && Date.now() - hit.at < (hit.ok ? BIN_PROBE_OK_TTL_MS : BIN_PROBE_FAIL_TTL_MS)) {
    return { ok: hit.ok, reason: hit.reason };
  }
  let result: Probe = { ok: true };
  try {
    await execFileAsync(bin, args, { timeout: BIN_PROBE_TIMEOUT_MS });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { killed?: boolean };
    result = {
      ok: false,
      reason: e?.killed ? `probe timed out after ${BIN_PROBE_TIMEOUT_MS}ms` : e?.code === 'ENOENT' ? 'binary not found' : String(e?.message ?? 'probe failed'),
    };
  }
  binProbeCache.set(cacheKey, { ok: result.ok, at: Date.now(), reason: result.reason });
  return result;
}

function dirStats(dirPath: string): { exists: boolean; files: number; bytes: number } {
  try {
    if (!fs.existsSync(dirPath)) return { exists: false, files: 0, bytes: 0 };
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    let files = 0;
    let bytes = 0;
    for (const e of entries) {
      if (!e.isFile()) continue;
      files += 1;
      try {
        bytes += fs.statSync(path.join(dirPath, e.name)).size;
      } catch { /* ignore unreadable stat */ }
    }
    return { exists: true, files, bytes };
  } catch {
    return { exists: false, files: 0, bytes: 0 };
  }
}

export async function registerAdminOpsRoutes(app: FastifyInstance) {
  /**
   * Pre-resolve resolver-backed rows (Spotify/YouTube/Deezer/iTunes imports).
   * Their audio only exists after yt-dlp runs, which costs 7-60s cold; doing it
   * on demand is what made those tracks look broken in the app. This endpoint
   * walks a batch in the background so the listener's tap hits a warm cache.
   */
  app.post('/api/v1/admin/streams/warm', async (req, reply) => {
    if (!(await requirePermission(req, 'ingest', 'write'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }
    const { limit = 10 } = (req.body ?? {}) as { limit?: number };
    const take = Math.min(Math.max(Number(limit) || 10, 1), 40);
    const rows = await prisma.track.findMany({
      where: { streamUrl: { startsWith: '/api/v1/discover/' } },
      orderBy: [{ createdAt: 'desc' }],
      take,
      select: { id: true, title: true, streamUrl: true },
    });
    const self = `http://127.0.0.1:${process.env.PORT ?? '4001'}`;
    const WARM_REQUEST_BUDGET_MS = 90_000;
    const startedAt = Date.now();
    let warmed = 0;
    let processed = 0;
    const failed: string[] = [];
    // Sequential on purpose: YouTube bot-checks a burst of resolves, and the
    // whole point is to fill the cache quietly between plays. A hard wall-clock
    // budget keeps one request from occupying the API for 40 × 75 s.
    for (const row of rows) {
      const elapsed = Date.now() - startedAt;
      if (elapsed >= WARM_REQUEST_BUDGET_MS) break;
      processed += 1;
      try {
        const remaining = Math.max(1_000, WARM_REQUEST_BUDGET_MS - elapsed);
        const res = await fetch(`${self}${row.streamUrl}`, {
          headers: { Range: 'bytes=0-65535' },
          signal: AbortSignal.timeout(Math.min(75_000, remaining)),
        });
        await res.body?.cancel().catch(() => undefined);
        if (res.ok || res.status === 206) warmed += 1;
        else failed.push(row.id);
      } catch {
        failed.push(row.id);
      }
      if (Date.now() - startedAt + 700 < WARM_REQUEST_BUDGET_MS) {
        await new Promise((r) => setTimeout(r, 700));
      }
    }
    await auditFromReq(req, 'streams.warm', { type: 'track' }, undefined, { requested: take, processed, warmed });
    return { ok: true, requested: take, processed, warmed, failed, skipped: rows.length - processed };
  });


  /** Dependency & Storage Health for the Admin Overview Strip. */
  app.get('/api/v1/admin/system-health', async (req, reply) => {
    if (!(await requirePermission(req, 'analytics', 'read'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }

    const dbStart = Date.now();
    let dbOk = false;
    try {
      await prisma.$queryRaw`SELECT 1`;
      dbOk = true;
    } catch {
      dbOk = false;
    }
    const dbLatencyMs = Date.now() - dbStart;

    const ffmpegBin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
    const ytdlpBin = process.env.YTDLP_PATH?.trim() || 'yt-dlp';
    const [ffmpegProbe, ytdlpProbe] = await Promise.all([
      probeBinary(ffmpegBin, ['-version']),
      probeBinary(ytdlpBin, ['--version']),
    ]);

    const quarantineDir = path.resolve(process.cwd(), '.quarantine');
    const karaokeDir = path.resolve(process.cwd(), '.karaoke');

    // Storage plan status (docs/STORAGE-CDN-PLAN-FA.md Phase 5): booleans and
    // counts only — no credential ever leaves this block.
    const rt = storageRuntime();
    let storagePlan: Record<string, unknown> = { mode: rt.config.mode, envErrors: rt.config.errors };
    try {
      const [groups, objects, lastReady, failedOps, failedReplicas] = await Promise.all([
        prisma.mediaReplica.groupBy({ by: ['backend', 'status'], _count: { _all: true } }),
        prisma.mediaObject.count(),
        prisma.mediaReplica.aggregate({ where: { status: 'READY' }, _max: { verifiedAt: true } }),
        prisma.adminOperation.findMany({ where: { status: 'FAILED' }, orderBy: { updatedAt: 'desc' }, take: 3, select: { kind: true, message: true, updatedAt: true } }),
        prisma.mediaReplica.findMany({ where: { status: 'FAILED' }, orderBy: { updatedAt: 'desc' }, take: 3, select: { backend: true, lastError: true, updatedAt: true } }),
      ]);
      let lastBackup: { name: string; at: string; bytes: number } | null = null;
      try {
        const backupDir = path.resolve(process.cwd(), 'backups');
        const newest = fs.readdirSync(backupDir)
          .filter((n) => /\.(json|enc|json\.enc)$/.test(n))
          .map((n) => ({ name: n, st: fs.statSync(path.join(backupDir, n)) }))
          .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)[0];
        if (newest) lastBackup = { name: newest.name, at: newest.st.mtime.toISOString(), bytes: newest.st.size };
      } catch { /* no backup dir yet */ }
      storagePlan = {
        mode: rt.config.mode,
        hotConfigured: rt.config.hotConfigured,
        masterConfigured: Boolean(rt.config.master),
        arvanConfigured: Boolean(rt.config.arvan),
        coldAccounts: rt.config.cold?.tokens.length ?? 0,
        hotPublicBase: rt.config.hot?.publicBase ?? null,
        bandwidthMeter: bandwidthMeterEnabled(),
        objects,
        replicas: groups.map((g) => ({ backend: g.backend, status: g.status, count: g._count._all })),
        lastVerifiedAt: lastReady._max.verifiedAt ?? null,
        disk: diskStatus(IMPORT_ROOT),
        lastBackup,
        recentFailures: {
          replicas: failedReplicas.map((r) => ({ backend: r.backend, error: (r.lastError ?? '').slice(0, 120), at: r.updatedAt })),
          operations: failedOps.map((o) => ({ kind: o.kind, message: (o.message ?? '').slice(0, 120), at: o.updatedAt })),
        },
        envErrors: rt.config.errors,
      };
    } catch { /* storage summary is optional for the health strip */ }

    return {
      db: { ok: dbOk, latencyMs: dbLatencyMs },
      binaries: { ffmpeg: ffmpegProbe.ok, ytdlp: ytdlpProbe.ok },
      // Why a probe failed, so the strip can explain itself instead of a bare ✕.
      binaryIssues: {
        ffmpeg: ffmpegProbe.reason ?? null,
        ytdlp: ytdlpProbe.reason ?? null,
      },
      process: {
        nodeVersion: process.version,
        uptimeSeconds: Math.round(process.uptime()),
        memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      },
      storage: {
        imports: dirStats(IMPORT_ROOT),
        quarantine: dirStats(quarantineDir),
        karaoke: dirStats(karaokeDir),
      },
      storagePlan,
    };
  });

  /** Comments Moderation Queue: list recent comments across all tracks. */
  app.get('/api/v1/admin/comments', async (req, reply) => {
    if (!(await requirePermission(req, 'moderation', 'read'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }
    const q = (req.query ?? {}) as { limit?: string; offset?: string; q?: string };
    const take = paginationLimit(q.limit, 50, 100);
    const skip = paginationOffset(q.offset);
    const rawQuery = typeof q.q === 'string' ? q.q.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
    const where = rawQuery
      ? {
        OR: [
          { body: { contains: rawQuery, mode: 'insensitive' as const } },
          { user: { displayName: { contains: rawQuery, mode: 'insensitive' as const } } },
          { track: { title: { contains: rawQuery, mode: 'insensitive' as const } } },
          { track: { artistName: { contains: rawQuery, mode: 'insensitive' as const } } },
        ],
      }
      : undefined;

    const [comments, total] = await Promise.all([
      prisma.trackComment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take,
        skip,
        select: {
          id: true,
          body: true,
          atSeconds: true,
          createdAt: true,
          user: { select: { id: true, displayName: true } },
          track: { select: { id: true, title: true, artistName: true } },
        },
      }),
      prisma.trackComment.count({ where }),
    ]);

    return { comments, total, query: rawQuery, limit: take, offset: skip };
  });

  /** Delete any comment from the moderation queue (audited). */
  app.delete('/api/v1/admin/comments/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'moderation', 'write'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }
    const { id } = req.params as { id: string };
    const existing = await prisma.trackComment.findUnique({
      where: { id },
      select: { id: true, body: true, trackId: true, userId: true },
    });
    if (!existing) return reply.code(404).send({ error: 'نظر یافت نشد' });

    await prisma.trackComment.delete({ where: { id } });
    await auditFromReq(req, 'comment.delete', { type: 'comment', id }, existing);
    return { ok: true };
  });

  /** Live Listening Rooms Monitor: list active rooms with member & queue counts. */
  app.get('/api/v1/admin/rooms', async (req, reply) => {
    if (!(await requirePermission(req, 'moderation', 'read'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }
    const [rooms, total] = await Promise.all([
      prisma.room.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          host: { select: { id: true, displayName: true } },
          members: { select: { userId: true } },
          _count: { select: { queue: true, messages: true } },
        },
      }),
      prisma.room.count(),
    ]);

    return {
      total,
      limit: 100,
      rooms: rooms.map((r) => ({
        id: r.id,
        code: r.code,
        title: r.title,
        createdAt: r.createdAt,
        host: r.host,
        memberCount: r.members.length,
        onlineCount: r.members.filter((m) => isMemberOnline(r.id, m.userId)).length,
        queueCount: r._count.queue,
        messageCount: r._count.messages,
      })),
    };
  });

  /** Force-close an active listening room (audited). */
  app.delete('/api/v1/admin/rooms/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'moderation', 'write'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }
    const { id } = req.params as { id: string };
    const room = await prisma.room.findUnique({
      where: { id },
      select: { id: true, code: true, title: true, hostId: true },
    });
    if (!room) return reply.code(404).send({ error: 'اتاق یافت نشد' });

    closeSocketsForRoom(id, 4404, 'room closed by admin');
    await prisma.room.delete({ where: { id } });
    clearRoomMutes(id);
    await auditFromReq(req, 'room.close', { type: 'room', id }, room);
    return { ok: true };
  });

  /** Background Metadata Enricher: fill missing albumTitle / coverUrl from Deezer for up to 20 tracks. */
  app.post('/api/v1/admin/metadata/enrich-batch', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }
    const candidates = await prisma.track.findMany({
      where: {
        OR: [{ albumTitle: null }, { coverUrl: '/icon.svg' }, { coverUrl: null }, { coverUrl: { startsWith: 'http' } }],
      },
      take: 40,
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, artistName: true, albumTitle: true, coverUrl: true, duration: true },
    });

    const ENRICH_BATCH_BUDGET_MS = 60_000;
    const startedAt = Date.now();
    let scanned = 0;
    let updated = 0;
    for (const track of candidates) {
      const elapsed = Date.now() - startedAt;
      if (elapsed >= ENRICH_BATCH_BUDGET_MS) break;
      scanned += 1;
      try {
        const remaining = Math.max(1_000, ENRICH_BATCH_BUDGET_MS - elapsed);
        const patch: Record<string, unknown> = {};
        const needsCover = !track.coverUrl || track.coverUrl === '/icon.svg' || track.coverUrl.startsWith('http');
        if (needsCover) {
          const mirrored = await resolveAndMirrorCover(
            track.coverUrl && track.coverUrl.startsWith('http') ? track.coverUrl : null,
            track.artistName,
            track.title,
            Math.min(6000, remaining),
          );
          if (mirrored) patch.coverUrl = mirrored;
        }
        if (!track.albumTitle || !track.duration || track.duration === 0) {
          const q = encodeURIComponent(`${track.artistName} ${track.title}`);
          const res = await fetch(`https://api.deezer.com/search?q=${q}&limit=1`, {
            signal: AbortSignal.timeout(Math.min(5000, Math.max(1_000, ENRICH_BATCH_BUDGET_MS - (Date.now() - startedAt)))),
          });
          if (res.ok) {
            const json = (await res.json()) as {
              data?: Array<{ duration?: number; album?: { title?: string } }>;
            };
            const hit = json.data?.[0];
            if (!track.albumTitle && hit?.album?.title) patch.albumTitle = hit.album.title;
            if ((!track.duration || track.duration === 0) && hit?.duration) {
              patch.duration = Math.round(hit.duration);
            }
          }
        }

        if (Object.keys(patch).length > 0) {
          await prisma.track.update({ where: { id: track.id }, data: patch });
          updated += 1;
        }
      } catch {
        /* continue batch */
      }
    }

    await auditFromReq(req, 'metadata.enrich_batch', { type: 'system', id: 'metadata' }, undefined, {
      scanned,
      skipped: candidates.length - scanned,
      updated,
    });

    return { scanned, updated };
  });
}
