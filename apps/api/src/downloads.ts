import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { dispatchWebhooks } from './webhooks';
import { auditFromReq } from './audit';

/**
 * Download-pipeline helpers (docs/ADMIN.md §2).
 *
 * The archive-first rule never bends: a discovery task only becomes a playable
 * Track once a real stream passed `probeStream`. This module automates the
 * *recognition* half — when a source run lands a track whose (title, artist)
 * matches a PENDING task, the task is closed and linked. It never fabricates a
 * stream.
 */

/** Exponential backoff, capped at 24h. */
export function backoffFor(attempts: number): Date {
  const minutes = Math.min(24 * 60, 2 ** Math.max(1, Math.min(attempts, 10)));
  return new Date(Date.now() + minutes * 60_000);
}

/**
 * Auto-fulfil watcher — close PENDING tasks whose identity now exists in the
 * archive. Called after every source run (and on demand from the admin panel).
 */
export async function fulfilDownloadTasks(): Promise<number> {
  const pending = await prisma.downloadTask.findMany({ where: { status: 'PENDING' }, take: 200 });
  let fulfilled = 0;
  for (const task of pending) {
    const track = await prisma.track.findFirst({
      where: {
        title: { equals: task.title.trim(), mode: 'insensitive' },
        artistName: { equals: task.artist.trim(), mode: 'insensitive' },
      },
    });
    if (!track) continue;
    await prisma.downloadTask.update({
      where: { id: task.id },
      data: { status: 'DONE', trackId: track.id, fulfilledAt: new Date(), error: null },
    });
    fulfilled += 1;
    await dispatchWebhooks('download.fulfilled', {
      taskId: task.id,
      trackId: track.id,
      title: task.title,
      artist: task.artist,
    });
  }
  return fulfilled;
}

async function requireAdmin(req: { headers: Record<string, string | string[] | undefined> }) {
  const user = await userFromRequest(req);
  if (!user || !['superadmin', 'editor'].includes(user.role)) return null;
  return user;
}

export async function registerDownloadRoutes(app: FastifyInstance) {
  /** Retry a FAILED/PENDING task: records the attempt and schedules the backoff. */
  app.post('/api/v1/admin/downloads/:id/retry', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const task = await prisma.downloadTask.findUnique({ where: { id } });
    if (!task) return reply.code(404).send({ error: 'not found' });
    const attempts = task.attempts + 1;
    const updated = await prisma.downloadTask.update({
      where: { id },
      data: {
        status: 'PENDING',
        error: null,
        attempts,
        nextAttemptAt: backoffFor(attempts),
        sourceTried: Array.from(new Set([...task.sourceTried, task.source])),
      },
    });
    await auditFromReq(req, 'download.retry', { type: 'download', id }, { attempts: task.attempts }, { attempts });
    return { task: updated };
  });

  /** Run the auto-fulfil watcher on demand (same work a source run does). */
  app.post('/api/v1/admin/downloads/fulfil', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const fulfilled = await fulfilDownloadTasks();
    await auditFromReq(req, 'download.fulfil', { type: 'download', id: 'bulk' }, undefined, { fulfilled });
    return { fulfilled };
  });
}
