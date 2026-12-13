import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { dispatchWebhooks } from './webhooks';
import { auditFromReq } from './audit';
import { requirePermission } from './acl';
import { backoffFor } from './retry';
import { persist } from './sourcer';
import { resolveMediaWithYtdlp, InvalidMediaUrlError, YtdlpUnavailableError } from './ytdlp-worker';

/**
 * Download-pipeline helpers (docs/ADMIN.md §2).
 *
 * The archive-first rule never bends: a discovery task only becomes a playable
 * Track once a real stream passed `probeStream`. This module automates the
 * *recognition* half — when a source run lands a track whose (title, artist)
 * matches a PENDING task, the task is closed and linked. It never fabricates a
 * stream.
 */

export { backoffFor };

/**
 * Auto-fulfil watcher — close PENDING tasks whose identity now exists in the
 * archive. Called after every source run (and on demand from the admin panel).
 */
export async function fulfilDownloadTasks(): Promise<number> {
  // Honour the backoff the retry route records, and never scan the same undelivered
  // task every 60 s: `nextAttemptAt: null` means "due now".
  const pending = await prisma.downloadTask.findMany({
    where: {
      status: 'PENDING',
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
    },
    orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
    take: 200,
  });
  let fulfilled = 0;
  for (const task of pending) {
    const track = await prisma.track.findFirst({
      where: {
        title: { equals: task.title.trim(), mode: 'insensitive' },
        artistName: { equals: task.artist.trim(), mode: 'insensitive' },
      },
    });
    if (!track) continue;
    // Claim the task atomically: two watchers (scheduler tick + a source run, or
    // two replicas) both used to see PENDING and both fired the webhook.
    const claim = await prisma.downloadTask.updateMany({
      where: { id: task.id, status: 'PENDING' },
      data: { status: 'DONE', trackId: track.id, fulfilledAt: new Date(), error: null },
    });
    if (claim.count === 0) continue;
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
  return requirePermission(req, 'downloads', 'write');
}

export async function registerDownloadRoutes(app: FastifyInstance) {
  /** Retry a FAILED/PENDING task: records the attempt and schedules the backoff. */
  app.post('/api/v1/admin/downloads/:id/retry', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const task = await prisma.downloadTask.findUnique({ where: { id } });
    if (!task) return reply.code(404).send({ error: 'not found' });
    if (task.status === 'DONE') return reply.code(409).send({ error: 'این تسک قبلاً انجام شده است.' });
    // The attempt counter is bumped by the database, never written from the value
    // read above: two retries racing would both send `n + 1` and one attempt would
    // vanish, so the backoff never grew. Mirrors the webhook delivery bump.
    const bumped = await prisma.downloadTask.update({
      where: { id },
      data: {
        status: 'PENDING',
        error: null,
        attempts: { increment: 1 },
        sourceTried: Array.from(new Set([...task.sourceTried, task.source])),
      },
      select: { attempts: true },
    });
    const attempts = bumped.attempts;
    // The backoff follows the post-increment count, so it is written second.
    const updated = await prisma.downloadTask.update({
      where: { id },
      data: { nextAttemptAt: backoffFor(attempts) },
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

  /** Resolve a YouTube or SoundCloud URL via headless yt-dlp worker (probe-gated). */
  app.post('/api/v1/admin/downloads/resolve-url', {
    schema: {
      body: {
        type: 'object',
        required: ['url'],
        properties: { url: { type: 'string', minLength: 8, maxLength: 500 } },
      },
    },
  }, async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { url } = (req.body ?? {}) as { url: string };

    try {
      const resolved = await resolveMediaWithYtdlp(url);
      const ok = await persist({
        title: resolved.title,
        artist: resolved.artist,
        streamUrl: resolved.streamUrl,
        source: resolved.source,
        coverUrl: resolved.coverUrl,
        sourceUrl: url,
        sourceId: `${resolved.source.toLowerCase()}-${resolved.externalId}`,
        duration: resolved.duration,
      });

      if (!ok) {
        return reply.code(422).send({ error: 'استریم استخراج‌شده پروب نشد — چیزی ذخیره نشد' });
      }

      const track = await prisma.track.findFirst({ where: { streamUrl: resolved.streamUrl } });
      await auditFromReq(req, 'download.resolve_url', { type: 'download', id: track?.id ?? resolved.externalId }, undefined, {
        url,
        source: resolved.source,
        trackId: track?.id ?? null,
      });

      return { ok: true, resolved, trackId: track?.id ?? null };
    } catch (err) {
      if (err instanceof InvalidMediaUrlError) {
        return reply.code(400).send({ error: err.message });
      }
      if (err instanceof YtdlpUnavailableError) {
        return reply.code(503).send({ error: 'سرویس yt-dlp روی سرور نصب نیست.' });
      }
      return reply.code(502).send({ error: 'استخراج مدیا ناموفق بود' });
    }
  });
}
