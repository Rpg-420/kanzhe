/** Internal metadata worker endpoints (off-Iran MusicBrainz/CAA lookups). */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from './db';
import { COVER_EXTENSIONS, coverKey } from './storage/keys';
import { coverMimeForExt } from './storage/ingest';

function okKey(req: FastifyRequest): boolean {
  const expected = process.env.ARCHIVE_WORKER_KEY ?? '';
  if (!expected) return false;
  const raw = req.headers['x-archive-worker-key'];
  const given = Array.isArray(raw) ? raw[0] : raw;
  if (typeof given !== 'string') return false;
  const a = Buffer.from(expected, 'utf8'), b = Buffer.from(given, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const deny = (r: FastifyReply) => r.code(401).send({ error: 'unauthorized' });

export async function registerMetadataWorkerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/internal/metadata/pending', async (req, reply) => {
    if (!okKey(req)) return deny(reply);
    const q = req.query as Record<string, string | undefined>;
    const limit = Math.max(1, Math.min(Number(q.limit) || 20, 200));
    const after = q.after ? new Date(q.after) : null;
    const tracks = await prisma.track.findMany({
      where: {
        hiddenFromPublic: false,
        OR: [{ releaseYear: null }, { isrc: null }, { AND: [{ coverMediaObjectId: null }, { coverUrl: null }] }],
        ...(after && !Number.isNaN(after.getTime()) ? { createdAt: { gt: after } } : {}),
      },
      select: { id: true, title: true, artistName: true, releaseYear: true, isrc: true, genre: true, coverUrl: true, coverMediaObjectId: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: limit,
    });
    return { tracks: tracks.map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })), next: tracks.length === limit ? tracks[tracks.length - 1]?.createdAt.toISOString() : null };
  });

  app.post('/api/v1/internal/metadata/apply', async (req, reply) => {
    if (!okKey(req)) return deny(reply);
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const trackId = typeof b.trackId === 'string' ? b.trackId : '';
    if (!trackId) return reply.code(400).send({ error: 'trackId required' });
    const data: { releaseYear?: number; isrc?: string; genre?: string } = {};
    if (Number.isInteger(Number(b.releaseYear)) && Number(b.releaseYear) >= 1900 && Number(b.releaseYear) <= 2100) data.releaseYear = Number(b.releaseYear);
    if (typeof b.isrc === 'string' && /^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/i.test(b.isrc.trim())) data.isrc = b.isrc.trim().toUpperCase();
    if (typeof b.genre === 'string' && b.genre.trim()) data.genre = b.genre.trim().slice(0, 80);
    if (Object.keys(data).length === 0) return { ok: true, changed: 0 };
    const r = await prisma.track.updateMany({ where: { id: trackId, hiddenFromPublic: false }, data });
    return { ok: r.count > 0, changed: r.count };
  });

  app.post('/api/v1/internal/metadata/register-cover', async (req, reply) => {
    if (!okKey(req)) return deny(reply);
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const trackId = typeof b.trackId === 'string' ? b.trackId : '';
    const sha256 = typeof b.sha256 === 'string' ? b.sha256.toLowerCase() : '';
    const ext = typeof b.ext === 'string' ? b.ext.toLowerCase().replace(/^\./, '') : '';
    const size = Number(b.sizeBytes);
    if (!trackId || !/^[a-f0-9]{64}$/.test(sha256) || !(COVER_EXTENSIONS as readonly string[]).includes(ext) || !Number.isSafeInteger(size) || size <= 0) {
      return reply.code(400).send({ error: 'invalid cover payload' });
    }
    const track = await prisma.track.findUnique({ where: { id: trackId }, select: { id: true } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    const key = coverKey(sha256, ext);
    const now = new Date();
    const object = await prisma.mediaObject.upsert({
      where: { sha256 },
      create: { sha256, sizeBytes: BigInt(size), mimeType: coverMimeForExt(ext), kind: 'cover', ext },
      update: { sizeBytes: BigInt(size), mimeType: coverMimeForExt(ext), kind: 'cover', ext },
    });
    await prisma.mediaReplica.upsert({
      where: { backend_bucket_key: { backend: 'ftp-hot', bucket: '', key } },
      create: { objectId: object.id, backend: 'ftp-hot', bucket: '', key, status: 'READY', verifiedAt: now },
      update: { objectId: object.id, status: 'READY', verifiedAt: now, lastError: null },
    });
    await prisma.track.update({ where: { id: trackId }, data: { coverMediaObjectId: object.id } });
    return { ok: true, objectId: object.id, key };
  });
  /** Worker: attach lyricist/composer/arranger/producer credits from MusicBrainz. */
  app.post('/api/v1/internal/metadata/credits', async (req, reply) => {
    if (!okKey(req)) return deny(reply);
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const trackId = typeof b.trackId === 'string' ? b.trackId : '';
    const raw = Array.isArray(b.credits) ? b.credits : [];
    if (!trackId) return reply.code(400).send({ error: 'trackId required' });
    const allowed = new Set(['lyricist', 'composer', 'arranger', 'producer', 'publisher', 'writer']);
    const credits: Array<{ name: string; role: string }> = [];
    for (const item of raw) {
      const x = item as { name?: unknown; role?: unknown };
      const name = typeof x.name === 'string' ? x.name.trim().replace(/\s+/g, ' ').slice(0, 160) : '';
      const role = typeof x.role === 'string' ? x.role.toLowerCase() : '';
      if (name && allowed.has(role)) credits.push({ name, role });
    }
    const track = await prisma.track.findFirst({ where: { id: trackId, hiddenFromPublic: false }, select: { id: true } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    let created = 0;
    for (const c of credits) {
      const exists = await prisma.trackCredit.findFirst({ where: { trackId, role: c.role, name: c.name }, select: { id: true } });
      if (!exists) { await prisma.trackCredit.create({ data: { trackId, role: c.role, name: c.name, source: 'MusicBrainz' } }); created += 1; }
    }
    return { ok: true, submitted: credits.length, created };
  });

}
