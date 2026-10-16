import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest, generateApiKey } from './auth';
import { auditFromReq } from './audit';

/**
 * Admin CRUD for bot API keys (docs/ADMIN.md §3).
 *
 * A created key is returned **once** in the response and never stored in
 * plaintext — only its sha256 hash is persisted, plus a short `prefix` so the
 * list is recognisable. Revocation is a soft delete (`revokedAt`), so audit
 * trails keep pointing at a row that still exists.
 */
async function requireAdmin(req: { headers: Record<string, string | string[] | undefined> }) {
  const user = await userFromRequest(req);
  if (!user || !['superadmin', 'editor'].includes(user.role)) return null;
  return user;
}

export async function registerApiKeyRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/api-keys', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const keys = await prisma.apiKey.findMany({
      select: { id: true, name: true, prefix: true, scopes: true, lastUsedAt: true, revokedAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    return { keys };
  });

  app.post('/api/v1/admin/api-keys', async (req, reply) => {
    const admin = await requireAdmin(req);
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { name, scopes } = (req.body ?? {}) as { name?: string; scopes?: string[] };
    if (!name?.trim()) return reply.code(400).send({ error: 'name لازم است' });
    const { raw, prefix, keyHash } = generateApiKey();
    const key = await prisma.apiKey.create({
      data: { name: name.trim(), prefix, keyHash, userId: admin.id, scopes: scopes?.length ? scopes : ['read'] },
      select: { id: true, name: true, prefix: true, scopes: true, createdAt: true },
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
