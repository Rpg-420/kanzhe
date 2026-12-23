/** Track credits (lyricist / composer / arranger / producer / publisher). */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';

const ROLES = ['lyricist', 'composer', 'arranger', 'producer', 'publisher', 'writer'] as const;
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').slice(0, 160);

export async function registerTrackCreditRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/tracks/:id/credits', async (req, reply) => {
    const { id } = req.params as { id: string };
    const track = await prisma.track.findFirst({ where: { id, hiddenFromPublic: false }, select: { id: true, title: true, artistName: true } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    const credits = await prisma.trackCredit.findMany({ where: { trackId: id }, orderBy: [{ role: 'asc' }, { createdAt: 'asc' }] });
    const grouped: Record<string, Array<{ id: string; name: string; source: string | null }>> = {};
    for (const c of credits) {
      const list = grouped[c.role] ?? [];
      list.push({ id: c.id, name: c.name, source: c.source });
      grouped[c.role] = list;
    }
    return { track, roles: ROLES, credits: grouped };
  });

  app.get('/api/v1/credits/:role', async (req, reply) => {
    const { role } = req.params as { role: string };
    const q = req.query as Record<string, string | undefined>;
    const name = (q.name || '').trim();
    if (!ROLES.includes(role as typeof ROLES[number])) return reply.code(400).send({ error: 'invalid role' });
    const rows = await prisma.trackCredit.findMany({
      where: { role, ...(name ? { name: { contains: name, mode: 'insensitive' as const } } : {}) },
      select: { trackId: true, track: { select: { id: true, title: true, artistName: true, coverUrl: true, duration: true } }, name: true },
      orderBy: { createdAt: 'desc' }, take: Math.max(1, Math.min(Number(q.limit) || 50, 200)),
    });
    const seen = new Set<string>();
    const tracks: Array<{ id: string; title: string; artistName: string; coverUrl: string | null; duration: number; creditName: string }> = [];
    for (const r of rows) {
      if (!r.track || seen.has(r.track.id)) continue;
      seen.add(r.track.id); tracks.push({ ...r.track, creditName: r.name });
    }
    return { role, count: tracks.length, tracks };
  });


  /** Credits across an artist's tracks (for the artist page Credits tab). */
  app.get('/api/v1/artists/:slug/credits', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const artist = await prisma.artist.findFirst({ where: { OR: [{ slug }, { name: { equals: slug, mode: 'insensitive' } }] }, select: { id: true, name: true, slug: true } });
    let artistName = artist?.name ?? '';
    if (!artist) {
      const t = await prisma.track.findFirst({ where: { artistName: { equals: slug, mode: 'insensitive' } }, select: { artistName: true } });
      if (!t) return reply.code(404).send({ error: 'not found' });
      artistName = t.artistName;
    }
    const tracks = await prisma.track.findMany({ where: { artistName, hiddenFromPublic: false }, select: { id: true }, take: 10000 });
    const ids = tracks.map((t) => t.id);
    const credits = ids.length ? await prisma.trackCredit.findMany({ where: { trackId: { in: ids } }, select: { name: true, role: true, trackId: true } }) : [];
    const grouped: Record<string, Record<string, { name: string; trackCount: number }>> = {};
    for (const c of credits) {
      grouped[c.role] ??= {};
      grouped[c.role][c.name] ??= { name: c.name, trackCount: 0 };
      grouped[c.role][c.name].trackCount += 1;
    }
    const roles: Record<string, Array<{ name: string; trackCount: number }>> = {};
    for (const [role, map] of Object.entries(grouped)) roles[role] = Object.values(map).sort((a, b) => b.trackCount - a.trackCount);
    return { artist: { name: artistName, slug: artist?.slug ?? slug }, credits: roles };
  });

  app.post('/api/v1/admin/tracks/:id/credits', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { name?: string; role?: string; source?: string };
    const name = norm(String(body.name ?? ''));
    const role = String(body.role ?? '').toLowerCase();
    if (!name || !ROLES.includes(role as typeof ROLES[number])) return reply.code(400).send({ error: 'نام و نقش معتبر لازم است.' });
    const track = await prisma.track.findUnique({ where: { id }, select: { id: true } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    const existing = await prisma.trackCredit.findFirst({ where: { trackId: id, role, name } });
    if (existing) return { ok: true, credit: existing };
    const credit = await prisma.trackCredit.create({ data: { trackId: id, role, name, source: body.source ? String(body.source).slice(0, 40) : 'ADMIN' } });
    return reply.code(201).send({ ok: true, credit });
  });

  app.delete('/api/v1/admin/credits/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const r = await prisma.trackCredit.deleteMany({ where: { id } });
    if (r.count === 0) return reply.code(404).send({ error: 'not found' });
    return { ok: true };
  });
}
