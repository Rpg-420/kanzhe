import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { probeStream } from './lib';
import { auditFromReq } from './audit';
import { requirePermission } from './acl';
import { recordVariant } from './sourcer';

/**
 * The quality ladder (docs/ROADMAP.md — "multi-bitrate ladder"). Every real
 * stream a source (or an admin) resolves is stored as a probe-gated
 * `TrackVariant`; the client can list them and the admin can promote any variant
 * to the track's default `streamUrl` — always with the same probe gate as ingest,
 * so a dead URL can never become the default.
 */

export function registerVariantRoutes(app: FastifyInstance) {
  /** Public: the quality tiers available for a track (default URL first). */
  app.get('/api/v1/tracks/:id/variants', async (req, reply) => {
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({ where: { id }, select: { streamUrl: true, qualityBitrate: true } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    const rows = await prisma.trackVariant.findMany({ where: { trackId: id }, orderBy: { bitrate: 'desc' } });
    const variants = [
      { id: 'default', url: track.streamUrl, bitrate: track.qualityBitrate, format: null as string | null, source: 'default', isDefault: true },
      ...rows.map((v) => ({ id: v.id, url: v.url, bitrate: v.bitrate, format: v.format as string | null, source: v.source, isDefault: v.url === track.streamUrl })),
    ];
    return { variants };
  });

  /** Admin: attach another quality tier (probe-gated, like every ingest path). */
  app.post('/api/v1/admin/tracks/:id/variants', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { url?: string; bitrate?: number; source?: string };
    const url = body.url?.trim();
    const bitrate = Number(body.bitrate ?? 320);
    if (!url) return reply.code(400).send({ error: 'url لازم است.' });
    if (!Number.isFinite(bitrate) || bitrate <= 0) return reply.code(400).send({ error: 'bitrate نامعتبر است.' });
    const track = await prisma.track.findUnique({ where: { id }, select: { id: true } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    if (!(await probeStream(url))) return reply.code(422).send({ error: 'استریم پروب نشد — ذخیره نشد.' });
    await recordVariant(id, url, bitrate, body.source?.trim() || 'ADMIN');
    await auditFromReq(req, 'variant.add', { type: 'track', id }, undefined, { url, bitrate });
    const variants = await prisma.trackVariant.findMany({ where: { trackId: id }, orderBy: { bitrate: 'desc' } });
    return { ok: true, variants };
  });

  /** Admin: promote a variant to the default stream (probe-gated again). */
  app.post('/api/v1/admin/tracks/:id/variants/:vid/promote', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id, vid } = req.params as { id: string; vid: string };
    const v = await prisma.trackVariant.findUnique({ where: { id: vid } });
    if (!v || v.trackId !== id) return reply.code(404).send({ error: 'not found' });
    if (!(await probeStream(v.url))) return reply.code(422).send({ error: 'استریم پروب نشد — تغییر نکرد.' });
    const track = await prisma.track.update({ where: { id }, data: { streamUrl: v.url, qualityBitrate: v.bitrate } });
    await auditFromReq(req, 'variant.promote', { type: 'track', id }, undefined, { url: v.url, bitrate: v.bitrate });
    return { ok: true, track: { id: track.id, streamUrl: track.streamUrl, qualityBitrate: track.qualityBitrate } };
  });

  /** Admin: drop a variant. */
  app.delete('/api/v1/admin/tracks/:id/variants/:vid', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id, vid } = req.params as { id: string; vid: string };
    const v = await prisma.trackVariant.findUnique({ where: { id: vid } });
    if (!v || v.trackId !== id) return reply.code(404).send({ error: 'not found' });
    await prisma.trackVariant.delete({ where: { id: vid } });
    await auditFromReq(req, 'variant.delete', { type: 'track', id }, undefined, { url: v.url });
    return { ok: true };
  });
}
