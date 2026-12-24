/**
 * Internal endpoints for the off-Iran archive worker.
 *
 * The worker runs outside Iran (EU VPS / any host with bandwidth), downloads
 * source audio directly, uploads the bytes to the Hot FTP host and sends only
 * this tiny JSON registration to the Iran API. No audio bytes cross the Iran
 * server. Authenticated with a shared ARCHIVE_WORKER_KEY header.
 */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from './db';
import { AUDIO_EXTENSIONS, audioKey } from './storage/keys';
import { audioMimeForExt } from './storage/ingest';

function workerKeyOk(req: FastifyRequest): boolean {
  const expected = process.env.ARCHIVE_WORKER_KEY ?? '';
  if (!expected) return false;
  const raw = req.headers['x-archive-worker-key'];
  const given = Array.isArray(raw) ? raw[0] : raw;
  if (typeof given !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(given, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function deny(reply: FastifyReply): FastifyReply {
  return reply.code(401).send({ error: 'unauthorized' });
}

export async function registerArchiveWorkerRoutes(app: FastifyInstance): Promise<void> {
  /**
   * Pending http-direct tracks in createdAt order; cursor via `after` ISO date.
   * `played=1` restricts the queue to tracks that actually have a PlayEvent, so a
   * catalogue-wide source (Aparat, 240k rows) does not archive dead rows nobody
   * listens to — only what is played gets its own copy on Hot.
   */
  app.get('/api/v1/internal/archive/pending', async (req, reply) => {
    if (!workerKeyOk(req)) return deny(reply);
    const q = req.query as Record<string, string | undefined>;
    const source = (q.source || 'AUDIUS').trim();
    const limit = Math.max(1, Math.min(Number(q.limit) || 20, 200));
    const after = q.after ? new Date(q.after) : null;
    const playedOnly = ['1', 'true', 'yes'].includes(String(q.played ?? '').toLowerCase());
    const where: Record<string, unknown> = {
      mediaObjectId: null,
      archiveSkippedAt: null,
      hiddenFromPublic: false,
      streamUrl: { startsWith: 'http' },
      ...(source !== 'ALL' ? { source } : {}),
      ...(playedOnly ? { playEvents: { some: {} } } : {}),
      ...(after && !Number.isNaN(after.getTime()) ? { createdAt: { gt: after } } : {}),
    };
    const tracks = await prisma.track.findMany({
      where,
      select: { id: true, title: true, artistName: true, source: true, sourceId: true, streamUrl: true, duration: true, qualityBitrate: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return {
      tracks: tracks.map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })),
      next: tracks.length === limit ? tracks[tracks.length - 1]?.createdAt.toISOString() : null,
    };
  });

  /** Record bytes the worker already uploaded and SIZE-verified on Hot FTP. */
  app.post('/api/v1/internal/archive/register', async (req, reply) => {
    if (!workerKeyOk(req)) return deny(reply);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const trackId = typeof body.trackId === 'string' ? body.trackId : '';
    const sha256 = typeof body.sha256 === 'string' ? body.sha256.toLowerCase() : '';
    const ext = typeof body.ext === 'string' ? body.ext.toLowerCase().replace(/^\./, '') : '';
    const sizeBytesNum = Number(body.sizeBytes);
    if (!trackId || !/^[a-f0-9]{64}$/.test(sha256) || !(AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
      return reply.code(400).send({ error: 'invalid register payload' });
    }
    if (!Number.isSafeInteger(sizeBytesNum) || sizeBytesNum <= 0) {
      return reply.code(400).send({ error: 'invalid sizeBytes' });
    }
    const track = await prisma.track.findUnique({ where: { id: trackId }, select: { id: true, hiddenFromPublic: true, duration: true } });
    if (!track || track.hiddenFromPublic) return reply.code(404).send({ error: 'track not found' });
    const sizeBytes = BigInt(sizeBytesNum);
    const key = audioKey(sha256, ext);
    const bitrate = Number.isFinite(Number(body.bitrate)) ? Number(body.bitrate) : null;
    const durationMs = Number.isFinite(Number(body.durationMs))
      ? Number(body.durationMs)
      : (track.duration > 0 ? track.duration * 1000 : null);
    const now = new Date();
    const object = await prisma.mediaObject.upsert({
      where: { sha256 },
      create: { sha256, sizeBytes, mimeType: audioMimeForExt(ext), kind: 'audio', ext, bitrate, durationMs },
      update: { sizeBytes, mimeType: audioMimeForExt(ext), kind: 'audio', ext },
    });
    await prisma.mediaReplica.upsert({
      where: { backend_bucket_key: { backend: 'ftp-hot', bucket: '', key } },
      create: { objectId: object.id, backend: 'ftp-hot', bucket: '', key, status: 'READY', verifiedAt: now },
      update: { objectId: object.id, status: 'READY', verifiedAt: now, lastError: null },
    });
    await prisma.track.update({ where: { id: trackId }, data: { mediaObjectId: object.id } });
    return { ok: true, objectId: object.id, key };
  });
  /** Worker: mark a source URL permanently dead (403/404) so pending doesn't retry it forever. */
  app.post('/api/v1/internal/archive/mark-failed', async (req, reply) => {
    if (!workerKeyOk(req)) return deny(reply);
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const trackId = typeof b.trackId === 'string' ? b.trackId : '';
    if (!trackId) return reply.code(400).send({ error: 'trackId required' });
    const r = await prisma.track.updateMany({ where: { id: trackId, mediaObjectId: null }, data: { archiveSkippedAt: new Date() } });
    return { ok: r.count > 0 };
  });

}
