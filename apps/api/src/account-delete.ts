/**
 * Self-service account deletion ("right to erasure") for ONE account — the
 * caller's. Registered separately from routes.ts so it can be enabled without
 * touching the legacy password-based `DELETE /api/v1/auth/account`.
 *
 * Safety model:
 *  - the caller must have an interactive session; integration keys cannot erase accounts;
 *  - an explicit confirmation phrase is required, so a stray DELETE cannot end
 *    an account, and an interactive session must also pass step-up (password or
 *    a current TOTP code) so a stolen session cannot erase the account;
 *  - the only identity used for any write is `user.id` from the session. No
 *    body/param id is ever trusted, so another user's rows cannot be reached;
 *  - every model with a cascading FK from User is removed by `user.delete`
 *    (sessions, api keys, links, playlists, profiles, follows, rooms, …);
 *  - the models that have NO cascading FK from User (TelegramLinkToken) and the
 *    FK that only SET NULLs (PlayEvent) are purged explicitly with owner-scoped
 *    deleteMany calls, so no sessions/keys/links are left orphaned and the
 *    caller's listening history is actually erased.
 *
 * The validation and the deletion plan are pure so the ownership boundary is
 * unit-testable without a database.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasPersonalWrite } from './acl';
import { requireStepUp } from './step-up';

/** The exact string a client must send to authorise erasure. */
export const DELETE_CONFIRMATION_PHRASE = 'DELETE MY ACCOUNT';

export type ConfirmationResult = { ok: true } | { ok: false; error: string };

/**
 * Pure confirmation check. Accepts only the exact phrase — no trimming, no case
 * folding, no coercion — so a mistyped or partially matched body never deletes.
 */
export function validateDeleteConfirmation(body: unknown): ConfirmationResult {
  const confirm = (body as { confirm?: unknown } | null | undefined)?.confirm;
  if (confirm !== DELETE_CONFIRMATION_PHRASE) {
    return {
      ok: false,
      error: `برای حذف حساب، عبارت «${DELETE_CONFIRMATION_PHRASE}» را دقیقاً بفرست.`,
    };
  }
  return { ok: true };
}

/**
 * Models deleted automatically when the User row is deleted (`onDelete:
 * Cascade`). Kept as data so the coverage is reviewable and testable.
 * `UserFollow` appears once but both of its FKs cascade.
 */
export const CASCADE_MODELS = [
  'session',
  'apiKey',
  'telegramLink',
  'lastfmLink',
  'deviceSync',
  'profile',
  'profileLike',
  'profilePlay',
  'playlist',
  'playlistMember',
  'playlistItem',
  'playlistReaction',
  'playlistRule',
  'like',
  'artistFollow',
  'userFollow',
  'scrobble',
  'trackComment',
  'room',
  'roomMember',
  'roomQueueItem',
  'roomMessage',
] as const;

/** A single explicit delete step, always pinned to the caller's id. */
export interface ExplicitDelete {
  model: 'telegramLinkToken' | 'playEvent';
  where: { userId: string };
}

export interface DeletionPlan {
  userId: string;
  /** The User row itself; cascade does the rest. */
  deleteUser: { where: { id: string } };
  /** Removed automatically by `user.delete`. */
  cascadeModels: readonly string[];
  /** Removed explicitly, in a transaction, before the User row. */
  explicitDeletes: readonly ExplicitDelete[];
}

/**
 * Pure deletion plan. Every write is scoped to the single `userId` argument:
 * there is no code path that can produce an unscoped `deleteMany` here.
 *
 * - `telegramLinkToken` has a `userId` column but NO Prisma relation to User,
 *   so deleting the User leaves those rows behind — an orphaned link token.
 * - `playEvent.userId` is `onDelete: SetNull`, so the DB keeps an anonymised
 *   row; we purge the caller's own history for a complete erasure.
 * - `auditLog.actorId` is a plain historical string with no FK; those records
 *   are intentionally kept for audit integrity, not treated as orphaned data.
 */
export function buildDeletionPlan(userId: string): DeletionPlan {
  if (typeof userId !== 'string' || !userId) throw new Error('userId is required');
  return {
    userId,
    deleteUser: { where: { id: userId } },
    cascadeModels: CASCADE_MODELS,
    explicitDeletes: [
      { model: 'telegramLinkToken', where: { userId } },
      { model: 'playEvent', where: { userId } },
    ],
  };
}

export async function registerAccountDeleteRoutes(app: FastifyInstance) {
  app.delete('/api/v1/me/account', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasPersonalWrite(user)) return reply.code(401).send({ error: 'unauthenticated' });

    if (user.kind !== 'session') return reply.code(403).send({ error: 'interactive_session_required' });
    const confirmation = validateDeleteConfirmation(req.body);
    if (!confirmation.ok) return reply.code(400).send({ error: confirmation.error });
    // The confirmation phrase stops a stray DELETE; step-up stops a stolen
    // session from erasing the account. Integration keys cannot erase accounts.
    if (!(await requireStepUp(user.id, req.body))) {
      return reply.code(403).send({
        error: 'برای حذف حساب، رمز عبور یا کد فعلی لازم است.',
        stepUpRequired: true,
      });
    }

    const plan = buildDeletionPlan(user.id);
    // Explicit (non-cascading) purges and the User deletion are one atomic
    // unit: either everything for this account is gone, or nothing is.
    const removed = await prisma.$transaction(async (tx) => {
      // Serialise the last-superadmin check with every other account deletion:
      // two concurrent requests could otherwise both count 2 and delete both.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('kanzhe:last-superadmin'))`;
      const row = await tx.user.findUnique({ where: { id: plan.userId }, select: { role: true } });
      if (row?.role === 'superadmin') {
        const superadmins = await tx.user.count({ where: { role: 'superadmin' } });
        if (superadmins <= 1) return null;
      }
      const linkTokens = await tx.telegramLinkToken.deleteMany({ where: { userId: plan.userId } });
      const plays = await tx.playEvent.deleteMany({ where: { userId: plan.userId } });
      // Deleting the User cascades sessions, API keys, links, playlists, rooms…
      await tx.user.delete({ where: plan.deleteUser.where });
      return {
        telegramLinkTokens: linkTokens.count,
        playEvents: plays.count,
      };
    });

    if (!removed) {
      return reply.code(409).send({ error: 'آخرین سوپرادمین را نمی‌توان حذف کرد.' });
    }
    return { ok: true, removed };
  });
}
