import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest, type AuthedUser } from './auth';
import { getConfigValueCached } from './lib/config-cache';
import { requireStepUp } from './step-up';

/**
 * Per-module ACL (docs/ADMIN.md §1). A role is granted `read`/`write` on a set
 * of modules; a route asks for the module it touches and the action it performs.
 *
 * The matrix is deliberately data, not scattered checks, so it can be shown in
 * the panel (`GET /api/v1/admin/acl`) and reviewed in one place. `superadmin`
 * is all-powerful; `bot` (an API key) and plain `user` are denied everything.
 * This is the *default* matrix — an override table is future work.
 */
export type AdminRole = 'superadmin' | 'editor' | 'moderator' | 'viewer' | 'bot' | 'user';
export type AdminModule = 'sources' | 'tracks' | 'ingest' | 'downloads' | 'users' | 'keys' | 'webhooks' | 'config' | 'audit' | 'jobs' | 'backup' | 'analytics' | 'moderation';
export type Action = 'read' | 'write';

const RW: Action[] = ['read', 'write'];
const R: Action[] = ['read'];

export const ROLE_MATRIX: Record<AdminRole, Partial<Record<AdminModule, Action[]>>> = {
  superadmin: {}, // implicit: everything
  editor: {
    sources: RW, tracks: RW, ingest: RW, downloads: RW, webhooks: RW, audit: R, keys: R, config: R, jobs: RW, analytics: R, moderation: RW,
  },
  // Moderators moderate the community (comments, rooms, reports) and keep
  // read-only catalogue access; the old matrix left them unable to delete a
  // comment or open the room monitor that their own menu linked to.
  moderator: { tracks: R, downloads: R, audit: R, analytics: R, moderation: RW },
  viewer: { sources: R, tracks: R, downloads: R, webhooks: R, config: R, audit: R, analytics: R, moderation: R },
  bot: {},
  user: {},
};

export const ADMIN_MODULES: AdminModule[] = ['sources', 'tracks', 'ingest', 'downloads', 'users', 'keys', 'webhooks', 'config', 'audit', 'jobs', 'backup', 'analytics', 'moderation'];

/**
 * Modules whose data is too sensitive for a coarse `read`/`write` grant: an API
 * key issued for "read" used to reach every one of them, so a bot key could
 * download the whole backup, the user table and the audit trail. A key now has
 * to name them explicitly (`users:read`, `backup:read`, …). Personal data has
 * its own `personal:read` / `personal:write` scopes — see `hasPersonalAccess`.
 */
export const SENSITIVE_MODULES: AdminModule[] = ['users', 'keys', 'backup', 'audit', 'config', 'webhooks'];

/**
 * Personal data (likes, playlists, listening history, profiles, follows,
 * notifications, rooms/chat) is NOT an admin module and is never granted by a
 * coarse `read`/`write` scope. A key must name it explicitly, and even then it
 * never receives owner-only secrets such as a playlist's invite code.
 */
export const PERSONAL_READ_SCOPE = 'personal:read';
export const PERSONAL_WRITE_SCOPE = 'personal:write';

/** One scope per API key: a module, a module:action pair, `read`/`write`, or `*`. */
export const VALID_API_SCOPE = /^[a-z]+(?::(?:read|write))?$|^\*$/;

export function isValidApiScope(value: unknown): value is string {
  return typeof value === 'string' && VALID_API_SCOPE.test(value);
}

/** True for an interactive session, or a key explicitly scoped to read personal data. */
export function hasPersonalAccess(user: Pick<AuthedUser, 'kind' | 'scopes'>): boolean {
  return user.kind === 'session' || (user.scopes ?? []).some((scope) => scope === PERSONAL_READ_SCOPE || scope === PERSONAL_WRITE_SCOPE);
}

/** Personal mutations deliberately require a separate grant; read keys are GET-only. */
export function hasPersonalWrite(user: Pick<AuthedUser, 'kind' | 'scopes'>): boolean {
  return user.kind === 'session' || (user.scopes ?? []).includes(PERSONAL_WRITE_SCOPE);
}

/**
 * API-key scopes are module names (`tracks`), module:action pairs
 * (`tracks:read`) or the coarse `read` / `write` grants. `*` and `admin` mean
 * everything. A write grant implies read; the reverse does not hold.
 *
 * The coarse grants deliberately skip SENSITIVE_MODULES — `read` is a "public
 * catalogue" grant, not a master key.
 */
