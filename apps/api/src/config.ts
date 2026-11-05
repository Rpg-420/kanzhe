import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { auditFromReq } from './audit';
import { requirePermission } from './acl';

/**
 * Feature flags — changeable at runtime without a redeploy (docs/ADMIN.md §3).
 *
 * Values live in the `Config` table as strings ("true"/"false"). Anything not
 * yet stored falls back to the default below, so a fresh database behaves the
 * same as a migrated one.
 */
export const CONFIG_DEFAULTS: Record<string, boolean> = {
  registrationEnabled: true,
  releaseRadarEnabled: true,
};

export async function getConfigFlag(key: string, fallback = false): Promise<boolean> {
  const row = await prisma.config.findUnique({ where: { key } });
  if (row) return row.value === 'true';
  return key in CONFIG_DEFAULTS ? CONFIG_DEFAULTS[key] : fallback;
}

export async function getAllConfigFlags(): Promise<Record<string, boolean>> {
  const rows = await prisma.config.findMany();
  const out: Record<string, boolean> = { ...CONFIG_DEFAULTS };
  for (const r of rows) out[r.key] = r.value === 'true';
  return out;
}

export async function setConfigFlag(key: string, value: boolean) {
  return prisma.config.upsert({
    where: { key },
    update: { value: String(value) },
    create: { key, value: String(value) },
  });
}

/**
 * Numeric settings (e.g. `auditRetentionDays`) share the `Config` table with the
 * boolean flags, stored as strings. Unset → the caller's fallback, so a fresh DB
 * behaves like a migrated one.
 */
export async function getConfigNumber(key: string, fallback: number): Promise<number> {
  const row = await prisma.config.findUnique({ where: { key } });
  if (!row) return fallback;
  const n = Number(row.value);
  return Number.isFinite(n) ? n : fallback;
}

export async function setConfigValue(key: string, value: string) {
  return prisma.config.upsert({
    where: { key },
    update: { value },
    create: { key, value },
  });
}

async function requireAdmin(req: { headers: Record<string, string | string[] | undefined> }) {
  return requirePermission(req, 'config', 'write');
}

export async function registerConfigRoutes(app: FastifyInstance) {
  /** Public flags the client needs before it renders (no secrets here). */
  app.get('/api/v1/config', async () => ({ flags: await getAllConfigFlags() }));

  app.get('/api/v1/admin/config', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { flags: await getAllConfigFlags() };
  });

  app.post('/api/v1/admin/config/:key', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { key } = req.params as { key: string };
    const { value } = (req.body ?? {}) as { value?: unknown };
    if (typeof value !== 'boolean') return reply.code(400).send({ error: 'value باید boolean باشد' });
    const row = await setConfigFlag(key, value);
    await auditFromReq(req, 'config.set', { type: 'config', id: key }, undefined, { value });
    return { config: row };
  });
}
