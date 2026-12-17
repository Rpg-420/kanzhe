/**
 * Family profiles (docs/FEATURES.md).
 *
 * One account can hold several profiles — one per family member — and each has
 * its own likes and play history. Nothing here is inferred or fabricated: a
 * profile is a real row, its likes/history are real rows, and the account's
 * default profile is created lazily on first read so no migration is required
 * before the feature works.
 *
 * The account-level `/likes` + `/recent` remain the pre-profile path; this module
 * is the profile-scoped one. Recording a profile play also writes the global
 * PlayEvent so platform-wide analytics stay complete.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasPersonalAccess, hasPersonalWrite } from './acl';
import { asBool, publicTracks } from './lib';
import { enqueueScrobble } from './lastfm';

/** Profiles are personal data: a bot key needs the explicit personal:read scope. */
async function profileUser(req: { headers: Record<string, string | string[] | undefined> }) {
  const user = await userFromRequest(req);
  return user && hasPersonalAccess(user) ? user : null;
}

async function profileWriter(req: { headers: Record<string, string | string[] | undefined> }) {
  const user = await userFromRequest(req);
  return user && hasPersonalWrite(user) ? user : null;
}

/** A shared account can hold at most this many family profiles. */
export const MAX_PROFILES = 6;
export const DEFAULT_PROFILE_NAME = 'من';

type ProfileWithCounts = Awaited<ReturnType<typeof findProfiles>>[number];

function findProfiles(userId: string) {
  return prisma.profile.findMany({
    where: { userId },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    include: { _count: { select: { likes: true, plays: true } } },
  });
}

function profileLockKey(userId: string): number {
  return [...`profiles:${userId}`].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) | 0, 0);
}

/** An avatar must be a real http(s) URL — `javascript:` in an <img src> is an XSS. */
function sanitizeAvatar(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const trimmed = value.trim();
  if (trimmed.length > 2000) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'http:' || url.protocol === 'https:' ? trimmed : null;
  } catch {
    return null;
  }
}

/** The account's profiles, default first; creates the default on first use. */
export async function listProfiles(userId: string): Promise<ProfileWithCounts[]> {
  const existing = await prisma.profile.findFirst({ where: { userId }, select: { id: true } });
  if (!existing) {
    try {
      await prisma.profile.create({ data: { userId, name: DEFAULT_PROFILE_NAME, isDefault: true } });
    } catch (err) {
      // Two parallel first reads race here; the partial unique index (or the
      // name unique) rejects the loser. That is success, not a 500.
      if ((err as { code?: string }).code !== 'P2002') throw err;
    }
  }
  return findProfiles(userId);
}

/** Ownership gate: a profile only exists for its own user, else `null` (→ 404). */
async function own(userId: string, id: string) {
  const profile = await prisma.profile.findUnique({ where: { id } });
  return profile && profile.userId === userId ? profile : null;
}

