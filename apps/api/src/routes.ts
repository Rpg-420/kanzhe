import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import crypto from 'node:crypto';
import { prisma } from './db';
import { hashPassword, verifyPassword, createSession, userFromRequest, bearerToken, revokeSession } from './auth';
import { slugify, probeStream } from './lib';
import { normalizeFa, latinToPersian, skeleton, buildTrackSearchText } from './lib/search-core';
import { SOURCES, recordVariant } from './sourcer';
import { getConfigFlag } from './config';
import { canEditPlaylist, canManagePlaylist, isMemberRole, playlistRole } from './playlist-access';

export async function registerRoutes(app: FastifyInstance) {
  // ── source registry (public) ─────────────────────────────────────────────
  /** Discoverable list of the pluggable source plugins this server ships. */
  app.get('/api/v1/sources', async () => ({
    sources: SOURCES.map((s) => ({ key: s.key, label: s.label, baseUrl: s.baseUrl, strategy: s.strategy })),
  }));

  // ── auth ────────────────────────────────────────────────────────────────
  app.post('/api/v1/auth/register', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['email', 'password', 'displayName'],
        properties: {
          email: { type: 'string', minLength: 3, maxLength: 320 },
          password: { type: 'string', minLength: 8, maxLength: 1024 },
          displayName: { type: 'string', minLength: 1, maxLength: 80 },
        },
      },
    },
  }, async (req, reply) => {
    if (!(await getConfigFlag('registrationEnabled', true))) {
      return reply.code(403).send({ error: 'ثبتنام در حال حاضر غیرفعال است.' });
    }
    const { email, password, displayName } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof email !== 'string' || !email.includes('@') || typeof password !== 'string' || password.length < 8 || typeof displayName !== 'string' || !displayName.trim()) {
      return reply.code(400).send({ error: 'ایمیل معتبر، رمز حداقل ۸ کاراکتر و نام نمایشی لازم است.' });
    }
    const normalizedEmail = email.toLowerCase();
    const exists = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (exists) return reply.code(409).send({ error: 'این ایمیل قبلا ثبت شده.' });
    // ADMIN_BOOTSTRAP_EMAIL pins the owner account. Falling back to "first
    // registrant wins" keeps a local `docker compose up` usable, but on a public
    // host it hands superadmin to whoever finds the server first — warn loudly.
    const bootstrapEmail = process.env.ADMIN_BOOTSTRAP_EMAIL?.trim().toLowerCase();
    const isFirst = (await prisma.user.count()) === 0;
    const role = bootstrapEmail ? (normalizedEmail === bootstrapEmail ? 'superadmin' : 'user') : isFirst ? 'superadmin' : 'user';
    if (!bootstrapEmail && isFirst) {
      console.warn('[auth] ADMIN_BOOTSTRAP_EMAIL is not set — the first registered account became superadmin.');
    }

    const user = await prisma.user.create({
      data: {
        email: normalizedEmail,
        displayName: displayName.trim(),
        passwordHash: await hashPassword(password),
        role,
      },
    });
    const { token } = await createSession(user.id);
    return { token, user: { id: user.id, email: user.email, displayName: user.displayName, role: user.role } };
  });

  app.post('/api/v1/auth/login', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', minLength: 3, maxLength: 320 },
          password: { type: 'string', minLength: 1, maxLength: 1024 },
        },
      },
    },
  }, async (req, reply) => {
    const { email, password } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof email !== 'string' || typeof password !== 'string') {
      return reply.code(400).send({ error: 'ایمیل و رمز لازم است.' });
    }
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      return reply.code(401).send({ error: 'ایمیل یا رمز اشتباه است.' });
    }
    const { token } = await createSession(user.id);
    return { token, user: { id: user.id, email: user.email, displayName: user.displayName, role: user.role } };
  });

  /** Revoke the bearer session that made this request. */
  app.post('/api/v1/auth/logout', async (req, reply) => {
    const token = bearerToken(req.headers);
    if (!token) return reply.code(401).send({ error: 'unauthenticated' });
    await revokeSession(token);
    return { ok: true };
  });

  app.get('/api/v1/auth/me', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    return { user };
  });

  // ── tracks ──────────────────────────────────────────────────────────────
  app.get('/api/v1/tracks', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          q: { type: 'string', maxLength: 200 },
          ids: { type: 'string', maxLength: 4000 },
          limit: { type: 'integer', minimum: 1, maximum: 200 },
          offset: { type: 'integer', minimum: 0 },
        },
      },
    },
  }, async (req, reply) => {
    const { q, ids, limit, offset } = (req.query ?? {}) as { q?: string; ids?: string; limit?: string | number; offset?: string | number };
    const take = Math.min(Math.max(Number(limit) || 100, 1), 200);
    const skip = Math.max(Number(offset) || 0, 0);
    const select = {
      id: true, slug: true, title: true, artistName: true, albumTitle: true,
      coverUrl: true, streamUrl: true, duration: true, qualityBitrate: true,
      source: true, sourceId: true, isFeatured: true, artistId: true,
    } as const;

    // Queue hydration: DeviceSync stores only track ids, so the player asks for
    // exactly those rows and relies on the response order to rebuild its queue.
    const wanted = ids ? [...new Set(ids.split(',').map((id) => id.trim()).filter(Boolean))] : [];
    if (wanted.length > 0) {
      if (wanted.length > 100) return reply.code(400).send({ error: 'حداکثر ۱۰۰ شناسه در هر درخواست.' });
      const rows = await prisma.track.findMany({ where: { id: { in: wanted } }, select });
      const byId = new Map(rows.map((row) => [row.id, row]));
      return { tracks: wanted.map((id) => byId.get(id)).filter((row) => row !== undefined) };
    }

    const raw = q?.trim();
    if (!raw) {
      const tracks = await prisma.track.findMany({
        select, orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }], take, skip,
      });
      return { tracks };
    }

    // Persian skeleton search (came from the jamio platform): the folded query and
    // its consonant skeleton match the precomputed, trigram-indexed `searchText`
    // column — matching happens in Postgres, not by walking the whole table.
    const qNorm = normalizeFa(raw);
    const qSkel = skeleton(raw);
    const qLatin = skeleton(latinToPersian(raw));
    const or: Prisma.TrackWhereInput[] = [
      { searchText: { contains: qNorm } },
      { title: { contains: raw, mode: 'insensitive' } },
      { artistName: { contains: raw, mode: 'insensitive' } },
    ];
    if (qSkel.length >= 3) or.push({ searchText: { contains: qSkel } });
    if (qLatin.length >= 3 && qLatin !== qSkel) or.push({ searchText: { contains: qLatin } });

    const tracks = await prisma.track.findMany({
      where: { OR: or },
      select,
      orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
      take: Math.min(take, 200),
      skip,
    });
    return { tracks };
  });

  /** One track — the detail page and share links resolve here. */
  app.get('/api/v1/tracks/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({
      where: { id },
      include: { artist: { select: { id: true, name: true, slug: true, avatarUrl: true } } },
    });
    if (!track) return reply.code(404).send({ error: 'not found' });
    return { track };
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
      update: { streamUrl, coverUrl: body.coverUrl ?? null, hasMeasuredStream: true, searchText: buildTrackSearchText(title, artistName) },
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
        searchText: buildTrackSearchText(title, artistName),
      },
    });
    await recordVariant(track.id, streamUrl, track.qualityBitrate, body.source ?? 'LOCAL').catch(() => null);
    return { track };
  });

  app.post('/api/v1/tracks/:id/plays', {
    // Play events are public (a guest listen is real), but an unthrottled
    // endpoint is a one-line analytics-poisoning tool.
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const user = await userFromRequest(req);
    const track = await prisma.track.findUnique({ where: { id }, select: { id: true } });
    if (!track) return reply.code(404).send({ error: 'not found' });
    // Family profiles: a play may also be attributed to a profile, when the
    // caller names one it owns. The global PlayEvent keeps analytics whole.
    const profileId = ((req.body ?? {}) as Record<string, unknown>).profileId;
    const ownedProfile = user && typeof profileId === 'string' && profileId
      ? await prisma.profile.findFirst({ where: { id: profileId, userId: user.id }, select: { id: true } })
      : null;
    await prisma.$transaction(async (tx) => {
      await tx.playEvent.create({ data: { trackId: id, userId: user?.id ?? null } });
      if (ownedProfile) await tx.profilePlay.create({ data: { profileId: ownedProfile.id, trackId: id } });
    });
    return { ok: true };
  });

  // ── platform rails (measured only: counts from real tables) ──────────────
  app.get('/api/v1/rails', async (req, reply) => {
    const user = await userFromRequest(req);

    // Weekly top: real play events in the last 7 days
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    const topRows = await prisma.playEvent.groupBy({
      by: ['trackId'],
      where: { playedAt: { gte: weekAgo } },
      _count: true,
      orderBy: { _count: { trackId: 'desc' } },
      take: 10,
    });
    const topIds = topRows.map((r) => r.trackId);
    const weeklyRows = topIds.length ? await prisma.track.findMany({ where: { id: { in: topIds } } }) : [];
    // `findMany({ in })` does not preserve the groupBy ranking; rebuild it so
    // "weekly top" is actually ordered by plays.
    const weeklyById = new Map(weeklyRows.map((row) => [row.id, row]));
    const weeklyTracks = topIds.flatMap((id) => {
      const row = weeklyById.get(id);
      return row ? [row] : [];
    });

    // Personal daily mix: artists from recent plays whose other tracks we host
    let dailyMix: typeof weeklyTracks = [];
    if (user) {
      const recent = await prisma.playEvent.findMany({
        where: { userId: user.id },
        orderBy: { playedAt: 'desc' },
        take: 30,
        include: { track: { select: { artistName: true } } },
      });
      const artists = [...new Set(recent.map((e) => e.track.artistName))].slice(0, 5);
      if (artists.length) {
        dailyMix = await prisma.track.findMany({
          where: { artistName: { in: artists }, NOT: { id: { in: recent.map((e) => e.trackId) } } },
          take: 12,
        });
      }
    }

    // Featured (admin/curator flag) as a third rail
    const featured = await prisma.track.findMany({ where: { isFeatured: true }, take: 12 });

    return {
      weeklyTop: weeklyTracks,
      dailyMix,
      featured,
      meta: { weeklyTopMeasured: topIds.length > 0 },
    };
  });

  app.get('/api/v1/artists/by-slug/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const artist = await prisma.artist.findFirst({
      where: { OR: [{ slug }, { name: { equals: decodeURIComponent(slug), mode: 'insensitive' } }] },
      include: { tracks: { orderBy: { createdAt: 'desc' }, take: 60 } },
    });
    if (!artist) return reply.code(404).send({ error: 'not found' });
    return {
      artist: { id: artist.id, name: artist.name, slug: artist.slug, avatarUrl: artist.avatarUrl },
      tracks: artist.tracks,
    };
  });

  app.get('/api/v1/artists/by-id/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const artist = await prisma.artist.findUnique({
      where: { id },
      include: { tracks: { orderBy: { createdAt: 'desc' }, take: 60 } },
    });
    if (!artist) return reply.code(404).send({ error: 'not found' });
    return {
      artist: { id: artist.id, name: artist.name, slug: artist.slug, avatarUrl: artist.avatarUrl },
      tracks: artist.tracks,
    };
  });

  // ── likes ───────────────────────────────────────────────────────────────
  app.post('/api/v1/tracks/:id/like', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    // Without this check the insert violates the FK and Fastify answers 500.
    const track = await prisma.track.findUnique({ where: { id }, select: { id: true } });
    if (!track) return reply.code(404).send({ error: 'track not found' });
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
      where: { OR: [{ ownerId: user.id }, { members: { some: { userId: user.id } } }] },
      include: {
        items: { orderBy: { position: 'asc' }, include: { track: true } },
        members: { include: { user: { select: { id: true, displayName: true } } } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    // Invite codes are an owner-only secret; collaborators still need the list.
    return {
      playlists: playlists.map((playlist) => {
        const role = playlistRole(playlist.ownerId, user.id, playlist.members.find((m) => m.userId === user.id));
        const { inviteCode, inviteRole, ...rest } = playlist;
        return { ...rest, role, ...(role === 'owner' ? { inviteCode, inviteRole } : {}) };
      }),
    };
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

  /** Public curated playlists — auto-generated tops + any public list (no auth). */
  app.get('/api/v1/playlists/discover', async () => {
    const playlists = await prisma.playlist.findMany({
      where: { isPublic: true, items: { some: {} } },
      include: { items: { orderBy: { position: 'asc' }, include: { track: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    });
    return { playlists };
  });

  /** Resolve a playlist plus the caller's role; null when the playlist is gone. */
  async function playlistWithRole(id: string, userId: string | null) {
    const playlist = await prisma.playlist.findUnique({
      where: { id },
      include: {
        owner: { select: { id: true, displayName: true } },
        items: { orderBy: { position: 'asc' }, include: { track: true } },
        members: { include: { user: { select: { id: true, displayName: true } } } },
      },
    });
    if (!playlist) return null;
    const membership = userId ? playlist.members.find((member) => member.userId === userId) : undefined;
    return { playlist, role: playlistRole(playlist.ownerId, userId, membership) };
  }

  /** One playlist: public lists are readable, private ones need a role. */
  app.get('/api/v1/playlists/:id', async (req, reply) => {
    const viewer = await userFromRequest(req);
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, viewer?.id ?? null);
    if (!found) return reply.code(404).send({ error: 'not found' });
    const { playlist, role } = found;
    if (!playlist.isPublic && !role) return reply.code(404).send({ error: 'not found' });
    const { inviteCode, inviteRole, ...rest } = playlist;
    return {
      playlist: {
        ...rest,
        role,
        canEdit: canEditPlaylist(role),
        canManage: canManagePlaylist(role),
        ...(role === 'owner' ? { inviteCode, inviteRole } : {}),
      },
    };
  });

  /** Owner edits metadata (collaborators cannot rename or publish). */
  app.patch('/api/v1/playlists/:id', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند پلی‌لیست را تغییر دهد.' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const data: { title?: string; description?: string | null; isPublic?: boolean } = {};
    if (typeof body.title === 'string') {
      if (body.title.trim().length < 2) return reply.code(400).send({ error: 'عنوان پلی‌لیست خیلی کوتاه است.' });
      data.title = body.title.trim().slice(0, 80);
    }
    if (typeof body.description === 'string' || body.description === null) {
      data.description = typeof body.description === 'string' ? body.description.trim().slice(0, 500) || null : null;
    }
    if (typeof body.isPublic === 'boolean') data.isPublic = body.isPublic;
    const playlist = await prisma.playlist.update({ where: { id }, data });
    return { playlist };
  });

  app.delete('/api/v1/playlists/:id', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند پلی‌لیست را حذف کند.' });
    await prisma.playlist.delete({ where: { id } });
    return { ok: true };
  });

  /** Owner adds a collaborator by the email of an existing account. */
  app.post('/api/v1/playlists/:id/members', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند همکار اضافه کند.' });
    const body = (req.body ?? {}) as { email?: unknown; role?: unknown };
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email) return reply.code(400).send({ error: 'ایمیل همکار لازم است.' });
    const target = await prisma.user.findUnique({ where: { email }, select: { id: true, displayName: true } });
    if (!target) return reply.code(404).send({ error: 'کاربری با این ایمیل پیدا نشد.' });
    if (target.id === found.playlist.ownerId) return reply.code(400).send({ error: 'سازنده از قبل مالک پلی‌لیست است.' });
    const role = isMemberRole(body.role) ? body.role : 'editor';
    const member = await prisma.playlistMember.upsert({
      where: { playlistId_userId: { playlistId: id, userId: target.id } },
      update: { role },
      create: { playlistId: id, userId: target.id, role },
    });
    return { member: { ...member, user: target } };
  });

  /** Owner changes a collaborator's role. */
  app.patch('/api/v1/playlists/:id/members/:userId', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id, userId } = req.params as { id: string; userId: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند نقش‌ها را تغییر دهد.' });
    const body = (req.body ?? {}) as { role?: unknown };
    if (!isMemberRole(body.role)) return reply.code(400).send({ error: 'نقش باید editor یا viewer باشد.' });
    const result = await prisma.playlistMember.updateMany({ where: { playlistId: id, userId }, data: { role: body.role } });
    if (result.count === 0) return reply.code(404).send({ error: 'همکار پیدا نشد.' });
    return { ok: true, role: body.role };
  });

  /** Owner removes a collaborator; a collaborator can remove themselves. */
  app.delete('/api/v1/playlists/:id/members/:userId', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id, userId } = req.params as { id: string; userId: string };
    if (userId !== user.id) {
      const found = await playlistWithRole(id, user.id);
      if (!found) return reply.code(404).send({ error: 'not found' });
      if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند همکار را حذف کند.' });
    }
    await prisma.playlistMember.deleteMany({ where: { playlistId: id, userId } });
    return { ok: true };
  });

  /** Create or rotate the join code (owner only). */
  app.post('/api/v1/playlists/:id/invite', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند لینک دعوت بسازد.' });
    const body = (req.body ?? {}) as { role?: unknown };
    const role = isMemberRole(body.role) ? body.role : 'editor';
    // 5 bytes -> 10 hex chars; a collision just retries.
    let inviteCode: string | null = null;
    for (let attempt = 0; attempt < 5 && !inviteCode; attempt += 1) {
      const candidate = crypto.randomBytes(5).toString('hex');
      const taken = await prisma.playlist.findUnique({ where: { inviteCode: candidate }, select: { id: true } });
      if (!taken) inviteCode = candidate;
    }
    if (!inviteCode) return reply.code(503).send({ error: 'ساخت کد دعوت ممکن نشد.' });
    await prisma.playlist.update({ where: { id }, data: { inviteCode, inviteRole: role } });
    return { inviteCode, inviteRole: role };
  });

  app.delete('/api/v1/playlists/:id/invite', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!canManagePlaylist(found.role)) return reply.code(403).send({ error: 'فقط سازنده می‌تواند لینک دعوت را ببندد.' });
    await prisma.playlist.update({ where: { id }, data: { inviteCode: null } });
    return { ok: true };
  });

  /** Join a playlist through its invite code; the code decides the role. */
  app.post('/api/v1/playlists/join', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const body = (req.body ?? {}) as { code?: unknown };
    const code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : '';
    if (!code) return reply.code(400).send({ error: 'کد دعوت لازم است.' });
    const playlist = await prisma.playlist.findUnique({ where: { inviteCode: code } });
    if (!playlist) return reply.code(404).send({ error: 'کد دعوت معتبر نیست.' });
    if (playlist.ownerId === user.id) return reply.code(400).send({ error: 'این پلی‌لیست مال خودت است.' });
    const role = isMemberRole(playlist.inviteRole) ? playlist.inviteRole : 'editor';
    await prisma.playlistMember.upsert({
      where: { playlistId_userId: { playlistId: playlist.id, userId: user.id } },
      update: { role },
      create: { playlistId: playlist.id, userId: user.id, role },
    });
    return { playlist: { id: playlist.id, title: playlist.title }, role };
  });

  /**
   * Playlist porting — paste a track list (one per line, `Artist - Title` or just
   * `Title`); every line is fuzzy-matched against the archive with the same
   * Persian skeleton search the API uses (order-insensitive artist/title pairing).
   * Lines that match nothing are returned verbatim — nothing is ever invented.
   */
  app.post('/api/v1/playlists/import', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const body = (req.body ?? {}) as { title?: string; text?: string; isPublic?: boolean };
    const text = typeof body.text === 'string' ? body.text : '';
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .slice(0, 200);
    if (lines.length === 0) return reply.code(400).send({ error: 'متنی برای ورود پیدا نشد.' });

    const order = [{ isFeatured: 'desc' as const }, { createdAt: 'desc' as const }];
    const titleWhere = (t: string): Prisma.TrackWhereInput => ({
      OR: [{ title: { contains: t, mode: 'insensitive' } }, { searchText: { contains: normalizeFa(t) } }],
    });
    const artistWhere = (a: string): Prisma.TrackWhereInput => ({
      OR: [{ artistName: { contains: a, mode: 'insensitive' } }, { searchText: { contains: normalizeFa(a) } }],
    });
    const looseWhere = (q: string): Prisma.TrackWhereInput => {
      const qNorm = normalizeFa(q);
      const qSkel = skeleton(q);
      const qLatin = skeleton(latinToPersian(q));
      const or: Prisma.TrackWhereInput[] = [
        { searchText: { contains: qNorm } },
        { title: { contains: q, mode: 'insensitive' } },
        { artistName: { contains: q, mode: 'insensitive' } },
      ];
      if (qSkel.length >= 3) or.push({ searchText: { contains: qSkel } });
      if (qLatin.length >= 3 && qLatin !== qSkel) or.push({ searchText: { contains: qLatin } });
      return { OR: or };
    };
    const matchLine = async (cleaned: string) => {
      const parts = cleaned.split(/\s+[–—]\s+|\s+-\s+|\t|\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        for (const [t, a] of [[parts[0], parts.slice(1).join(' ')], [parts.slice(1).join(' '), parts[0]]]) {
          const hit = await prisma.track.findFirst({ where: { AND: [titleWhere(t), artistWhere(a)] }, orderBy: order });
          if (hit) return hit;
        }
      }
      return prisma.track.findFirst({ where: looseWhere(cleaned), orderBy: order });
    };

    const matched: Array<{ line: string; trackId: string; title: string; artistName: string }> = [];
    const unmatched: string[] = [];
    const seen = new Set<string>();
    for (const line of lines) {
      const cleaned = line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim();
      const track = cleaned ? await matchLine(cleaned) : null;
      if (track && !seen.has(track.id)) {
        seen.add(track.id);
        matched.push({ line, trackId: track.id, title: track.title, artistName: track.artistName });
      } else if (!track) {
        unmatched.push(line);
      }
    }

    if (matched.length === 0) return reply.code(422).send({ error: 'هیچ تِرکی تطبیق داده نشد.', unmatched, matched: [] });
    const title = (typeof body.title === 'string' && body.title.trim() ? body.title.trim() : `ورودی ${new Date().toISOString().slice(0, 10)}`).slice(0, 80);
    const playlist = await prisma.playlist.create({ data: { ownerId: user.id, title, description: 'واردشده از فهرست متنی', isPublic: Boolean(body.isPublic) } });
    await prisma.playlistItem.createMany({
      data: matched.map((m, i) => ({ playlistId: playlist.id, trackId: m.trackId, position: i })),
      skipDuplicates: true,
    });
    return { playlist, matched, unmatched };
  });

  app.post('/api/v1/playlists/:id/items', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const { trackId } = (req.body ?? {}) as { trackId?: string };
    if (!trackId) return reply.code(400).send({ error: 'trackId لازم است.' });
    const found = await playlistWithRole(id, user.id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (!found.role) return reply.code(404).send({ error: 'not found' });
    if (!canEditPlaylist(found.role)) return reply.code(403).send({ error: 'این پلی‌لیست برای تو فقط خواندنی است.' });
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
    const found = await playlistWithRole(id, user.id);
    if (!found || !found.role) return reply.code(404).send({ error: 'not found' });
    if (!canEditPlaylist(found.role)) return reply.code(403).send({ error: 'این پلی‌لیست برای تو فقط خواندنی است.' });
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

  // ── Personal Wrapped: a year of real PlayEvents, aggregated ──────────────
  app.get('/api/v1/me/wrapped', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { year } = (req.query ?? {}) as { year?: string };
    // Iran is UTC+03:30 year-round (no DST since 2022). A "year" is the Jalali
    // year the UI shows, so the boundary must be Tehran midnight, not UTC.
    const TEHRAN_OFFSET_MS = 3.5 * 3600 * 1000;
    const y = Number(year) || new Date(Date.now() + TEHRAN_OFFSET_MS).getUTCFullYear();
    const start = new Date(Date.UTC(y, 0, 1) - TEHRAN_OFFSET_MS);
    const end = new Date(Date.UTC(y + 1, 0, 1) - TEHRAN_OFFSET_MS);
    const tehran = (d: Date) => new Date(d.getTime() + TEHRAN_OFFSET_MS);

    const events = await prisma.playEvent.findMany({
      where: { userId: user.id, playedAt: { gte: start, lt: end } },
      include: { track: { select: { id: true, artistName: true, duration: true, source: true } } },
    });

    let totalSeconds = 0;
    const byTrack = new Map<string, number>();
    const byArtist = new Map<string, number>();
    const bySource = new Map<string, number>();
    const byHour = new Array<number>(24).fill(0);
    const days = new Set<string>();

    for (const e of events) {
      totalSeconds += e.track?.duration ?? 0;
      if (e.track) {
        byTrack.set(e.track.id, (byTrack.get(e.track.id) ?? 0) + 1);
        byArtist.set(e.track.artistName, (byArtist.get(e.track.artistName) ?? 0) + 1);
        bySource.set(e.track.source, (bySource.get(e.track.source) ?? 0) + 1);
      }
      byHour[tehran(e.playedAt).getUTCHours()] += 1;
      days.add(tehran(e.playedAt).toISOString().slice(0, 10));
    }

    const topIds = [...byTrack.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const topRows = topIds.length
      ? await prisma.track.findMany({ where: { id: { in: topIds.map((x) => x[0]) } } })
      : [];
    const rank = new Map(topIds.map((x, i) => [x[0], i]));
    const topTracks = topRows
      .map((t) => ({ ...t, plays: byTrack.get(t.id) ?? 0 }))
      .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));

    const rankList = (m: Map<string, number>) =>
      [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count]) => ({ name, count }));

    return {
      year: y,
      totals: {
        plays: events.length,
        minutes: Math.round(totalSeconds / 60),
        distinctTracks: byTrack.size,
        distinctArtists: byArtist.size,
        activeDays: days.size,
      },
      topTracks,
      topArtists: rankList(byArtist),
      topSources: rankList(bySource),
      byHour,
      peakHour: events.length ? byHour.indexOf(Math.max(...byHour)) : null,
    };
  });
}
