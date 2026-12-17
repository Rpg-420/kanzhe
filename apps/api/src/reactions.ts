/**
 * Reactions on public playlists — a small, honest engagement signal. One row
 * per (playlist, user); changing a reaction overwrites the kind, and removing
 * it deletes the row. No fake counts, no anonymous reactions.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasPersonalAccess, hasPersonalWrite } from './acl';

export const REACTION_KINDS = ['heart', 'fire', 'star', 'clap'] as const;
export type ReactionKind = (typeof REACTION_KINDS)[number];

/** Counts per kind from arbitrary reaction rows; missing kinds are omitted. */
export function countReactions(rows: readonly { kind: string }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) out[row.kind] = (out[row.kind] ?? 0) + 1;
  return out;
}

export function isReactionKind(value: unknown): value is ReactionKind {
  return typeof value === 'string' && (REACTION_KINDS as readonly string[]).includes(value);
}

export async function registerReactionRoutes(app: FastifyInstance) {
  const viewer = async (req: { headers: Record<string, string | string[] | undefined> }) => {
    const user = await userFromRequest(req);
    return user && hasPersonalAccess(user) ? user : null;
  };
  const writer = async (req: { headers: Record<string, string | string[] | undefined> }) => {
    const user = await userFromRequest(req);
    if (!user) return { status: 401 as const, user: null };
    if (!hasPersonalWrite(user)) return { status: 403 as const, user: null };
    return { status: 200 as const, user };
  };

  async function visiblePlaylist(id: string, userId: string | null) {
    const playlist = await prisma.playlist.findUnique({ where: { id }, select: { id: true, isPublic: true, ownerId: true } });
    if (!playlist || (!playlist.isPublic && playlist.ownerId !== userId)) return null;
    return playlist;
  }

  app.get('/api/v1/playlists/:id/reactions', async (req, reply) => {
    const { id } = req.params as { id: string };
    const user = await viewer(req);
    const playlist = await visiblePlaylist(id, user?.id ?? null);
    if (!playlist) return reply.code(404).send({ error: 'پلی‌لیست پیدا نشد.' });
    const rows = await prisma.playlistReaction.findMany({
      where: { playlistId: id },
      select: { userId: true, kind: true },
    });
    return { counts: countReactions(rows), mine: user ? (rows.find((r) => r.userId === user.id)?.kind ?? null) : null };
  });

  app.post('/api/v1/playlists/:id/reactions', async (req, reply) => {
    const auth = await writer(req);
    if (!auth.user) {
      return reply.code(auth.status).send({
        error: auth.status === 401 ? 'وارد حساب نشده‌ای.' : 'این کلید به دسترسی personal:write نیاز دارد.',
      });
    }
    const user = auth.user;
    const { id } = req.params as { id: string };
    const playlist = await visiblePlaylist(id, user.id);
    if (!playlist) return reply.code(404).send({ error: 'پلی‌لیست پیدا نشد.' });
    const { kind } = (req.body ?? {}) as { kind?: unknown };
    if (!isReactionKind(kind)) return reply.code(400).send({ error: 'واکنش نامعتبر است' });
    await prisma.playlistReaction.upsert({
      where: { playlistId_userId: { playlistId: id, userId: user.id } },
      update: { kind },
      create: { playlistId: id, userId: user.id, kind },
    });
    const rows = await prisma.playlistReaction.findMany({ where: { playlistId: id }, select: { userId: true, kind: true } });
    return { counts: countReactions(rows), mine: kind };
  });

  app.delete('/api/v1/playlists/:id/reactions', async (req, reply) => {
    const auth = await writer(req);
    if (!auth.user) {
      return reply.code(auth.status).send({
        error: auth.status === 401 ? 'وارد حساب نشده‌ای.' : 'این کلید به دسترسی personal:write نیاز دارد.',
      });
    }
    const user = auth.user;
    const { id } = req.params as { id: string };
    // Same visibility gate as GET/POST: deleting on a private or missing
    // playlist must not reveal whether it exists.
    const playlist = await visiblePlaylist(id, user.id);
    if (!playlist) return reply.code(404).send({ error: 'پلی‌لیست پیدا نشد.' });
    await prisma.playlistReaction.deleteMany({ where: { playlistId: id, userId: user.id } });
    const rows = await prisma.playlistReaction.findMany({ where: { playlistId: id }, select: { kind: true } });
    return { counts: countReactions(rows), mine: null };
  });
}
