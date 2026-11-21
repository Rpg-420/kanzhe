import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { generateApiKey } from './auth';
import { auditFromReq } from './audit';
import { requirePermission, isValidApiScope } from './acl';

/**
 * Admin CRUD for bot API keys (docs/ADMIN.md §3).
 *
 * A created key is returned **once** in the response and never stored in
 * plaintext — only its sha256 hash is persisted, plus a short `prefix` so the
 * list is recognisable. Revocation is a soft delete (`revokedAt`), so audit
 * trails keep pointing at a row that still exists.
 */
async function requireAdmin(req: { headers: Record<string, string | string[] | undefined> }) {
  return requirePermission(req, 'keys', 'write');
}

/** Session-only provisioning; bot scope containment is checked as defense in depth. */
export function apiKeyCreateError(
  caller: { kind: string; role: string; scopes?: readonly string[] },
  requestedScopes: readonly string[],
): string | null {
  if (caller.kind === 'session') return null;
  const callerScopes = new Set(caller.scopes ?? []);
  if (caller.role === 'bot' && !requestedScopes.every((scope) => callerScopes.has(scope))) {
    return 'Requested API scopes must be a subset of the caller scopes.';
  }
  return 'An interactive session is required to create an API key.';
}

export async function registerApiKeyRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/api-keys', async (req, reply) => {
    if (!(await requirePermission(req, 'keys', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const keys = await prisma.apiKey.findMany({
      select: { id: true, name: true, prefix: true, scopes: true, lastUsedAt: true, revokedAt: true, expiresAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    return { keys };
  });

  app.post('/api/v1/admin/api-keys', async (req, reply) => {
    const admin = await requireAdmin(req);
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { name, scopes, expiresAt } = (req.body ?? {}) as { name?: string; scopes?: string[]; expiresAt?: string };
    const rawScopes = Array.isArray(scopes) ? scopes : [];
    const createError = apiKeyCreateError(admin, rawScopes);
    if (createError) return reply.code(403).send({ error: createError });
    if (!name?.trim()) return reply.code(400).send({ error: 'name لازم است' });
    // Duplicates are harmless — store each scope once. Only genuinely malformed
    // values are rejected; counting `rawScopes.length - cleanScopes.length`
    // mistook a repeated valid scope for an invalid one (and listed nothing).
    const invalidScopes = rawScopes.filter((s) => !isValidApiScope(s));
    const cleanScopes = [...new Set(rawScopes.filter(isValidApiScope))];
    // An empty scope list used to silently become `['read']`, which read as a
    // harmless catalogue grant but actually opened every admin module. Refuse
    // instead of guessing what the operator meant.
    if (cleanScopes.length === 0) {
      return reply.code(400).send({ error: 'حداقل یک scope لازم است — مثلاً tracks:read یا playlists:read.' });
    }
    if (invalidScopes.length > 0) {
      return reply.code(400).send({ error: `scope نامعتبر: ${invalidScopes.join(', ')}` });
    }
    let expiry: Date | null = null;
    if (typeof expiresAt === 'string' && expiresAt) {
      const parsed = new Date(expiresAt);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        return reply.code(400).send({ error: 'expiresAt باید تاریخ آینده باشد.' });
      }
      expiry = parsed;
    }
    const { raw, prefix, keyHash } = generateApiKey();
    const key = await prisma.apiKey.create({
      data: { name: name.trim(), prefix, keyHash, userId: admin.id, scopes: cleanScopes, expiresAt: expiry },
      select: { id: true, name: true, prefix: true, scopes: true, expiresAt: true, createdAt: true },
    });
    // `key` (plaintext) is shown exactly once and is unrecoverable afterwards.
    await auditFromReq(req, 'apikey.create', { type: 'apikey', id: key.id }, undefined, { name: key.name, scopes: key.scopes });
    return { key, apiKey: raw };
  });

  app.delete('/api/v1/admin/api-keys/:id', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const key = await prisma.apiKey.findUnique({ where: { id } });
    if (!key) return reply.code(404).send({ error: 'not found' });
    await prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
    await auditFromReq(req, 'apikey.revoke', { type: 'apikey', id }, undefined, { name: key.name });
    return { ok: true };
  });
}
