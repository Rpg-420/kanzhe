/**
 * Internal endpoints for the off-Iran archive worker.
 *
 * The worker runs outside Iran (Altare sandbox / any host with bandwidth), downloads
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


/** Optional total audio-size cap for the Hot host (ARCHIVE_HOT_CAP_GB, 0=off).
 *  Checked before handing out work; once reached, workers get an empty queue. */
async function hotStorageCap(): Promise<{ reached: boolean; capGb: number; usedGb: number }> {
  const capGb = Number(process.env.ARCHIVE_HOT_CAP_GB || 0);
  if (!Number.isFinite(capGb) || capGb <= 0) return { reached: false, capGb: 0, usedGb: 0 };
  const agg = await prisma.mediaObject.aggregate({ where: { kind: 'audio' }, _sum: { sizeBytes: true } });
  const usedBytes = Number(agg._sum.sizeBytes ?? 0);
  const usedGb = usedBytes / (1024 ** 3);
  return { reached: usedGb >= capGb, capGb, usedGb: Math.round(usedGb * 10) / 10 };
}

export async function registerArchiveWorkerRoutes(app: FastifyInstance): Promise<void> {
  /**
   * Pending http-direct tracks in createdAt order; cursor via `after` ISO date.
   * `played=1` / `minPlays=N` restrict the queue to tracks played enough times, so a
   * catalogue-wide source (Aparat, 240k rows) does not archive dead rows nobody
   * listens to — only tracks that cross the play threshold get their own copy on Hot.
   */
  app.get('/api/v1/internal/archive/pending', async (req, reply) => {
    if (!workerKeyOk(req)) return deny(reply);
    const q = req.query as Record<string, string | undefined>;
    const cap = await hotStorageCap();
    if (cap.reached) return { tracks: [], next: null, capReached: true, capGb: cap.capGb, usedGb: cap.usedGb };
    const source = (q.source || 'AUDIUS').trim();
    const limit = Math.max(1, Math.min(Number(q.limit) || 20, 200));
    const after = q.after ? new Date(q.after) : null;
    const playedOnly = ['1', 'true', 'yes'].includes(String(q.played ?? '').toLowerCase());
    const minPlays = Math.max(0, Math.min(1000, Math.trunc(Number(q.minPlays) || 0)));
    const threshold = Math.max(playedOnly ? 1 : 0, minPlays);
    const where: Record<string, unknown> = {
      mediaObjectId: null,
      archiveSkippedAt: null,
      hiddenFromPublic: false,
      streamUrl: { startsWith: 'http' },
      ...(source !== 'ALL' ? { source } : {}),
      ...(threshold > 0 ? { playEvents: { some: {} } } : {}),
      ...(after && !Number.isNaN(after.getTime()) ? { createdAt: { gt: after } } : {}),
    };
    // When a play threshold is requested fetch extra rows and keep those with enough
    // PlayEvents; default limit is small (worker polls 10 at a time), so take x10.
    const fetchLimit = threshold > 1 ? Math.min(limit * 10, 1000) : limit;
    const fetched = await prisma.track.findMany({
      where,
      select: {
        id: true, title: true, artistName: true, source: true, sourceId: true, streamUrl: true,
        duration: true, qualityBitrate: true, createdAt: true,
        ...(threshold > 1 ? { _count: { select: { playEvents: true } } } : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: fetchLimit,
    });
    const tracks = threshold > 1
      ? (fetched as Array<(typeof fetched)[number] & { _count?: { playEvents: number } }>)
          .filter((t) => (t._count?.playEvents ?? 0) >= threshold).slice(0, limit)
      : fetched;
    return {
      tracks: tracks.map((t) => ({
        id: t.id, title: t.title, artistName: t.artistName, source: t.source, sourceId: t.sourceId,
        streamUrl: t.streamUrl, duration: t.duration, qualityBitrate: t.qualityBitrate,
        createdAt: t.createdAt.toISOString(),
      })),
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


  /** Link-health: a random sample of unarchived hotlink-dependent public tracks. */
  app.get('/api/v1/internal/archive/link-sample', async (req, reply) => {
    if (!workerKeyOk(req)) return deny(reply);
    const q = req.query as Record<string, string | undefined>;
    const source = (q.source || '').trim();
    const limit = Math.max(1, Math.min(Number(q.limit) || 100, 500));
    const rows = source && source !== 'ALL'
      ? await prisma.$queryRaw<Array<{ id: string; title: string; artistName: string; source: string; streamUrl: string }>>`
          SELECT id, title, "artistName", source, "streamUrl" FROM "Track"
          WHERE "hiddenFromPublic" = false AND "mediaObjectId" IS NULL AND "streamUrl" LIKE 'http%' AND source = ${source}
          ORDER BY random() LIMIT ${limit}`
      : await prisma.$queryRaw<Array<{ id: string; title: string; artistName: string; source: string; streamUrl: string }>>`
          SELECT id, title, "artistName", source, "streamUrl" FROM "Track"
          WHERE "hiddenFromPublic" = false AND "mediaObjectId" IS NULL AND "streamUrl" LIKE 'http%'
          ORDER BY random() LIMIT ${limit}`;
    return { tracks: rows };
  });

  /** Link-health report: stored in Config so /admin/infra and the daily digest show it. */
  app.post('/api/v1/internal/archive/link-report', async (req, reply) => {
    if (!workerKeyOk(req)) return deny(reply);
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const payload = {
      at: new Date().toISOString(),
      checked: Math.max(0, Math.trunc(Number(b.checked) || 0)),
      broken: Math.max(0, Math.trunc(Number(b.broken) || 0)),
      samples: Array.isArray(b.samples) ? b.samples.slice(0, 15) : [],
    };
    const value = JSON.stringify(payload);
    await prisma.config.upsert({ where: { key: 'linkHealth.last' }, update: { value }, create: { key: 'linkHealth.last', value } });
    return { ok: true, stored: payload.checked };
  });

}
