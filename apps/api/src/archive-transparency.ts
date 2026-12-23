/**
 * Archive transparency + free metadata lookups (P4).
 *
 * - Public archive stats (tracks, hours, coverage)
 * - Per-track provenance (source, probe state, archived object/replicas)
 * - MusicBrainz recording lookup (+ Cover Art Archive URL)
 * - Admin apply of metadata fields onto a track
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';

export interface MusicBrainzCandidate {
  score: number; recordingId: string; title: string; artist: string; release: string | null;
  releaseId: string | null; year: number | null; isrc: string | null; coverUrl: string | null;
}

export function parseMusicBrainzSearch(data: unknown): MusicBrainzCandidate[] {
  const root = (data && typeof data === 'object' ? data : {}) as { recordings?: unknown[] };
  const rows = Array.isArray(root.recordings) ? root.recordings : [];
  const out: MusicBrainzCandidate[] = [];
  for (const raw of rows) {
    const r = raw as Record<string, unknown>;
    if (!r || typeof r.id !== 'string') continue;
    const title = String(r.title ?? '');
    const credits = Array.isArray(r['artist-credit']) ? r['artist-credit'] as Array<Record<string, unknown>> : [];
    const artist = credits.map((c) => {
      const nested = c?.['artist'] as Record<string, unknown> | undefined;
      return String(c?.name || nested?.name || '');
    }).filter(Boolean).join(', ');
    const releases = Array.isArray(r.releases) ? r.releases as Array<Record<string, unknown>> : [];
    const release = releases[0];
    const releaseId = release && typeof release.id === 'string' ? release.id : null;
    const date = release && typeof release.date === 'string' ? release.date : '';
    const yearMatch = /^(\d{4})/.exec(date);
    const isrcs = Array.isArray(r.isrcs) ? r.isrcs : [];
    out.push({
      score: Number(r.score ?? 0), recordingId: r.id, title, artist,
      release: release && typeof release.title === 'string' ? release.title : null,
      releaseId,
      year: yearMatch ? Number(yearMatch[1]) : null,
      isrc: typeof isrcs[0] === 'string' ? isrcs[0] : null,
      coverUrl: releaseId ? `https://coverartarchive.org/release/${releaseId}/front-500` : null,
    });
  }
  return out;
}

let lastMusicBrainzAt = 0;

export async function registerArchiveTransparencyRoutes(app: FastifyInstance): Promise<void> {
  /** Public archive stats. */
  app.get('/api/v1/archive/stats', async () => {
    const base = { hiddenFromPublic: false } as const;
    const [total, archived, artistsRaw, albumsRaw, genresRaw, durAgg, cover, lyrics, year, genre] = await Promise.all([
      prisma.track.count({ where: base }),
      prisma.track.count({ where: { ...base, mediaObjectId: { not: null } } }),
      prisma.track.groupBy({ by: ['artistName'], where: base }),
      prisma.track.groupBy({ by: ['albumTitle'], where: { ...base, albumTitle: { not: null } } }),
      prisma.track.groupBy({ by: ['genre'], where: { ...base, genre: { not: null } } }),
      prisma.track.aggregate({ where: base, _sum: { duration: true } }),
      prisma.track.count({ where: { ...base, OR: [{ coverMediaObjectId: { not: null } }, { coverUrl: { not: null } }] } }),
      prisma.track.count({ where: { ...base, syncedLyrics: { not: null } } }),
      prisma.track.count({ where: { ...base, releaseYear: { not: null } } }),
      prisma.track.count({ where: { ...base, genre: { not: null } } }),
    ]);
    const pct = (n: number) => total > 0 ? Math.round((n / total) * 1000) / 10 : 0;
    return {
      archive: 'Kanzhe Radio',
      updatedAt: new Date().toISOString(),
      tracks: total,
      archivedTracks: archived,
      artists: artistsRaw.length,
      albums: albumsRaw.length,
      genres: genresRaw.length,
      totalDurationSeconds: durAgg._sum.duration ?? 0,
      totalHours: Math.round(((durAgg._sum.duration ?? 0) / 3600) * 10) / 10,
      coverage: { archived: pct(archived), cover: pct(cover), lyrics: pct(lyrics), year: pct(year), genre: pct(genre) },
      policy: {
        archiveFirst: true,
        probeBeforeStore: true,
        cdnPlayback: true,
        hotStorage: '500GB Hot + CDN',
      },
    };
  });

  /** Public per-track provenance: where it came from and how it is stored. */
  app.get('/api/v1/tracks/:id/provenance', async (req, reply) => {
    const { id } = req.params as { id: string };
    const t = await prisma.track.findFirst({
      where: { id, hiddenFromPublic: false },
      select: {
        id: true, title: true, artistName: true, albumTitle: true, source: true, sourceId: true,
        sourceUrl: true, streamUrl: true, qualityBitrate: true, duration: true, releaseYear: true,
        genre: true, isrc: true, hasMeasuredStream: true, lastProbedAt: true, createdAt: true,
        mediaObjectId: true, coverMediaObjectId: true, coverUrl: true, syncedLyrics: true,
        mediaObject: { select: { sha256: true, sizeBytes: true, mimeType: true, ext: true, bitrate: true, durationMs: true, createdAt: true, replicas: { select: { backend: true, status: true, verifiedAt: true, key: true } } } },
        coverMediaObject: { select: { sha256: true, sizeBytes: true, mimeType: true, ext: true } },
      },
    });
    if (!t) return reply.code(404).send({ error: 'not found' });
    const media = t.mediaObject ? { ...t.mediaObject, sizeBytes: Number(t.mediaObject.sizeBytes) } : null;
    const coverObj = t.coverMediaObject ? { ...t.coverMediaObject, sizeBytes: Number(t.coverMediaObject.sizeBytes) } : null;
    return {
      track: { id: t.id, title: t.title, artist: t.artistName, album: t.albumTitle },
      source: { name: t.source, externalId: t.sourceId, originalUrl: t.sourceUrl, streamUrl: t.streamUrl },
      quality: { declaredBitrate: t.qualityBitrate, duration: t.duration, measured: t.hasMeasuredStream, lastProbedAt: t.lastProbedAt?.toISOString() ?? null },
      metadata: { releaseYear: t.releaseYear, genre: t.genre, isrc: t.isrc },
      archive: {
        archived: Boolean(t.mediaObjectId), media,
        cover: { archived: Boolean(t.coverMediaObjectId), object: coverObj, fallbackUrl: t.coverUrl },
        lyrics: { synced: Boolean(t.syncedLyrics), characters: t.syncedLyrics?.length ?? 0 },
      },
      timestamps: { createdAt: t.createdAt.toISOString() },
      integrity: { policy: 'probe-before-store', note: 'Archived media is content-addressed (sha256); dead links are never promoted to archive.' },
    };
  });

  /** Free MusicBrainz lookup (1 request/sec, no token). */
  app.get('/api/v1/metadata/musicbrainz', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const title = (q.title || '').trim();
    const artist = (q.artist || '').trim();
    if (!title) return reply.code(400).send({ error: 'title لازم است.' });
    const wait = Math.max(0, 1100 - (Date.now() - lastMusicBrainzAt));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastMusicBrainzAt = Date.now();
    const query = `${artist ? `artist:"${artist.replace(/"/g, '')}" AND ` : ''}recording:"${title.replace(/"/g, '')}"`;
    const url = `https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(query)}&fmt=json&limit=5`;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'KanzheRadio/1.0 ( https://kanzhe.ir )', Accept: 'application/json' }, signal: AbortSignal.timeout(9000) });
      if (!res.ok) return reply.code(502).send({ error: `musicbrainz ${res.status}` });
      const data = await res.json();
      return { query, source: 'MusicBrainz', license: 'CC0 / CC-BY-NC-SA (MusicBrainz)', candidates: parseMusicBrainzSearch(data) };
    } catch (e) {
      return reply.code(502).send({ error: 'musicbrainz lookup failed', detail: String((e as Error)?.message ?? '').slice(0, 120) });
    }
  });

  /** Admin: apply chosen metadata fields onto a track. */
  app.post('/api/v1/admin/tracks/:id/metadata', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const data: { releaseYear?: number | null; isrc?: string | null; genre?: string | null; coverUrl?: string | null } = {};
    if ('releaseYear' in body) {
      const y = Number(body.releaseYear);
      data.releaseYear = Number.isInteger(y) && y >= 1900 && y <= 2100 ? y : null;
    }
    if ('isrc' in body) data.isrc = typeof body.isrc === 'string' && body.isrc.trim() ? body.isrc.trim().slice(0, 32) : null;
    if ('genre' in body) data.genre = typeof body.genre === 'string' && body.genre.trim() ? body.genre.trim().slice(0, 80) : null;
    if ('coverUrl' in body) data.coverUrl = typeof body.coverUrl === 'string' && /^https?:\/\//.test(body.coverUrl) ? body.coverUrl.slice(0, 500) : null;
    if (Object.keys(data).length === 0) return reply.code(400).send({ error: 'هیچ فیلدی برای به‌روزرسانی نیست.' });
    const exists = await prisma.track.findUnique({ where: { id }, select: { id: true } });
    if (!exists) return reply.code(404).send({ error: 'not found' });
    const updated = await prisma.track.update({ where: { id }, data, select: { id: true, releaseYear: true, isrc: true, genre: true, coverUrl: true } });
    return { ok: true, track: updated };
  });
}
