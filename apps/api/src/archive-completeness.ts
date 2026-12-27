/**
 * Archive completeness & song-request engine (P2).
 *
 * - Public request API: ask for a missing song -> deduped DownloadTask, with status.
 * - Admin gap report: coverage percentages, incomplete albums (trackNumber gaps),
 *   per-artist/album coverage, pending requests.
 */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';

function norm(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toLowerCase();
}

function requestKey(title: string, artist: string): string {
  return 'req-' + crypto.createHash('sha1').update(`${norm(title)}|${norm(artist)}`).digest('hex').slice(0, 24);
}

function requestDto(t: { id: string; title: string; artist: string; status: string; trackId: string | null; error: string | null; createdAt: Date; updatedAt: Date; fulfilledAt: Date | null }) {
  return {
    id: t.id, title: t.title, artist: t.artist, status: t.status, trackId: t.trackId,
    error: t.error, createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
    fulfilledAt: t.fulfilledAt?.toISOString() ?? null,
  };
}

interface AlbumGap { artist: string; album: string; present: number; expected: number; missing: number[] }

function computeAlbumGaps(rows: Array<{ artistName: string; albumTitle: string | null; trackNumber: number | null }>): AlbumGap[] {
  const map = new Map<string, { artist: string; album: string; nums: Set<number> }>();
  for (const r of rows) {
    if (!r.albumTitle || !r.trackNumber || r.trackNumber < 1 || r.trackNumber > 60) continue;
    const key = `${r.artistName}\u0000${r.albumTitle}`;
    const cur = map.get(key) ?? { artist: r.artistName, album: r.albumTitle, nums: new Set<number>() };
    cur.nums.add(r.trackNumber);
    map.set(key, cur);
  }
  const out: AlbumGap[] = [];
  for (const a of map.values()) {
    const max = Math.max(...a.nums);
    if (max < 2) continue;
    const missing: number[] = [];
    for (let n = 1; n <= max; n += 1) if (!a.nums.has(n)) missing.push(n);
    // Only report genuine multi-track album gaps; cap absurd sequences.
    if (missing.length > 0 && max <= 40) out.push({ artist: a.artist, album: a.album, present: a.nums.size, expected: max, missing });
  }
  return out.sort((x, y) => y.missing.length - x.missing.length);
}

