import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { prisma } from './db';
import { hashPassword, verifyPassword, createSession, userFromRequest } from './auth';
import { slugify, probeStream } from './lib';

export async function registerRoutes(app: FastifyInstance) {
  // ── auth ────────────────────────────────────────────────────────────────
  app.post('/api/v1/auth/register', async (req, reply) => {
    const { email, password, displayName } = (req.body ?? {}) as Record<string, string>;
    if (!email?.includes('@') || !password || password.length < 8 || !displayName?.trim()) {
      return reply.code(400).send({ error: 'ایمیل معتبر، رمز حداقل ۸ کاراکتر و نام نمایشی لازم است.' });
    }
    const exists = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (exists) return reply.code(409).send({ error: 'این ایمیل قبلا ثبت شده.' });
    const isFirst = (await prisma.user.count()) === 0;
    const user = await prisma.user.create({
      data: {
        email: email.toLowerCase(),
        displayName: displayName.trim(),
        passwordHash: hashPassword(password),
        role: isFirst ? 'superadmin' : 'user',
      },
    });
    const { token } = await createSession(user.id);
    return { token, user: { id: user.id, email: user.email, displayName: user.displayName, role: user.role } };
  });

  app.post('/api/v1/auth/login', async (req, reply) => {
    const { email, password } = (req.body ?? {}) as Record<string, string>;
    const user = await prisma.user.findUnique({ where: { email: email?.toLowerCase() ?? '' } });
    if (!user || !verifyPassword(password ?? '', user.passwordHash)) {
      return reply.code(401).send({ error: 'ایمیل یا رمز اشتباه است.' });
    }
    const { token } = await createSession(user.id);
    return { token, user: { id: user.id, email: user.email, displayName: user.displayName, role: user.role } };
  });

  app.get('/api/v1/auth/me', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    return { user };
  });

  // ── tracks ──────────────────────────────────────────────────────────────
  app.get('/api/v1/tracks', async (req) => {
    const { q } = (req.query ?? {}) as { q?: string };
    const where = q?.trim()
      ? {
          OR: [
            { title: { contains: q.trim(), mode: 'insensitive' as const } },
            { artistName: { contains: q.trim(), mode: 'insensitive' as const } },
          ],
        }
      : {};
    const tracks = await prisma.track.findMany({
      where,
      orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
      take: 100,
      select: {
        id: true, slug: true, title: true, artistName: true, albumTitle: true,
        coverUrl: true, streamUrl: true, duration: true, qualityBitrate: true,
        source: true, sourceId: true, isFeatured: true,
      },
    });
    return { tracks };
  });

  /** Import by URL — the archive-first gate runs here: probe then store. */
  app.post('/api/v1/tracks/import-url', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !['superadmin', 'editor'].includes(user.role)) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as { title?: string; artistName?: string; streamUrl?: string; coverUrl?: string; albumTitle?: string; source?: string };
    const title = body.title?.trim();
    const artistName = body.artistName?.trim();
    const streamUrl = body.streamUrl?.trim();
    if (!title || !artistName || !streamUrl) return reply.code(400).send({ error: 'title, artistName, streamUrl لازم است.' });

    const ok = await probeStream(streamUrl);
    if (!ok) return reply.code(422).send({ error: 'استریم پروب نشد (۲xx/۲۰۶ لازم است) — ذخیره نشد.' });

    let artist = await prisma.artist.findFirst({ where: { name: artistName } });
    if (!artist) {
      try {
        artist = await prisma.artist.create({ data: { name: artistName, slug: slugify(artistName, 'artist') } });
      } catch {
        artist = await prisma.artist.findFirst({ where: { name: artistName } });
      }
    }
    if (!artist) return reply.code(500).send({ error: 'artist create failed' });

    const track = await prisma.track.upsert({
      where: { sourceId: `manual-${slugify(`${artistName}-${title}`)}` },
      update: { streamUrl, coverUrl: body.coverUrl ?? null, hasMeasuredStream: true },
      create: {
        slug: slugify(`${artistName}-${title}`, 'rjplay'),
        title, artistName, artistId: artist.id,
        coverUrl: body.coverUrl ?? null,
        streamUrl,
        qualityBitrate: 320,
        source: body.source ?? 'LOCAL',
        sourceId: `manual-${slugify(`${artistName}-${title}`)}`,
        hasMeasuredStream: true,
        albumTitle: body.albumTitle ?? null,
      },
    });
    return { track };
  });

  app.post('/api/v1/tracks/:id/plays', async (req, reply) => {
    const { id } = req.params as { id: string };
    const user = await userFromRequest(req);
    const track = await prisma.track.findUnique({ where: { id } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    await prisma.playEvent.create({ data: { trackId: id, userId: user?.id ?? null } });
    return { ok: true };
  });

  // ── likes ───────────────────────────────────────────────────────────────
  app.post('/api/v1/tracks/:id/like', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    await prisma.like.upsert({ where: { userId_trackId: { userId: user.id, trackId: id } }, update: {}, create: { userId: user.id, trackId: id } });
    return { ok: true };
  });

  app.delete('/api/v1/tracks/:id/like', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    await prisma.like.deleteMany({ where: { userId: user.id, trackId: id } });
    return { ok: true };
  });

  app.get('/api/v1/likes', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const likes = await prisma.like.findMany({ where: { userId: user.id }, include: { track: true }, orderBy: { createdAt: 'desc' } });
    return { tracks: likes.map((l) => l.track) };
  });

  // ── playlists ───────────────────────────────────────────────────────────
  app.get('/api/v1/playlists', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const playlists = await prisma.playlist.findMany({
      where: { ownerId: user.id },
      include: { items: { orderBy: { position: 'asc' }, include: { track: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return { playlists };
  });

  app.post('/api/v1/playlists', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { title, description, isPublic } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof title !== 'string' || title.trim().length < 2) return reply.code(400).send({ error: 'عنوان پلیلیست لازم است.' });
    const playlist = await prisma.playlist.create({
      data: { ownerId: user.id, title: title.trim(), description: typeof description === 'string' ? description : null, isPublic: Boolean(isPublic) },
    });
    return { playlist };
  });

  app.post('/api/v1/playlists/:id/items', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const { trackId } = (req.body ?? {}) as { trackId?: string };
    if (!trackId) return reply.code(400).send({ error: 'trackId لازم است.' });
    const playlist = await prisma.playlist.findUnique({ where: { id } });
    if (!playlist || playlist.ownerId !== user.id) return reply.code(404).send({ error: 'not found' });
    const position = await prisma.playlistItem.count({ where: { playlistId: id } });
    const item = await prisma.playlistItem.upsert({
      where: { playlistId_trackId: { playlistId: id, trackId } },
      update: {},
      create: { playlistId: id, trackId, position },
    });
    return { item };
  });

  app.delete('/api/v1/playlists/:id/items/:itemId', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id, itemId } = req.params as { id: string; itemId: string };
    const playlist = await prisma.playlist.findUnique({ where: { id } });
    if (!playlist || playlist.ownerId !== user.id) return reply.code(404).send({ error: 'not found' });
    await prisma.playlistItem.deleteMany({ where: { id: itemId, playlistId: id } });
    return { ok: true };
  });

  // ── recent (real PlayEvents) ────────────────────────────────────────────
  app.get('/api/v1/recent', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const events = await prisma.playEvent.findMany({
      where: { userId: user.id },
      orderBy: { playedAt: 'desc' },
      take: 20,
      distinct: ['trackId'],
      include: { track: true },
    });
    return { tracks: events.map((e) => e.track) };
  });
}
