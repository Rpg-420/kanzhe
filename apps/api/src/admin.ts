import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { prisma } from './db';
import { SOURCES, runSource, sourceHealth, persist } from './sourcer';
import { slugify, probeStream, why } from './lib';
import { buildTrackSearchText } from './lib/search-core';
import { streamLocalFile } from './lib/media-file';
import { fetchDeezerChart, searchItunesPodcasts, type DiscoveredItem } from './discover';
import { backoffFor } from './downloads';
import { auditFromReq } from './audit';
import { requirePermission } from './acl';

const QUARANTINE_DIR = path.resolve(process.cwd(), '.quarantine');
const QUARANTINE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Local imports are only ever read from one operator-configured root. The old
 * route accepted any server path (`dir: "/"`), which turned an ingest permission
 * into arbitrary filesystem read access; resolve + containment keeps it a
 * library import, not a file browser.
 */
const IMPORT_ROOT = path.resolve(process.env.JAMIO_IMPORT_DIR ?? path.join(process.cwd(), 'imports'));
/** A single audio file larger than this is almost certainly not a track. */
const MAX_IMPORT_FILE_BYTES = 500 * 1024 * 1024;
/** Covers live in the DB as data URLs; a huge embedded image would bloat a row. */
const MAX_COVER_BYTES = 512 * 1024;
const MAX_IMPORT_FILES = 500;

function resolveImportDir(raw: string): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const resolved = path.resolve(IMPORT_ROOT, raw);
  if (resolved !== IMPORT_ROOT && !resolved.startsWith(IMPORT_ROOT + path.sep)) return null;
  try {
    if (!fs.statSync(resolved).isDirectory()) return null;
  } catch {
    return null;
  }
  return resolved;
}

/** Resolve a quarantine file, refusing ids that could escape the directory. */
function quarantineFile(id: string): string | null {
  if (!QUARANTINE_ID.test(id)) return null;
  const file = path.resolve(QUARANTINE_DIR, `${id}.json`);
  return file.startsWith(QUARANTINE_DIR + path.sep) ? file : null;
}

