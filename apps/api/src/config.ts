import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { auditFromReq } from './audit';
import { requirePermission } from './acl';
import {
  DEFAULT_MEDIA_MODE,
  MEDIA_ROUTING_KEY,
  parseMediaRoutingHosts,
  parseMediaRoutingMode,
  type MediaPlaybackMode,
  type MediaRouting,
} from './lib/media-routing';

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
  // Opt-in: self-hosted installs keep working; turn this on once admins have
  // enrolled in TOTP at /profile/security.
  require2FAForAdmin: false,
  monthlyRecapEnabled: true,
  requireApprovalForDestructive: false,
};

export async function getConfigFlag(key: string, fallback = false): Promise<boolean> {
  const row = await prisma.config.findUnique({ where: { key } });
  if (row) return row.value === 'true';
  return key in CONFIG_DEFAULTS ? CONFIG_DEFAULTS[key] : fallback;
}

export async function getAllConfigFlags(): Promise<Record<string, boolean>> {
  const rows = await prisma.config.findMany();
  const out: Record<string, boolean> = { ...CONFIG_DEFAULTS };
  for (const r of rows) {
    // Only declared flags are flags. `Config` also stores numbers
    // (`auditRetentionDays`) and JSON (`mediaRouting`); coercing those to
    // booleans published `false` for a setting that was never a flag, which is
    // exactly the kind of invented value this codebase refuses elsewhere.
    if (r.key in CONFIG_DEFAULTS) out[r.key] = r.value === 'true';
  }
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

/**
 * Which CDN hosts must be played *through* this API rather than handed to the
 * client as an absolute URL (IDEAS-BACKLOG #13). A routing decision is data, so
 * it lives in the `Config` table and is editable at runtime; an unset or
 * hand-edited value falls back to "route nothing", never to a guess.
 */
export async function getMediaRouting(): Promise<MediaRouting> {
  const row = await prisma.config.findUnique({ where: { key: MEDIA_ROUTING_KEY } });
  if (!row) return { mode: DEFAULT_MEDIA_MODE, hosts: [] };
  try {
    const stored = JSON.parse(row.value) as { hosts?: unknown; mode?: unknown } | null;
    const parsed = parseMediaRoutingHosts(stored?.hosts);
    const mode = parseMediaRoutingMode(stored?.mode);
    return {
      mode: mode.ok && mode.mode ? mode.mode : DEFAULT_MEDIA_MODE,
      hosts: parsed.ok ? parsed.hosts : [],
    };
  } catch {
    return { mode: DEFAULT_MEDIA_MODE, hosts: [] };
  }
}

export async function setMediaRouting(hosts: string[], mode: MediaPlaybackMode = DEFAULT_MEDIA_MODE): Promise<MediaRouting> {
  await setConfigValue(MEDIA_ROUTING_KEY, JSON.stringify({ mode, hosts }));
  return { mode, hosts };
}

async function requireAdmin(req: { headers: Record<string, string | string[] | undefined> }) {
  return requirePermission(req, 'config', 'write');
}

export async function registerConfigRoutes(app: FastifyInstance) {
  /** Public flags the client needs before it renders (no secrets here). */
  app.get('/api/v1/config', async () => {
    const [flags, mediaRouting] = await Promise.all([getAllConfigFlags(), getMediaRouting()]);
    return { flags, mediaRouting };
  });

  /**
   * Replace the media-routing host list. Same `config:write` gate as the flag
   * route next to it; the before/after lands in the audit trail because this
   * changes where a client is told to fetch audio from.
   */
  app.patch('/api/v1/admin/config/media-routing', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { hosts, mode } = (req.body ?? {}) as { hosts?: unknown; mode?: unknown };
    const parsed = parseMediaRoutingHosts(hosts);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    const parsedMode = parseMediaRoutingMode(mode);
    if (!parsedMode.ok) return reply.code(400).send({ error: parsedMode.error });
    const before = await getMediaRouting();
    const after = await setMediaRouting(parsed.hosts, parsedMode.mode ?? before.mode);
    await auditFromReq(req, 'config.media-routing', { type: 'config', id: MEDIA_ROUTING_KEY }, before, after);
    return { mediaRouting: after };
  });

  app.get('/api/v1/admin/config', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { flags: await getAllConfigFlags() };
  });

  app.post('/api/v1/admin/config/:key', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { key } = req.params as { key: string };
    const { value } = (req.body ?? {}) as { value?: unknown };
    if (typeof value !== 'boolean') return reply.code(400).send({ error: 'value باید boolean باشد' });
    // Only declared boolean flags may be written here. `Config` also stores
    // `mediaRouting` (JSON) and `auditRetentionDays` (a number); an arbitrary
    // key would let this boolean route clobber either with "true"/"false".
    if (!Object.prototype.hasOwnProperty.call(CONFIG_DEFAULTS, key)) return reply.code(400).send({ error: 'unknown config flag' });
    const current = await prisma.config.findUnique({ where: { key } });
    const effective = current ? current.value === 'true' : CONFIG_DEFAULTS[key];
    // A no-op toggle is not a change: don't write the row or pollute the audit
    // trail with an event that changed nothing.
    if (effective === value) return { config: current ?? { key, value: String(value) }, unchanged: true };
    const row = await setConfigFlag(key, value);
    await auditFromReq(req, 'config.set', { type: 'config', id: key }, undefined, { value });
    return { config: row };
  });
}
