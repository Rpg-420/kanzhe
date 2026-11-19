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
import { hasPersonalAccess } from './acl';
import { asBool, publicTracks } from './lib';
import { enqueueScrobble } from './lastfm';

/** Profiles are personal data: a bot key needs the explicit personal:read scope. */
async function profileUser(req: { headers: Record<string, string | string[] | undefined> }) {
  const user = await userFromRequest(req);
  return user && hasPersonalAccess(user) ? user : null;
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
    const user = await profileUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 1 || name.length > 40) {
      return reply.code(400).send({ error: 'نام پروفایل باید بین ۱ تا ۴۰ کاراکتر باشد.' });
    }

    await listProfiles(user.id); // the default exists before we count
    const count = await prisma.profile.count({ where: { userId: user.id } });
    if (count >= MAX_PROFILES) {
      return reply.code(409).send({ error: `حداکثر ${MAX_PROFILES} پروفایل در هر حساب ممکن است.` });
    }
    const taken = await prisma.profile.findFirst({ where: { userId: user.id, name } });
    if (taken) return reply.code(409).send({ error: 'پروفایلی با این نام وجود دارد.' });

    const profile = await prisma.profile.create({
      data: {
        userId: user.id,
        name,
        avatarUrl: sanitizeAvatar(body.avatarUrl),
        kidMode: asBool(body.kidMode),
      },
    });
    return { profile };
  });

  app.patch('/api/v1/profiles/:id', async (req, reply) => {
    const user = await profileUser(req);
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
      if (name !== profile.name) {
        const taken = await prisma.profile.findFirst({ where: { userId: user.id, name } });
        if (taken) return reply.code(409).send({ error: 'پروفایلی با این نام وجود دارد.' });
      }
      data.name = name;
    }
    if ('avatarUrl' in body) data.avatarUrl = sanitizeAvatar(body.avatarUrl);
    if ('kidMode' in body) data.kidMode = asBool(body.kidMode);

    const updated = await prisma.profile.update({ where: { id }, data });
    return { profile: updated };
  });

  app.delete('/api/v1/profiles/:id', async (req, reply) => {
    const user = await profileUser(req);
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
    const user = await profileUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    const profile = await own(user.id, id);
    if (!profile) return reply.code(404).send({ error: 'not found' });
    await prisma.$transaction([
      prisma.profile.updateMany({ where: { userId: user.id }, data: { isDefault: false } }),
      prisma.profile.update({ where: { id }, data: { isDefault: true } }),
    ]);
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
    const user = await profileUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id, trackId } = req.params as { id: string; trackId: string };
    if (!(await own(user.id, id))) return reply.code(404).send({ error: 'not found' });
    const track = await prisma.track.findUnique({ where: { id: trackId } });
    if (!track) return reply.code(404).send({ error: 'track not found' });
    await prisma.profileLike.upsert({
      where: { profileId_trackId: { profileId: id, trackId } },
      update: {},
      create: { profileId: id, trackId },
    });
    return { ok: true };
  });

  app.delete('/api/v1/profiles/:id/likes/:trackId', async (req, reply) => {
    const user = await profileUser(req);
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
    const user = await profileUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });
    const { id } = req.params as { id: string };
    if (!(await own(user.id, id))) return reply.code(404).send({ error: 'not found' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const trackId = typeof body.trackId === 'string' ? body.trackId : '';
    const track = trackId ? await prisma.track.findUnique({ where: { id: trackId } }) : null;
    if (!track) return reply.code(404).send({ error: 'track not found' });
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