export function scopesAllow(scopes: string[], module: AdminModule, action: Action): boolean {
  if (scopes.includes('*') || scopes.includes('admin')) return true;
  const coarse = !SENSITIVE_MODULES.includes(module);
  if (coarse && scopes.includes(action)) return true;
  if (scopes.includes(module)) return true;
  if (scopes.includes(`${module}:${action}`)) return true;
  return action === 'read' && scopes.includes(`${module}:write`);
}

export function can(role: string, module: AdminModule, action: Action, scopes?: string[]): boolean {
  if (role === 'superadmin') return true;
  // A bot key authenticates as its owner but is constrained by its own scopes,
  // never by the owner's role. Storing scopes and not checking them made every
  // key effectively a superadmin key.
  if (role === 'bot') return scopesAllow(scopes ?? [], module, action);
  const mods = ROLE_MATRIX[role as AdminRole];
  if (!mods) return false;
  const actions = mods[module];
  return !!actions && actions.includes(action);
}

export const TOTP_REQUIRED_ROLES = ['superadmin', 'editor', 'moderator'] as const;

/** Default for the admin 2FA gate; mirrors CONFIG_DEFAULTS in config.ts. */
const REQUIRE_2FA_DEFAULT = true;

/**
 * Bootstrap grace: a fresh install has no enrolled superadmin yet. Enforcing
 * 2FA there would lock every admin out of the panel with no way to enrol, so
 * the gate yields until at least one superadmin has confirmed TOTP.
 */
let totpEnrolledCache: { count: number; at: number } | null = null;
async function anySuperadminHasTotp(): Promise<boolean> {
  if (totpEnrolledCache && Date.now() - totpEnrolledCache.at < 30_000) return totpEnrolledCache.count > 0;
  try {
    const count = await prisma.user.count({ where: { role: 'superadmin', totpEnabled: true } });
    totpEnrolledCache = { count, at: Date.now() };
    return count > 0;
  } catch {
    // A DB hiccup must not silently disable the gate; fail closed.
    return true;
  }
}

/** Test-only cache reset so the grace check is deterministic. */
export function resetTotpEnrolledCache(): void {
  totpEnrolledCache = null;
}

/**
 * Step-up gate for sensitive admin mutations: an interactive session must
 * re-prove the account password or a current TOTP code. API keys have no
 * interactive factor and stay bound by their own narrow scopes.
 */
export async function adminStepUp(user: Pick<AuthedUser, 'id' | 'kind'>, body: unknown): Promise<boolean> {
  if (user.kind !== 'session') return true;
  return requireStepUp(user.id, body);
}

/** The 403 body the panel recognises to open its step-up dialog and retry. */
export const STEP_UP_REQUIRED = {
  error: 'برای این عملیات حساس، رمز عبور یا کد تأیید دو مرحله‌ای را دوباره وارد کن.',
  code: 'step_up_required',
} as const;

export async function requirePermission(
  req: { headers: Record<string, string | string[] | undefined> },
  module: AdminModule,
  action: Action,
) {
  const user = await userFromRequest(req);
  if (!user || !can(user.role, module, action, user.scopes)) return null;
  // Opt-in hard gate. Read the flag directly from Config to avoid an import
  // cycle (config.ts already imports this module for its own routes). API keys
  // are bots by construction and cannot enrol in TOTP, so they are exempt.
  if (user.kind === 'session' && (TOTP_REQUIRED_ROLES as readonly string[]).includes(user.role) && !user.totpEnabled) {
    const flag = await getConfigValueCached('require2FAForAdmin', async () =>
      (await prisma.config.findUnique({ where: { key: 'require2FAForAdmin' }, select: { value: true } }))?.value);
    // Unset means "use the default" (true). A fresh install where nobody has
    // enrolled yet keeps a bootstrap grace so the panel cannot lock itself out.
    const enforced = flag === undefined ? REQUIRE_2FA_DEFAULT : flag === 'true';
    if (enforced && (await anySuperadminHasTotp())) return null;
  }
  return user;
}

/**
 * True when the caller can reach the admin panel at all — i.e. holds read on at
 * least one module. Used to gate `GET /admin/acl` itself: the old check keyed on
 * `sources:read`, so a moderator (tracks/downloads/audit/analytics only) was
 * locked out of the endpoint that describes what they *can* see, and the panel
 * rendered empty. `bot` counts if its scopes grant any module.
 */
