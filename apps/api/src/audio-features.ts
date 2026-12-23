/** Internal audio-intelligence endpoints (off-Iran analysis worker). */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from './db';
import { hotUrlForObject } from './storage/serve';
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
export async function registerAudioFeatureRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/internal/audio/pending', async (req, reply) => {
    if (!okKey(req)) return deny(reply);
    const q = req.query as Record<string, string | undefined>;
    const limit = Math.max(1, Math.min(Number(q.limit) || 10, 100));
    const rows = await prisma.track.findMany({
      where: { hiddenFromPublic: false, mediaObjectId: { not: null }, audioCheckedAt: null },
      select: { id: true, title: true, artistName: true, duration: true, mediaObjectId: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: limit,
    });
    const out = [];
    for (const r of rows) {
      const url = await hotUrlForObject(r.mediaObjectId);
      if (url) out.push({ id: r.id, title: r.title, artistName: r.artistName, duration: r.duration, audioUrl: url });
    }
    return { tracks: out };
  });
  app.post('/api/v1/internal/audio/apply', async (req, reply) => {
    if (!okKey(req)) return deny(reply);
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const trackId = typeof b.trackId === 'string' ? b.trackId : '';
    if (!trackId) return reply.code(400).send({ error: 'trackId required' });
    const data: { bpm?: number | null; musicalKey?: string | null; energy?: number | null; audioCheckedAt: Date } = { audioCheckedAt: new Date() };
    const bpm = Number(b.bpm);
    if (Number.isFinite(bpm) && bpm >= 40 && bpm <= 230) data.bpm = Math.round(bpm);
    const energy = Number(b.energy);
    if (Number.isFinite(energy) && energy >= 0 && energy <= 1) data.energy = Math.round(energy * 1000) / 1000;
    if (typeof b.musicalKey === 'string' && /^[A-G][#b]?(m|maj)?$/.test(b.musicalKey.trim())) data.musicalKey = b.musicalKey.trim().slice(0, 6);
    const r = await prisma.track.updateMany({ where: { id: trackId, hiddenFromPublic: false }, data });
    return { ok: r.count > 0 };
  });
}
