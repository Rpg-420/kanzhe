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
import { clearRoomMutes, isMemberOnline } from './rooms-ws';

const execFileAsync = promisify(execFile);

async function checkBinary(bin: string, args: string[]): Promise<boolean> {
  try {
    await execFileAsync(bin, args, { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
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
    const [ffmpegOk, ytdlpOk] = await Promise.all([
      checkBinary(ffmpegBin, ['-version']),
      checkBinary(ytdlpBin, ['--version']),
    ]);

    const quarantineDir = path.resolve(process.cwd(), '.quarantine');
    const karaokeDir = path.resolve(process.cwd(), '.karaoke');

    return {
      db: { ok: dbOk, latencyMs: dbLatencyMs },
      binaries: { ffmpeg: ffmpegOk, ytdlp: ytdlpOk },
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
    };
  });

  /** Comments Moderation Queue: list recent comments across all tracks. */
  app.get('/api/v1/admin/comments', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }
    const q = (req.query ?? {}) as { limit?: string; offset?: string };
    const take = paginationLimit(q.limit, 50, 100);
    const skip = paginationOffset(q.offset);

    const [comments, total] = await Promise.all([
      prisma.trackComment.findMany({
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
      prisma.trackComment.count(),
    ]);

    return { comments, total, limit: take, offset: skip };
  });

  /** Delete any comment from the moderation queue (audited). */
  app.delete('/api/v1/admin/comments/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) {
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
    if (!(await requirePermission(req, 'users', 'read'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }
    const rooms = await prisma.room.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        host: { select: { id: true, displayName: true } },
        members: { select: { userId: true } },
        _count: { select: { queue: true, messages: true } },
      },
    });

    return {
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
    if (!(await requirePermission(req, 'users', 'write'))) {
      return reply.code(403).send({ error: 'unauthorized' });
    }
    const { id } = req.params as { id: string };
    const room = await prisma.room.findUnique({
      where: { id },
      select: { id: true, code: true, title: true, hostId: true },
    });
    if (!room) return reply.code(404).send({ error: 'اتاق یافت نشد' });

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
        OR: [{ albumTitle: null }, { coverUrl: '/icon.svg' }, { coverUrl: null }],
      },
      take: 20,
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, artistName: true, albumTitle: true, coverUrl: true, duration: true },
    });

    let updated = 0;
    for (const track of candidates) {
      try {
        const q = encodeURIComponent(`${track.artistName} ${track.title}`);
        const res = await fetch(`https://api.deezer.com/search?q=${q}&limit=1`, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) continue;
        const json = (await res.json()) as {
          data?: Array<{
            duration?: number;
            album?: { title?: string; cover_medium?: string; cover_big?: string };
          }>;
        };
        const hit = json.data?.[0];
        if (!hit) continue;

        const patch: Record<string, unknown> = {};
        if (!track.albumTitle && hit.album?.title) patch.albumTitle = hit.album.title;
        if ((!track.coverUrl || track.coverUrl === '/icon.svg') && (hit.album?.cover_big || hit.album?.cover_medium)) {
          patch.coverUrl = hit.album.cover_big || hit.album.cover_medium;
        }
        if ((!track.duration || track.duration === 0) && hit.duration) {
          patch.duration = Math.round(hit.duration);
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
      scanned: candidates.length,
      updated,
    });

    return { scanned: candidates.length, updated };
  });
}
