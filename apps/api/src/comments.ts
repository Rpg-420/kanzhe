import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { requirePermission, hasPersonalWrite } from './acl';

/**
 * Timed track comments (Phase 6) — a note pinned to a second of a track, so a
 * listener can say "this drop at 1:42" instead of a comment with no anchor.
 *
 * Public read, session write. A comment can never outlive its track (the FK
 * cascades) and can never point past the end: `atSeconds` is clamped to the
 * track's measured `duration`, and to 24 h when the duration is unknown (0).
 * Email, role and tokens never leave the API — the author is `{ id, displayName }`.
 */
export const COMMENT_MAX_LENGTH = 300;
export const COMMENT_DEFAULT_LIMIT = 100;
export const COMMENT_MAX_LIMIT = 200;
/** Ceiling for `atSeconds` when the track duration is unknown (0 = not measured). */
export const COMMENT_MAX_AT_SECONDS = 86_400;

export interface CommentValidationOk {
  ok: true;
  atSeconds: number;
  body: string;
}
export interface CommentValidationFail {
  ok: false;
  error: string;
}
export type CommentValidation = CommentValidationOk | CommentValidationFail;

/**
 * Pure validator (unit-tested): trims the body, refuses an empty/oversized one,
 * refuses a negative or non-integer timestamp, and clamps the timestamp to the
 * track. `duration` is the track's `duration` column (0 = unknown).
 */
export function validateComment(input: { atSeconds: unknown; body: unknown }, duration: number): CommentValidation {
  if (typeof input.body !== 'string') return { ok: false, error: 'متن کامنت باید رشته باشد.' };
  const body = input.body.trim();
  if (!body) return { ok: false, error: 'متن کامنت خالی است.' };
  // Count Unicode code points, not UTF-16 code units: an emoji must not cost two.
  if ([...body].length > COMMENT_MAX_LENGTH) {
    return { ok: false, error: `متن کامنت بیشتر از ${COMMENT_MAX_LENGTH} نویسه است.` };
  }
  const raw = input.atSeconds;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
    return { ok: false, error: 'atSeconds باید عدد صحیح از ثانیه باشد.' };
  }
  if (raw < 0) return { ok: false, error: 'atSeconds نمی‌تواند منفی باشد.' };
  const ceiling = Number.isInteger(duration) && duration > 0 ? duration : COMMENT_MAX_AT_SECONDS;
  return { ok: true, atSeconds: Math.min(raw, ceiling), body };
}

/** One comment as the API renders it — never the raw row (it carries userId). */
const COMMENT_SELECT = {
  id: true,
  atSeconds: true,
  body: true,
  createdAt: true,
  user: { select: { id: true, displayName: true } },
} as const;

type CommentRow = {
  id: string;
  atSeconds: number;
  body: string;
  createdAt: Date;
  user: { id: string; displayName: string };
};

function toPublicComment(row: CommentRow) {
  return {
    id: row.id,
    atSeconds: row.atSeconds,
    body: row.body,
    createdAt: row.createdAt,
    author: { id: row.user.id, displayName: row.user.displayName },
  };
}

