/**
 * `GET /api/v1/me/export` — one portable JSON document of everything this
 * account owns (GDPR-style portability, docs/FEATURES.md).
 *
 * Deliberate omissions: password hashes, session tokens, API keys, Last.fm
 * session keys, playlist invite codes, and every stream/source URL. Exports are
 * the easiest thing in the app to email or drop in a public bucket, so the
 * document carries library *metadata*, never credentials or server paths.
 *
 * Every list is bounded (see the caps below): the export is a snapshot of the
 * user's own library, not a reason to stream the whole PlayEvent table.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasPersonalAccess } from './acl';

export const EXPORT_VERSION = 1;
/** Newest N plays are enough for portability; a decade of history is not a DTO. */
export const EXPORT_HISTORY_LIMIT = 5000;
const EXPORT_LIKES_LIMIT = 5000;
const EXPORT_PLAYLISH_LIMIT = 500;
const EXPORT_ITEMS_PER_PLAYLIST = 1000;
const EXPORT_PROFILE_LIMIT = 50;
export const EXPORT_CONTINUATION_ENDPOINT = '/api/v1/me/export/continuation';

type DateLike = Date | string;

export interface ExportInput {
  user: { email: string; displayName: string; role: string; createdAt: DateLike };
  profiles: Array<{ name: string; kidMode: boolean; createdAt: DateLike }>;
  playlists: Array<{
    title: string;
    description: string | null;
    isPublic: boolean;
    createdAt: DateLike;
    items: Array<{ track: { title: string; artistName: string; albumTitle: string | null } }>;
  }>;
  likes: Array<{ createdAt: DateLike; track: { title: string; artistName: string } }>;
  history: Array<{ playedAt: DateLike; track: { title: string; artistName: string } }>;
  exportedAt?: DateLike;
}

export interface ExportDocument {
  version: number;
  exportedAt: string;
  user: { email: string; displayName: string; role: string; createdAt: string };
  profiles: Array<{ name: string; kidMode: boolean; createdAt: string }>;
  playlists: Array<{
    title: string;
    description: string | null;
    isPublic: boolean;
    createdAt: string;
    items: Array<{ title: string; artistName: string; albumTitle: string | null; addedAt: string | null }>;
  }>;
  likes: Array<{ title: string; artistName: string; likedAt: string }>;
  history: Array<{ title: string; artistName: string; playedAt: string }>;
  /** Where to page the rest of the capped collections. */
  continuation: { endpoint: string; sectionParam: string; offsetParam: string; limitParam: string };
  /** Hard caps applied in this snapshot; exceeding a cap sets `truncated`. */
  limits: Record<'profiles' | 'playlists' | 'playlistItems' | 'likes' | 'history', number>;
  truncated: Record<'profiles' | 'playlists' | 'playlistItems' | 'likes' | 'history', boolean>;
}

const iso = (value: DateLike): string => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());

/**
 * Pure document builder — the DB rows in, the contract out. Kept separate from
 * the route so the shape (and the absence of secrets) is asserted without a DB.
 *
 * `addedAt` is null because `PlaylistItem` has no timestamp column: the schema
 * tracks order, not the moment of insertion, and inventing one would be a lie.
 */
export function buildExportDocument(input: ExportInput): ExportDocument {
  return {
    version: EXPORT_VERSION,
    exportedAt: iso(input.exportedAt ?? new Date()),
    continuation: {
      endpoint: EXPORT_CONTINUATION_ENDPOINT,
      sectionParam: 'section',
      offsetParam: 'offset',
      limitParam: 'limit',
    },
    limits: {
      profiles: EXPORT_PROFILE_LIMIT,
      playlists: EXPORT_PLAYLISH_LIMIT,
      playlistItems: EXPORT_ITEMS_PER_PLAYLIST,
      likes: EXPORT_LIKES_LIMIT,
      history: EXPORT_HISTORY_LIMIT,
    },
    truncated: {
      profiles: input.profiles.length > EXPORT_PROFILE_LIMIT,
      playlists: input.playlists.length > EXPORT_PLAYLISH_LIMIT,
      playlistItems: input.playlists.some((playlist) => playlist.items.length > EXPORT_ITEMS_PER_PLAYLIST),
      likes: input.likes.length > EXPORT_LIKES_LIMIT,
      history: input.history.length > EXPORT_HISTORY_LIMIT,
    },
    user: {
      email: input.user.email,
      displayName: input.user.displayName,
      role: input.user.role,
      createdAt: iso(input.user.createdAt),
    },
    profiles: input.profiles.slice(0, EXPORT_PROFILE_LIMIT).map((p) => ({ name: p.name, kidMode: p.kidMode, createdAt: iso(p.createdAt) })),
    playlists: input.playlists.slice(0, EXPORT_PLAYLISH_LIMIT).map((p) => ({
      title: p.title,
      description: p.description,
      isPublic: p.isPublic,
      createdAt: iso(p.createdAt),
      items: p.items.slice(0, EXPORT_ITEMS_PER_PLAYLIST).map((item) => ({
        title: item.track.title,
        artistName: item.track.artistName,
        albumTitle: item.track.albumTitle,
        addedAt: null,
      })),
    })),
    likes: input.likes.slice(0, EXPORT_LIKES_LIMIT).map((l) => ({ title: l.track.title, artistName: l.track.artistName, likedAt: iso(l.createdAt) })),
    history: input.history.slice(0, EXPORT_HISTORY_LIMIT).map((h) => ({ title: h.track.title, artistName: h.track.artistName, playedAt: iso(h.playedAt) })),
  };
}

