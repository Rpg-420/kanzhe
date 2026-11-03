import type { FastifyInstance } from 'fastify';
import { userFromRequest } from './auth';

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
export type AdminModule = 'sources' | 'tracks' | 'ingest' | 'downloads' | 'users' | 'keys' | 'webhooks' | 'config' | 'audit' | 'jobs' | 'backup' | 'analytics';
export type Action = 'read' | 'write';

const RW: Action[] = ['read', 'write'];
const R: Action[] = ['read'];

export const ROLE_MATRIX: Record<AdminRole, Partial<Record<AdminModule, Action[]>>> = {
  superadmin: {}, // implicit: everything
  editor: {
    sources: RW, tracks: RW, ingest: RW, downloads: RW, webhooks: RW, audit: R, keys: R, config: R, jobs: RW, analytics: R,
  },
  moderator: { tracks: R, downloads: R, audit: R, analytics: R },
  viewer: { sources: R, tracks: R, downloads: R, webhooks: R, config: R, audit: R, analytics: R },
  bot: {},
  user: {},
};

export const ADMIN_MODULES: AdminModule[] = ['sources', 'tracks', 'ingest', 'downloads', 'users', 'keys', 'webhooks', 'config', 'audit', 'jobs', 'backup', 'analytics'];

/**
 * API-key scopes are module names (`tracks`), module:action pairs
 * (`tracks:read`) or the coarse `read` / `write` grants. `*` and `admin` mean
 * everything. A write grant implies read; the reverse does not hold.
 */
export function scopesAllow(scopes: string[], module: AdminModule, action: Action): boolean {
  if (scopes.includes('*') || scopes.includes('admin')) return true;
  if (scopes.includes(action)) return true;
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

export async function requirePermission(
  req: { headers: Record<string, string | string[] | undefined> },
  module: AdminModule,
  action: Action,
) {
  const user = await userFromRequest(req);
  if (!user || !can(user.role, module, action, user.scopes)) return null;
  return user;
}

export async function registerAclRoutes(app: FastifyInstance) {
  /** The matrix + the caller's own effective permissions (used to shape the panel). */
  app.get('/api/v1/admin/acl', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !can(user.role, 'sources', 'read')) return reply.code(403).send({ error: 'unauthorized' });
    const mine: Record<string, Action[]> = {};
    for (const m of ADMIN_MODULES) {
      const a: Action[] = [];
      if (can(user.role, m, 'read')) a.push('read');
      if (can(user.role, m, 'write')) a.push('write');
      if (a.length) mine[m] = a;
    }
    // Resolve superadmin's implicit full access into an explicit map for display.
    const matrix: Record<string, Record<string, Action[]>> = { superadmin: {} };
    for (const m of ADMIN_MODULES) matrix.superadmin[m] = RW;
    for (const [role, mods] of Object.entries(ROLE_MATRIX)) {
      if (role === 'superadmin') continue;
      matrix[role] = mods as Record<string, Action[]>;
    }
    return { role: user.role, modules: ADMIN_MODULES, matrix, mine };
  });
}