export async function registerArchiveCompletenessRoutes(app: FastifyInstance): Promise<void> {
  /** Public: request a missing song. Idempotent per (title, artist). */
  app.post('/api/v1/requests', async (req, reply) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '';
    const artist = typeof body.artist === 'string' ? body.artist.trim().slice(0, 160) : '';
    if (title.length < 2) return reply.code(400).send({ error: 'عنوان آهنگ را وارد کن.' });
    const existingTrack = await prisma.track.findFirst({
      where: { title: { equals: title, mode: 'insensitive' }, ...(artist ? { artistName: { equals: artist, mode: 'insensitive' } } : {}), hiddenFromPublic: false },
      select: { id: true },
    });
    const externalId = requestKey(title, artist);
    const task = await prisma.downloadTask.upsert({
      where: { source_externalId: { source: 'REQUEST', externalId } },
      create: {
        title, artist: artist || 'نامشخص', source: 'REQUEST', externalId,
        ...(existingTrack ? { status: 'DONE', trackId: existingTrack.id, fulfilledAt: new Date() } : {}),
      },
      update: existingTrack ? { status: 'DONE', trackId: existingTrack.id, fulfilledAt: new Date(), error: null } : {},
    });
    return reply.code(201).send({ request: requestDto(task), alreadyInArchive: Boolean(existingTrack) });
  });

  /** Public: status of a song request. */
  app.get('/api/v1/requests/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const task = await prisma.downloadTask.findUnique({ where: { id } });
    if (!task) return reply.code(404).send({ error: 'not found' });
    return { request: requestDto(task) };
  });

  /**
   * The archive screens are open to anyone who can read config, downloads or
   * tracks (see /admin/archive), so the API accepts the same three grants
   * instead of locking out track/downloads-only roles.
   */
  async function requireAdmin(req: FastifyRequest) {
    for (const module of ['config', 'downloads', 'tracks'] as const) {
      if (await requirePermission(req, module, 'read')) return true;
    }
    return false;
  }

  /** Admin: archive gap report. */
  app.get('/api/v1/admin/archive/gaps', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const base = { hiddenFromPublic: false } as const;
    const [total, archived, missingCover, missingLyrics, missingYear, missingGenre, missingIsrc, pendingTasks, albumRows, artists] = await Promise.all([
      prisma.track.count({ where: base }),
      prisma.track.count({ where: { ...base, mediaObjectId: { not: null } } }),
      prisma.track.count({ where: { ...base, coverMediaObjectId: null, coverUrl: null } }),
      prisma.track.count({ where: { ...base, OR: [{ syncedLyrics: null }, { syncedLyrics: '' }] } }),
      prisma.track.count({ where: { ...base, releaseYear: null } }),
      prisma.track.count({ where: { ...base, OR: [{ genre: null }, { genre: '' }] } }),
      prisma.track.count({ where: { ...base, OR: [{ isrc: null }, { isrc: '' }] } }),
      prisma.downloadTask.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.track.findMany({ where: { ...base, albumTitle: { not: null } }, select: { artistName: true, albumTitle: true, trackNumber: true }, take: 50000 }),
      prisma.track.groupBy({ by: ['artistName'], where: base, _count: { _all: true }, orderBy: { _count: { artistName: 'desc' } }, take: 20 }),
    ]);
    const albumGaps = computeAlbumGaps(albumRows);
    const pct = (n: number) => total > 0 ? Math.round((n / total) * 1000) / 10 : 0;
    const artistCoverage: Array<{ artist: string; tracks: number; coverage: number }> = [];
    for (const a of artists.slice(0, 10)) {
      const rows = await prisma.track.findMany({
        where: { ...base, artistName: a.artistName },
        select: { coverUrl: true, coverMediaObjectId: true, syncedLyrics: true, releaseYear: true, genre: true },
      });
      let score = 0;
      for (const r of rows) {
        score += (r.coverUrl || r.coverMediaObjectId ? 1 : 0) + (r.syncedLyrics ? 1 : 0) + (r.releaseYear ? 1 : 0) + (r.genre ? 1 : 0);
      }
      artistCoverage.push({ artist: a.artistName, tracks: rows.length, coverage: rows.length ? Math.round((score / (rows.length * 4)) * 1000) / 10 : 0 });
    }
    const tasks = Object.fromEntries(pendingTasks.map((t) => [t.status, t._count._all]));
    return {
      totalTracks: total,
      archivedTracks: archived,
      coverage: {
        archived: pct(archived), cover: pct(total - missingCover), lyrics: pct(total - missingLyrics),
        year: pct(total - missingYear), genre: pct(total - missingGenre), isrc: pct(total - missingIsrc),
      },
      missing: { cover: missingCover, lyrics: missingLyrics, year: missingYear, genre: missingGenre, isrc: missingIsrc },
      incompleteAlbums: {
        count: albumGaps.length,
        totalMissingTracks: albumGaps.reduce((s, a) => s + a.missing.length, 0),
        albums: albumGaps.slice(0, 50),
      },
      requests: { pending: tasks.PENDING ?? 0, done: tasks.DONE ?? 0, failed: tasks.FAILED ?? 0 },
      artistCoverage,
    };
  });

  /** Admin: recent song requests. */
  app.get('/api/v1/admin/archive/requests', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const q = req.query as Record<string, string | undefined>;
    const limit = Math.max(1, Math.min(Number(q.limit) || 100, 500));
    const status = (q.status || '').toUpperCase();
    const where = { source: 'REQUEST', ...(status ? { status } : {}) } as const;
    const [rows, total] = await Promise.all([
      prisma.downloadTask.findMany({ where, orderBy: { createdAt: 'desc' }, take: limit }),
      prisma.downloadTask.count({ where }),
    ]);
    return { requests: rows.map(requestDto), total };
  });
}