export async function registerProfileRoutes(app: FastifyInstance) {
  // ── the set ─────────────────────────────────────────────────────────────
  app.get('/api/v1/profiles', async (req, reply) => {
    const user = await profileUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    return { profiles: await listProfiles(user.id), max: MAX_PROFILES };
  });

  app.post('/api/v1/profiles', async (req, reply) => {
    const user = await profileWriter(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 1 || name.length > 40) {
      return reply.code(400).send({ error: 'نام پروفایل باید بین ۱ تا ۴۰ کاراکتر باشد.' });
    }

    await listProfiles(user.id); // the default exists before we count
    try {
      const result = await prisma.$transaction(async (tx) => {
        // The cap and duplicate check must be decided under the same lock as
        // creation; otherwise concurrent POSTs can exceed the cap or both pass.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${profileLockKey(user.id)})`;
        const count = await tx.profile.count({ where: { userId: user.id } });
        if (count >= MAX_PROFILES) return 'full' as const;
        const taken = await tx.profile.findFirst({ where: { userId: user.id, name }, select: { id: true } });
        if (taken) return 'taken' as const;
        return tx.profile.create({
          data: {
            userId: user.id,
            name,
            avatarUrl: sanitizeAvatar(body.avatarUrl),
            kidMode: asBool(body.kidMode),
          },
        });
      });
      if (result === 'full') return reply.code(409).send({ error: `حداکثر ${MAX_PROFILES} پروفایل در هر حساب ممکن است.` });
      if (result === 'taken') return reply.code(409).send({ error: 'پروفایلی با این نام وجود دارد.' });
      return { profile: result };
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        return reply.code(409).send({ error: 'پروفایلی با این نام وجود دارد.' });
      }
      throw err;
    }
  });

  app.patch('/api/v1/profiles/:id', async (req, reply) => {
    const user = await profileWriter(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const profile = await own(user.id, id);
    if (!profile) return reply.code(404).send({ error: 'not found' });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const data: { name?: string; avatarUrl?: string | null; kidMode?: boolean } = {};
    if (typeof body.name === 'string') {
      const name = body.name.trim();
      if (name.length < 1 || name.length > 40) {
        return reply.code(400).send({ error: 'نام پروفایل باید بین ۱ تا ۴۰ کاراکتر باشد.' });
      }
      if (name !== profile.name) data.name = name;
    }
    if ('avatarUrl' in body) {
      const avatarUrl = sanitizeAvatar(body.avatarUrl);
      if (avatarUrl !== profile.avatarUrl) data.avatarUrl = avatarUrl;
    }
    if ('kidMode' in body) {
      const kidMode = asBool(body.kidMode);
      if (kidMode !== profile.kidMode) data.kidMode = kidMode;
    }
    if (Object.keys(data).length === 0) return { profile };

    try {
      if (data.name) {
        const taken = await prisma.profile.findFirst({ where: { userId: user.id, name: data.name, id: { not: id } } });
        if (taken) return reply.code(409).send({ error: 'پروفایلی با این نام وجود دارد.' });
      }
      const updated = await prisma.profile.update({ where: { id }, data });
      return { profile: updated };
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        return reply.code(409).send({ error: 'پروفایلی با این نام وجود دارد.' });
      }
      throw err;
    }
  });

  app.delete('/api/v1/profiles/:id', async (req, reply) => {
    const user = await profileWriter(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const profile = await own(user.id, id);
    if (!profile) return reply.code(404).send({ error: 'not found' });
    if (profile.isDefault) {
      return reply.code(409).send({ error: 'پروفایل پیش‌فرض حذف نمی‌شود — اول پروفایل دیگری را پیش‌فرض کن.' });
    }
    await prisma.profile.delete({ where: { id } });
    return { ok: true };
  });

  /** Promote one profile to default (exactly one default per account). */
  app.post('/api/v1/profiles/:id/default', async (req, reply) => {
    const user = await profileWriter(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const profile = await own(user.id, id);
    if (!profile) return reply.code(404).send({ error: 'not found' });
    const promoted = await prisma.$transaction(async (tx) => {
      // Switching default is a read-modify-write over all of the account's
      // profiles; serialize it under the same lock as profile creation.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${profileLockKey(user.id)})`;
      const target = await tx.profile.findUnique({ where: { id }, select: { id: true, userId: true } });
      if (!target || target.userId !== user.id) return false;
      await tx.profile.updateMany({ where: { userId: user.id }, data: { isDefault: false } });
      await tx.profile.update({ where: { id }, data: { isDefault: true } });
      return true;
    });
    if (!promoted) return reply.code(404).send({ error: 'not found' });
    return { profiles: await listProfiles(user.id) };
  });

  // ── likes ───────────────────────────────────────────────────────────────
  app.get('/api/v1/profiles/:id/likes', async (req, reply) => {
    const user = await profileUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    if (!(await own(user.id, id))) return reply.code(404).send({ error: 'not found' });
    const likes = await prisma.profileLike.findMany({
      where: { profileId: id },
      include: { track: true },
      orderBy: { createdAt: 'desc' },
    });
    return { tracks: publicTracks(likes.map((l) => l.track)) };
  });

  app.put('/api/v1/profiles/:id/likes/:trackId', async (req, reply) => {
    const user = await profileWriter(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id, trackId } = req.params as { id: string; trackId: string };
    if (!(await own(user.id, id))) return reply.code(404).send({ error: 'not found' });
    const track = await prisma.track.findFirst({ where: { id: trackId, hiddenFromPublic: false }, select: { id: true } });
    if (!track) return reply.code(404).send({ error: 'ترک پیدا نشد.' });
    await prisma.profileLike.upsert({
      where: { profileId_trackId: { profileId: id, trackId } },
      update: {},
      create: { profileId: id, trackId },
    });
    return { ok: true };
  });

  app.delete('/api/v1/profiles/:id/likes/:trackId', async (req, reply) => {
    const user = await profileWriter(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id, trackId } = req.params as { id: string; trackId: string };
    if (!(await own(user.id, id))) return reply.code(404).send({ error: 'not found' });
    await prisma.profileLike.deleteMany({ where: { profileId: id, trackId } });
    return { ok: true };
  });

  // ── history ─────────────────────────────────────────────────────────────
  app.get('/api/v1/profiles/:id/history', async (req, reply) => {
    const user = await profileUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    if (!(await own(user.id, id))) return reply.code(404).send({ error: 'not found' });
    const plays = await prisma.profilePlay.findMany({
      where: { profileId: id },
      orderBy: { playedAt: 'desc' },
      take: 30,
      distinct: ['trackId'],
      include: { track: true },
    });
    return { tracks: publicTracks(plays.map((p) => p.track)) };
  });

  /**
   * Record a play for this profile. Also writes the global PlayEvent so the
   * platform-wide rails/Wrapped keep counting the same play exactly once.
   */
  app.post('/api/v1/profiles/:id/history', async (req, reply) => {
    const user = await profileWriter(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    if (!(await own(user.id, id))) return reply.code(404).send({ error: 'not found' });
    const rawBody = req.body;
    const body = rawBody !== null && typeof rawBody === 'object' && !Array.isArray(rawBody)
      ? rawBody as Record<string, unknown>
      : null;
    if (!body) return reply.code(400).send({ error: 'بدن درخواست باید شیء JSON باشد.' });
    const trackId = typeof body.trackId === 'string' ? body.trackId.trim() : '';
    if (!trackId || trackId.length > 200) return reply.code(400).send({ error: 'trackId باید متن معتبر باشد.' });
    const track = await prisma.track.findUnique({ where: { id: trackId } });
    if (!track) return reply.code(404).send({ error: 'ترک پیدا نشد.' });
    // Profile history and the global analytics row are one event: a failure
    // halfway through used to leave them disagreeing forever.
    await prisma.$transaction([
      prisma.profilePlay.create({ data: { profileId: id, trackId } }),
      prisma.playEvent.create({ data: { trackId, userId: user.id } }),
    ]);
    // Same opt-in Last.fm queue as the account-level play route; fire-and-forget.
    void enqueueScrobble(user.id, track);
    return { ok: true };
  });
}