export async function registerAdminRoutes(app: FastifyInstance) {
  /** SourcesHealth — live ledgers, not simulated rows. */
  app.get('/api/v1/admin/sources', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const health = await sourceHealth();
    const configs = await prisma.sourceConfig.findMany();
    const defs = SOURCES.map((s) => {
      const h = health.find((x) => x.source === s.key);
      return {
        key: s.key,
        label: s.label,
        strategy: s.strategy,
        enabled: configs.find((c) => c.key === s.key)?.enabled ?? true,
        lastRunAt: h?._max.createdAt ?? null,
        totalItems: h?._sum.itemsCount ?? 0,
        runs: h?._count ?? 0,
      };
    });
    const recentJobs = await prisma.ingestJob.findMany({ orderBy: { createdAt: 'desc' }, take: 20 });
    return { sources: defs, recentJobs };
  });

  app.post('/api/v1/admin/sources/:key/run', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { key } = req.params as { key: string };
    try {
      const res = await runSource(key, 15);
      await auditFromReq(req, 'source.run', { type: 'source', id: key }, undefined, { saved: res.saved, seen: res.seen });
      return { ok: true, ...res };
    } catch (err) {
      console.warn('[admin] source run failed:', err);
      return reply.code(500).send({ error: why(err) });
    }
  });

  app.get('/api/v1/admin/users', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'read');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const users = await prisma.user.findMany({
      select: { id: true, email: true, displayName: true, role: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    const [followersByUser, followingByUser] = await Promise.all([
      prisma.userFollow.groupBy({ by: ['followingId'], _count: true }),
      prisma.userFollow.groupBy({ by: ['followerId'], _count: true }),
    ]);
    const followersMap = new Map(followersByUser.map((r) => [r.followingId, r._count]));
    const followingMap = new Map(followingByUser.map((r) => [r.followerId, r._count]));
    const withSocial = users.map((u) => ({
      ...u,
      followers: followersMap.get(u.id) ?? 0,
      following: followingMap.get(u.id) ?? 0,
    }));
    return { users: withSocial };
  });

  /** Roles a superadmin may assign; `bot`/`viewer` are not login roles. */
  const ASSIGNABLE_ROLES = ['user', 'moderator', 'editor', 'superadmin'] as const;

  app.patch('/api/v1/admin/users/:id', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const { role } = (req.body ?? {}) as { role?: unknown };
    if (typeof role !== 'string' || !ASSIGNABLE_ROLES.includes(role as (typeof ASSIGNABLE_ROLES)[number])) {
      return reply.code(400).send({ error: 'نقش معتبر نیست.' });
    }
    // A self-demotion locks the operator out of the panel with no recovery path.
    if (id === admin.id) return reply.code(400).send({ error: 'نقش خودت را نمی‌توانی عوض کنی.' });
    const target = await prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, displayName: true, role: true },
    });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    if (target.role === role) return { user: target, unchanged: true };
    if (target.role === 'superadmin' && role !== 'superadmin') {
      const supers = await prisma.user.count({ where: { role: 'superadmin' } });
      if (supers <= 1) return reply.code(400).send({ error: 'آخرین سوپرادمین را نمی‌توان تنزل داد.' });
    }
    const user = await prisma.user.update({
      where: { id },
      data: { role },
      select: { id: true, email: true, displayName: true, role: true },
    });
    await auditFromReq(req, 'user.role', { type: 'user', id }, { role: target.role }, { role });
    return { user };
  });

  /** Force-logout — revoke every session for a user (support / stolen device). */
  app.post('/api/v1/admin/users/:id/force-logout', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    if (id === admin.id) return reply.code(400).send({ error: 'برای خروج خودت از دکمهٔ خروج استفاده کن.' });
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true, displayName: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    const revoked = await prisma.session.deleteMany({ where: { userId: id } });
    await auditFromReq(req, 'user.force-logout', { type: 'user', id }, undefined, { revoked: revoked.count });
    return { ok: true, revoked: revoked.count };
  });

  /** Local folder import — reads real ID3 tags via music-metadata, streams via /media. */
  app.post('/api/v1/admin/import-dir', async (req, reply) => {
    const admin = await requirePermission(req, 'ingest', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { dir } = (req.body ?? {}) as { dir?: string };
    const root = resolveImportDir(dir ?? '');
    if (!root) {
      return reply.code(400).send({
        error: `پوشه معتبر نیست — فقط داخل ${path.relative(process.cwd(), IMPORT_ROOT) || IMPORT_ROOT} مجاز است.`,
      });
    }

    let entries: string[];
    try {
      entries = await fs.promises.readdir(root);
    } catch {
      return reply.code(400).send({ error: 'پوشه خوانده نشد.' });
    }
    const files = entries
      .filter((f) => f.toLowerCase().endsWith('.mp3'))
      .slice(0, MAX_IMPORT_FILES);
    let saved = 0;
    for (const file of files) {
      const full = path.join(root, path.basename(file));
      let tags: { title?: string; artist?: string; album?: string; duration?: number; picture?: { data: Buffer; format: string } } = {};
      try {
        const stat = await fs.promises.stat(full);
        if (!stat.isFile() || stat.size > MAX_IMPORT_FILE_BYTES) continue;
        const mm = await import('music-metadata');
        const parsed = await mm.parseFile(full, { duration: true });
        const picture = parsed.common.picture?.[0];
        tags = {
          title: parsed.common.title,
          artist: parsed.common.artist,
          album: parsed.common.album,
          duration: parsed.format.duration ? Math.round(parsed.format.duration) : undefined,
          picture: picture && picture.data.length <= MAX_COVER_BYTES ? { data: picture.data as Buffer, format: picture.format } : undefined,
        };
      } catch { /* tagless file — fall back to filename */ }
      const base = file.replace(/\.mp3$/i, '');
      const dash = base.indexOf(' - ');
      const artist = tags.artist?.trim() || (dash > 0 ? base.slice(0, dash).replace(/[-_]+/g, ' ').trim() : 'Unknown Artist');
      const title = tags.title?.trim() || (dash > 0 ? base.slice(dash + 3).replace(/[-_]+/g, ' ').trim() : base.replace(/[-_]+/g, ' ').trim());
      if (title.length < 2) continue;

      let a = await prisma.artist.findFirst({ where: { name: artist } });
      if (!a) {
        try { a = await prisma.artist.create({ data: { name: artist, slug: slugify(artist, 'artist') } }); }
        catch { a = await prisma.artist.findFirst({ where: { name: artist } }); }
      }
      if (!a) continue;
      const slug = slugify(`${artist}-${title}`, 'local');
      const cover = tags.picture ? `data:${tags.picture.format};base64,${tags.picture.data.toString('base64')}` : undefined;
      const searchText = buildTrackSearchText(title, artist);
      await prisma.track.upsert({
        where: { slug },
        update: { streamUrl: `/api/v1/media/${slug}`, sourceUrl: full, duration: tags.duration ?? 0, hasMeasuredStream: true, searchText },
        create: {
          slug,
          title,
          artistName: artist,
          artistId: a.id,
          albumTitle: tags.album ?? null,
          coverUrl: cover ?? '/jamio-logo.png',
          streamUrl: `/api/v1/media/${slug}`,
          source: 'LOCAL_FILE',
          qualityBitrate: 320,
          sourceId: `local-${slug}`,
          sourceUrl: full,
          duration: tags.duration ?? 0,
          hasMeasuredStream: true,
          searchText,
        },
      });
      saved += 1;
    }
    await prisma.ingestJob.create({ data: { source: 'local-import', status: 'COMPLETED', itemsCount: saved, message: `dir=${path.relative(IMPORT_ROOT, root) || '.'} files=${files.length}` } });
    await auditFromReq(req, 'track.import-dir', { type: 'dir', id: path.relative(IMPORT_ROOT, root) || '.' }, undefined, { files: files.length, saved });
    return { saved, seen: files.length };
  });

  /** Static media streaming with Range support (local files). */
  app.get('/api/v1/media/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const track = await prisma.track.findUnique({ where: { slug } });
    if (!track || !track.streamUrl.startsWith('/api/v1/media/')) return reply.code(404).send({ error: 'not found' });
    return streamLocalFile(reply, track.sourceUrl ?? '', req.headers.range);
  });

  /** Lyrics — LRCLIB (open API); cached into the track row after first fetch. */
  app.get('/api/v1/tracks/:id/lyrics', async (req, reply) => {
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({ where: { id } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    if (track.syncedLyrics) return { syncedLyrics: track.syncedLyrics, cached: true };

    try {
      const url = new URL('https://lrclib.net/api/get');
      url.searchParams.set('track_name', track.title);
      url.searchParams.set('artist_name', track.artistName);
      const res = await fetch(url, { headers: { 'User-Agent': 'JamioMusic/0.1 (https://github.com/)' }, signal: AbortSignal.timeout(12000) });
      if (!res.ok) return { syncedLyrics: null, found: false };
      const data = (await res.json()) as { syncedLyrics?: string | null; plainLyrics?: string | null };
      const synced = data.syncedLyrics ?? data.plainLyrics ?? null;
      if (synced) await prisma.track.update({ where: { id }, data: { syncedLyrics: synced } });
      return { syncedLyrics: synced, found: Boolean(synced) };
    } catch (err: any) {
      return reply.code(502).send({ error: `lrclib failed: ${err?.message}` });
    }
  });

  /** Admin: fix mangled rows (e.g. a write that arrived with broken encoding). */
  app.post('/api/v1/admin/tracks/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const existing = await prisma.track.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'not found' });
    const { title, artistName, coverUrl, streamUrl, isFeatured } = (req.body ?? {}) as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    if (typeof title === 'string' && title.trim()) data.title = title.trim();
    if (typeof artistName === 'string' && artistName.trim()) data.artistName = artistName.trim();
    if (typeof coverUrl === 'string' && coverUrl.startsWith('http')) data.coverUrl = coverUrl;
    if (typeof streamUrl === 'string') {
      if (!streamUrl.startsWith('/api/v1/media/') && !(await probeStream(streamUrl))) {
        return reply.code(422).send({ error: 'استریم جدید پروب نشد — ذخیره نشد.' });
      }
      data.streamUrl = streamUrl;
    }
    if (typeof isFeatured === 'boolean') data.isFeatured = isFeatured;
    // Keep the search corpus in step when the identity fields change.
    if (data.title !== undefined || data.artistName !== undefined) {
      data.searchText = buildTrackSearchText(
        (data.title as string) ?? existing.title,
        (data.artistName as string) ?? existing.artistName,
      );
    }
    const track = await prisma.track.update({ where: { id }, data });
    await auditFromReq(req, 'track.update', { type: 'track', id }, existing, track);
    return { track };
  });

  /**
   * Delete → restorable quarantine (ADMIN.md: nothing hard-deleted by accident).
   * The full row is written to `.quarantine/<id>.json` first, then removed.
   */
  app.post('/api/v1/admin/tracks/:id/delete', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({ where: { id } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    const file = quarantineFile(id);
    if (!file) return reply.code(400).send({ error: 'invalid id' });
    fs.mkdirSync(QUARANTINE_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...track, _quarantinedAt: new Date().toISOString() }, null, 2));
    await prisma.track.delete({ where: { id } });
    await auditFromReq(req, 'track.delete', { type: 'track', id }, track, undefined);
    return { ok: true, quarantined: true };
  });

  /** Quarantine listing — gated by the `tracks` ACL module. */
  app.get('/api/v1/admin/quarantine', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    if (!fs.existsSync(QUARANTINE_DIR)) return { items: [] };
    const items = fs.readdirSync(QUARANTINE_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        try {
          const t = JSON.parse(fs.readFileSync(path.join(QUARANTINE_DIR, f), 'utf8')) as Record<string, unknown>;
          return { id: t.id as string, title: t.title as string, artistName: t.artistName as string, quarantinedAt: t._quarantinedAt as string };
        } catch { return null; }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return { items };
  });

  app.post('/api/v1/admin/quarantine/:id/restore', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const file = quarantineFile(id);
    if (!file) return reply.code(400).send({ error: 'invalid id' });
    if (!fs.existsSync(file)) return reply.code(404).send({ error: 'not found' });
    const t = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, any>;
    let artistId: string | null = (t.artistId as string) ?? null;
    if (artistId) {
      const a = await prisma.artist.findUnique({ where: { id: artistId } });
      if (!a) artistId = null;
    }
    try {
      await prisma.track.create({
        data: {
          id: t.id, slug: t.slug, title: t.title, artistName: t.artistName, artistId,
          albumTitle: t.albumTitle ?? null, coverUrl: t.coverUrl ?? null, streamUrl: t.streamUrl,
          duration: t.duration ?? 0, qualityBitrate: t.qualityBitrate ?? 320, source: t.source ?? 'LOCAL',
          sourceId: t.sourceId ?? null, sourceUrl: t.sourceUrl ?? null,
          hasMeasuredStream: Boolean(t.hasMeasuredStream), syncedLyrics: t.syncedLyrics ?? null,
          searchText: t.searchText ?? buildTrackSearchText(t.title, t.artistName),
          isFeatured: Boolean(t.isFeatured),
        },
      });
    } catch (err) {
      return reply.code(409).send({ error: why(err) || 'restore failed' });
    }
    fs.unlinkSync(file);
    await auditFromReq(req, 'track.restore', { type: 'track', id: t.id }, undefined, { title: t.title, artistName: t.artistName });
    return { ok: true };
  });

  // ── Download pipeline: discovery → real file ─────────────────────────────
  app.get('/api/v1/admin/downloads', async (req, reply) => {
    if (!(await requirePermission(req, 'downloads', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const tasks = await prisma.downloadTask.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    return { tasks };
  });

  /** Pull discovery items (Deezer charts or iTunes podcasts) into the task queue. */
  app.post('/api/v1/admin/downloads/discover', async (req, reply) => {
    if (!(await requirePermission(req, 'downloads', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { kind, q, limit } = (req.body ?? {}) as { kind?: string; q?: string; limit?: number };
    let items: DiscoveredItem[] = [];
    try {
      if (kind === 'podcasts') {
        if (!q?.trim()) return reply.code(400).send({ error: 'برای پادکست، پارامتر q لازم است' });
        items = await searchItunesPodcasts(q.trim(), limit ?? 20);
      } else {
        items = await fetchDeezerChart(limit ?? 30);
      }
    } catch (err) {
      return reply.code(502).send({ error: 'کشف انجام نشد', detail: (err as Error)?.message });
    }
    const created = await prisma.downloadTask.createMany({
      data: items.map((i) => ({
        title: i.title, artist: i.artist, kind: i.kind, source: i.source, externalId: i.externalId, coverUrl: i.coverUrl ?? null,
      })),
      skipDuplicates: true,
    });
    await auditFromReq(req, 'download.discover', { type: 'discovery', id: kind ?? 'chart' }, undefined, { discovered: items.length, created: created.count });
    return { discovered: items.length, created: created.count };
  });

  /** Attach a real stream to a task — probed before anything is stored. */
  app.post('/api/v1/admin/downloads/:id/attach', async (req, reply) => {
    if (!(await requirePermission(req, 'downloads', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const { streamUrl } = (req.body ?? {}) as { streamUrl?: string };
    const task = await prisma.downloadTask.findUnique({ where: { id } });
    if (!task) return reply.code(404).send({ error: 'not found' });
    if (!streamUrl || !streamUrl.startsWith('http')) return reply.code(400).send({ error: 'streamUrl معتبر (http) لازم است' });

    const source = task.source === 'ITUNES' ? 'PODCAST' : 'DEEZER';
    const ok = await persist({
      title: task.title,
      artist: task.artist,
      streamUrl,
      source,
      coverUrl: task.coverUrl ?? undefined,
      sourceUrl: task.source === 'ITUNES' && task.externalId ? `https://podcasts.apple.com/podcast/id${task.externalId}` : undefined,
      sourceId: `${task.source.toLowerCase()}-${task.externalId ?? id}`,
    });
    if (!ok) {
      const attempts = task.attempts + 1;
      await prisma.downloadTask.update({
        where: { id },
        data: {
          status: 'FAILED',
          streamUrl,
          error: 'پروب استریم رد شد',
          attempts,
          nextAttemptAt: backoffFor(attempts),
          sourceTried: Array.from(new Set([...task.sourceTried, source])),
        },
      });
      return reply.code(422).send({ error: 'استریم پروب نشد — چیزی ذخیره نشد' });
    }
    const track = await prisma.track.findFirst({ where: { streamUrl } });
    await prisma.downloadTask.update({ where: { id }, data: { status: 'DONE', streamUrl, trackId: track?.id ?? null, error: null, fulfilledAt: new Date() } });
    await auditFromReq(req, 'download.attach', { type: 'download', id }, undefined, { streamUrl, trackId: track?.id ?? null });
    return { ok: true, trackId: track?.id ?? null };
  });

  app.delete('/api/v1/admin/downloads/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'downloads', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    await prisma.downloadTask.deleteMany({ where: { id } });
    await auditFromReq(req, 'download.delete', { type: 'download', id });
    return { ok: true };
  });

  // ── Source registry: enable/disable without touching code ────────────────
  app.get('/api/v1/admin/source-config', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { configs: await prisma.sourceConfig.findMany() };
  });

  app.post('/api/v1/admin/source-config/:key', async (req, reply) => {
    if (!(await requirePermission(req, 'sources', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { key } = req.params as { key: string };
    if (!SOURCES.some((s) => s.key === key)) return reply.code(404).send({ error: 'unknown source' });
    const { enabled } = (req.body ?? {}) as { enabled?: boolean };
    const config = await prisma.sourceConfig.upsert({
      where: { key },
      update: { enabled: Boolean(enabled) },
      create: { key, enabled: Boolean(enabled) },
    });
    await auditFromReq(req, 'source.toggle', { type: 'source', id: key }, undefined, { enabled: config.enabled });
    return { config };
  });
}