export function hasAnyAdmin(role: string, scopes?: string[]): boolean {
  if (role === 'superadmin') return true;
  if (role === 'bot') return (scopes ?? []).some((s) => s === '*' || s === 'admin' || s === 'read' || s === 'write' || ADMIN_MODULES.includes(s.split(':')[0] as AdminModule));
  const mods = ROLE_MATRIX[role as AdminRole];
  return !!mods && Object.keys(mods).length > 0;
}

/** Resolve the role matrix with superadmin's implicit full access made explicit. */
function fullRoleMatrix(): Record<string, Record<string, Action[]>> {
  const matrix: Record<string, Record<string, Action[]>> = { superadmin: {} };
  for (const m of ADMIN_MODULES) matrix.superadmin[m] = RW;
  for (const [role, mods] of Object.entries(ROLE_MATRIX)) {
    if (role === 'superadmin') continue;
    matrix[role] = mods as Record<string, Action[]>;
  }
  return matrix;
}

function effectivePermissions(user: Pick<AuthedUser, 'role' | 'scopes'>): Record<string, Action[]> {
  const mine: Record<string, Action[]> = {};
  for (const m of ADMIN_MODULES) {
    const a: Action[] = [];
    if (can(user.role, m, 'read', user.scopes)) a.push('read');
    if (can(user.role, m, 'write', user.scopes)) a.push('write');
    if (a.length) mine[m] = a;
  }
  return mine;
}

export async function registerAclRoutes(app: FastifyInstance) {
  /** The matrix + the caller's own effective permissions (used to shape the panel). */
  app.get('/api/v1/admin/acl', async (req, reply) => {
    const user = await userFromRequest(req);
    // Anyone with at least one admin module may read their own effective access;
    // the panel uses `mine` to decide which sections to fetch and show.
    if (!user || !hasAnyAdmin(user.role, user.scopes)) return reply.code(403).send({ error: 'unauthorized' });
    return { role: user.role, modules: ADMIN_MODULES, matrix: fullRoleMatrix(), mine: effectivePermissions(user) };
  });

  /**
   * The access screen: the role matrix for every admin, plus the admin roster
   * (2FA, live sessions, last activity, 30-day action count) for callers who
   * may read the user table. Role changes still go through PATCH /admin/users/:id
   * (users:write + step-up).
   */
  app.get('/api/v1/admin/access', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasAnyAdmin(user.role, user.scopes)) return reply.code(403).send({ error: 'unauthorized' });
    const canReadUsers = can(user.role, 'users', 'read', user.scopes);
    let admins: Array<{
      id: string; email: string; displayName: string; username: string | null;
      role: string; totpEnabled: boolean; createdAt: Date; sessions: number;
      lastActivityAt: Date | null; actions30d: number;
    }> | undefined;
    if (canReadUsers) {
      const now = new Date();
      const since = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
      const rows = await prisma.user.findMany({
        where: { role: { in: ['superadmin', 'editor', 'moderator', 'viewer'] } },
        select: { id: true, email: true, displayName: true, username: true, role: true, totpEnabled: true, createdAt: true },
        orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
        take: 200,
      });
      const ids = rows.map((r) => r.id);
      const [lastSeen, actionCounts, sessionCounts] = await Promise.all([
        prisma.auditLog.groupBy({ by: ['actorId'], where: { actorId: { in: ids } }, _max: { createdAt: true } }),
        prisma.auditLog.groupBy({ by: ['actorId'], where: { actorId: { in: ids }, createdAt: { gte: since } }, _count: { _all: true } }),
        prisma.session.groupBy({ by: ['userId'], where: { userId: { in: ids }, expiresAt: { gt: now } }, _count: { _all: true } }),
      ]);
      const lastMap = new Map(lastSeen.map((r) => [r.actorId, r._max.createdAt]));
      const actionMap = new Map(actionCounts.map((r) => [r.actorId, r._count._all]));
      const sessionMap = new Map(sessionCounts.map((r) => [r.userId, r._count._all]));
      admins = rows.map((r) => ({
        ...r,
        totpEnabled: r.totpEnabled,
        sessions: sessionMap.get(r.id) ?? 0,
        lastActivityAt: lastMap.get(r.id) ?? null,
        actions30d: actionMap.get(r.id) ?? 0,
      }));
    }
    return {
      role: user.role,
      modules: ADMIN_MODULES,
      sensitiveModules: SENSITIVE_MODULES,
      matrix: fullRoleMatrix(),
      mine: effectivePermissions(user),
      canManage: can(user.role, 'users', 'write', user.scopes),
      admins,
    };
  });
}