/** A bounded integer query parameter, or `null` when it is present but unusable. */
function querySeconds(raw: unknown): number | null {
  if (raw === undefined || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

export function commentPage<T extends { id: string }>(input: T[], limit: number): { rows: T[]; nextCursor: string | null } {
  const rows = input.slice(0, limit);
  return {
    rows,
    nextCursor: input.length > limit && rows.length > 0 ? rows[rows.length - 1]!.id : null,
  };
}

export async function registerCommentRoutes(app: FastifyInstance) {
  // The POST rate-limit keyGenerator already authenticates the request; reuse
  // that result in the handler so a comment POST does not hit the DB twice.
  type CommentUser = Awaited<ReturnType<typeof userFromRequest>>;
  const postAuthCache = new WeakMap<object, CommentUser>();

  /** Public: the timeline of a track, oldest-position first, optional window. */
  app.get('/api/v1/tracks/:id/comments', async (req, reply) => {
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({ where: { id }, select: { id: true } });
    if (!track) return reply.code(404).send({ error: 'ترک پیدا نشد.' });

    const query = (req.query ?? {}) as Record<string, unknown>;
    const from = querySeconds(query.from);
    const to = querySeconds(query.to);
    if (query.from !== undefined && query.from !== '' && from === null) {
      return reply.code(400).send({ error: 'from باید عدد صحیح از ثانیه باشد.' });
    }
    if (query.to !== undefined && query.to !== '' && to === null) {
      return reply.code(400).send({ error: 'to باید عدد صحیح از ثانیه باشد.' });
    }
    const requested = Number(query.limit);
    const limit = Number.isFinite(requested) && requested > 0
      ? Math.min(Math.floor(requested), COMMENT_MAX_LIMIT)
      : COMMENT_DEFAULT_LIMIT;
    if (query.cursor !== undefined && (typeof query.cursor !== 'string' || !query.cursor)) {
      return reply.code(400).send({ error: 'cursor نامعتبر است.' });
    }
    const cursor = typeof query.cursor === 'string' ? query.cursor : null;
    if (cursor) {
      const anchor = await prisma.trackComment.findUnique({ where: { id: cursor }, select: { trackId: true } });
      if (!anchor || anchor.trackId !== id) return reply.code(400).send({ error: 'cursor نامعتبر است.' });
    }

    const comments = await prisma.trackComment.findMany({
      where: {
        trackId: id,
        ...(from !== null ? { atSeconds: { gte: from } } : {}),
        ...(to !== null ? { atSeconds: { ...(from !== null ? { gte: from } : {}), lte: to } } : {}),
      },
      // Newest-last: the player renders the timeline top-down. The id tiebreak
      // makes equal timestamps safe for the unique cursor.
      orderBy: [{ atSeconds: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
      select: COMMENT_SELECT,
    });
    const page = commentPage(comments, limit);
    return { comments: page.rows.map(toPublicComment), nextCursor: page.nextCursor };
  });

  app.post('/api/v1/tracks/:id/comments', {
    // Per-account, not per-IP: a shared NAT must not starve a whole household,
    // and one account must not be able to machine-gun a track. Anonymous calls
    // are already 401'd, so they fall back to the address.
    config: {
      rateLimit: {
        max: 10,
        timeWindow: '1 minute',
        keyGenerator: async (req: { headers: Record<string, string | string[] | undefined>; ip: string }) => {
          const user = await userFromRequest(req);
          postAuthCache.set(req, user);
          return user ? `comment:${user.id}` : `comment-ip:${req.ip}`;
        },
      },
    },
  }, async (req, reply) => {
    const cached = postAuthCache.get(req);
    postAuthCache.delete(req);
    const user = cached !== undefined ? cached : await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'وارد حساب نشده‌ای.' });
    if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'این کلید به دسترسی personal:write نیاز دارد.' });
    if (user.mutedUntil && user.mutedUntil.getTime() > Date.now()) {
      const until = user.mutedUntil.toISOString().slice(0, 10);
      return reply.code(403).send({ error: `ارسال نظر برای تو تا ${until} غیرفعال است.`, muted: true });
    }
    const { id } = req.params as { id: string };
    const track = await prisma.track.findUnique({ where: { id }, select: { id: true, duration: true } });
    if (!track) return reply.code(404).send({ error: 'ترک پیدا نشد.' });

    const body = (req.body ?? {}) as { atSeconds?: unknown; body?: unknown };
    const result = validateComment({ atSeconds: body.atSeconds, body: body.body }, track.duration);
    if (!result.ok) return reply.code(400).send({ error: result.error });

    const comment = await prisma.trackComment.create({
      data: { trackId: id, userId: user.id, atSeconds: result.atSeconds, body: result.body },
      select: COMMENT_SELECT,
    });
    return { comment: toPublicComment(comment) };
  });

  /** The author, or anyone holding `tracks:write` (editor/superadmin). */
  app.delete('/api/v1/tracks/:id/comments/:commentId', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'وارد حساب نشده‌ای.' });
    const { id, commentId } = req.params as { id: string; commentId: string };
    const comment = await prisma.trackComment.findUnique({
      where: { id: commentId },
      select: { id: true, trackId: true, userId: true },
    });
    // A comment on another track is "not found" here, never a 403: the pair is
    // the resource, and guessing ids must not confirm they exist.
    if (!comment || comment.trackId !== id) return reply.code(404).send({ error: 'کامنت پیدا نشد.' });
    if (comment.userId === user.id) {
      if (!hasPersonalWrite(user)) return reply.code(403).send({ error: 'این کلید به دسترسی personal:write نیاز دارد.' });
    } else {
      const moderator = await requirePermission(req, 'moderation', 'write');
      if (!moderator) return reply.code(403).send({ error: 'فقط کامنت خودت را می‌توانی حذف کنی.' });
    }
    await prisma.trackComment.delete({ where: { id: commentId } });
    return { deleted: true };
  });
}
