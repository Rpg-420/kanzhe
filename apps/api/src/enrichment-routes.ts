/**
 * Metadata enrichment for the admin track editor. MusicBrainz is a preview
 * until an operator explicitly applies it — never overwrite curated data or
 * invent a stream URL.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { fetchRelease } from './metadata-enrichment';
import { auditFromReq } from './audit';

function safeCover(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export async function registerEnrichmentRoutes(app: FastifyInstance) {
  app.post('/api/v1/admin/tracks/:id/enrich', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({
      where: { id },
      select: { title: true, artistName: true, releaseYear: true, coverUrl: true },
    });
    if (!track) return reply.code(404).send({ error: 'not found' });
    const release = await fetchRelease({ artist: track.artistName, title: track.title });
    if (!release) return { found: false };

    // Only fill blanks. An operator must clear a field deliberately first if
    // they want upstream metadata to replace it.
    const preview = {
      releaseYear: track.releaseYear ?? release.year ?? null,
      coverUrl: track.coverUrl ?? safeCover(release.coverArtUrl),
    };
    const { apply } = (req.body ?? {}) as { apply?: unknown };
    if (apply !== true) return { found: true, release, preview, applied: false };

    await prisma.track.update({ where: { id }, data: preview });
    await auditFromReq(req, 'track.enrich', { type: 'track', id }, undefined, preview);
    return { found: true, release, preview, applied: true };
  });
}