export function exportFilename(at: Date = new Date()): string {
  return `kanzhe-export-${at.toISOString().slice(0, 10)}.json`;
}

export async function registerExportRoutes(app: FastifyInstance) {
  app.get('/api/v1/me/export', async (req, reply) => {
    const authed = await userFromRequest(req);
    if (!authed || !hasPersonalAccess(authed)) return reply.code(401).send({ error: 'unauthenticated' });

    const user = await prisma.user.findUnique({
      where: { id: authed.id },
      select: { email: true, displayName: true, role: true, createdAt: true },
    });
    if (!user) return reply.code(401).send({ error: 'unauthenticated' });

    const [profiles, playlists, likes, history] = await Promise.all([
      prisma.profile.findMany({
        where: { userId: authed.id },
        select: { name: true, kidMode: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
        take: EXPORT_PROFILE_LIMIT + 1,
      }),
      prisma.playlist.findMany({
        where: { ownerId: authed.id },
        select: {
          title: true,
          description: true,
          isPublic: true,
          createdAt: true,
          items: {
            orderBy: { position: 'asc' },
            take: EXPORT_ITEMS_PER_PLAYLIST + 1,
            select: { track: { select: { title: true, artistName: true, albumTitle: true } } },
          },
        },
        orderBy: { createdAt: 'asc' },
        take: EXPORT_PLAYLISH_LIMIT + 1,
      }),
      prisma.like.findMany({
        where: { userId: authed.id },
        select: { createdAt: true, track: { select: { title: true, artistName: true } } },
        orderBy: { createdAt: 'desc' },
        take: EXPORT_LIKES_LIMIT + 1,
      }),
      prisma.playEvent.findMany({
        where: { userId: authed.id },
        select: { playedAt: true, track: { select: { title: true, artistName: true } } },
        orderBy: { playedAt: 'desc' },
        take: EXPORT_HISTORY_LIMIT + 1,
      }),
    ]);

    const document = buildExportDocument({ user, profiles, playlists, likes, history });
    // Always a download: the document is opened in a spreadsheet/backup tool,
    // not rendered in a tab, and ?download=1 was redundant next to that.
    return reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${exportFilename()}"`)
      .send(JSON.stringify(document, null, 2));
  });

  // Page through the bounded likes/history lists without silently dropping rows.
  app.get('/api/v1/me/export/continuation', async (req, reply) => {
    const authed = await userFromRequest(req);
    if (!authed || !hasPersonalAccess(authed)) return reply.code(401).send({ error: 'unauthenticated' });
    const q = (req.query ?? {}) as { section?: string; offset?: string; limit?: string };
    const section = String(q.section ?? '');
    const offset = Math.max(0, Math.trunc(Number(q.offset) || 0));
    const limit = Math.min(500, Math.max(1, Math.trunc(Number(q.limit) || 200)));
    const take = limit + 1;
    let rows: Array<{ at: Date; title: string; artistName: string }>;
    if (section === 'likes') {
      const raw = await prisma.like.findMany({ where: { userId: authed.id }, select: { createdAt: true, track: { select: { title: true, artistName: true } } }, orderBy: { createdAt: 'desc' }, skip: offset, take });
      rows = raw.map((r) => ({ at: r.createdAt, title: r.track.title, artistName: r.track.artistName }));
    } else if (section === 'history') {
      const raw = await prisma.playEvent.findMany({ where: { userId: authed.id }, select: { playedAt: true, track: { select: { title: true, artistName: true } } }, orderBy: { playedAt: 'desc' }, skip: offset, take });
      rows = raw.map((r) => ({ at: r.playedAt, title: r.track.title, artistName: r.track.artistName }));
    } else {
      return reply.code(400).send({ error: 'section نامعتبر است' });
    }
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      section,
      offset,
      limit,
      nextOffset: hasMore ? offset + limit : null,
      items: page.map((r) => section === 'likes'
        ? { title: r.title, artistName: r.artistName, likedAt: iso(r.at) }
        : { title: r.title, artistName: r.artistName, playedAt: iso(r.at) }),
    };
  });
}
