import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { auditFromReq } from './audit';
import { requirePermission } from './acl';
import { getConfigValueCached, invalidateConfigValue } from './lib/config-cache';
import {
  DEFAULT_MEDIA_MODE,
  MEDIA_ROUTING_KEY,
  parseMediaRoutingExtras,
  parseMediaRoutingHosts,
  parseMediaRoutingMode,
  type MediaPlaybackMode,
  type MediaRouting,
  type MediaRoutingExtras,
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
  // Admin console requires an enrolled TOTP factor by default. A fresh install
  // keeps a bootstrap grace (see requirePermission) until the first superadmin
  // confirms TOTP, so the panel can never lock itself out before enrolment.
  require2FAForAdmin: true,
  monthlyRecapEnabled: true,
  requireApprovalForDestructive: false,
  // Guests (no account) can pin audio for offline listening by default;
  // turn this off to keep offline downloads for signed-in members only.
  guestOfflineAllowed: true,
};

export async function getConfigFlag(key: string, fallback = false): Promise<boolean> {
  const value = await getConfigValueCached(key, async () =>
    (await prisma.config.findUnique({ where: { key }, select: { value: true } }))?.value);
  if (value !== undefined) return value === 'true';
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
  const row = await prisma.config.upsert({
    where: { key },
    update: { value: String(value) },
    create: { key, value: String(value) },
  });
  invalidateConfigValue(key);
  return row;
}

/**
 * Numeric settings (e.g. `auditRetentionDays`) share the `Config` table with the
 * boolean flags, stored as strings. Unset → the caller's fallback, so a fresh DB
 * behaves like a migrated one.
 */
export async function getConfigNumber(key: string, fallback: number): Promise<number> {
  const value = await getConfigValueCached(key, async () =>
    (await prisma.config.findUnique({ where: { key }, select: { value: true } }))?.value);
  if (value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export async function setConfigValue(key: string, value: string) {
  const row = await prisma.config.upsert({
    where: { key },
    update: { value },
    create: { key, value },
  });
  invalidateConfigValue(key);
  return row;
}

/**
 * Which CDN hosts must be played *through* this API rather than handed to the
 * client as an absolute URL (IDEAS-BACKLOG #13). A routing decision is data, so
 * it lives in the `Config` table and is editable at runtime; an unset or
 * hand-edited value falls back to "route nothing", never to a guess.
 */
/**
 * Synchronous snapshot of the storage-plan switches, for serializers.
 *
 * `publicTrack` is synchronous and called from dozens of routes, so the routing
 * table is mirrored here whenever it is read or written (and once at app
 * startup). Until that first read everything is off, which is the safe default.
 */
export interface PlaybackSnapshot {
  preferHot: boolean;
  hotBase: string | null;
  directBase: string | null;
  coverBase: string | null;
}

let playbackSnapshot: PlaybackSnapshot = { preferHot: false, hotBase: null, directBase: null, coverBase: null };

export function getPlaybackSnapshot(): PlaybackSnapshot {
  return playbackSnapshot;
}

function envPublicBase(name: string): string | null {
  const raw = (process.env[name] ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s?#]+$/i.test(raw) ? raw : null;
}

function applyRoutingSnapshot(routing: MediaRouting): MediaRouting {
  playbackSnapshot = {
    preferHot: routing.preferHot === true,
    hotBase: routing.hotBase ?? envPublicBase('MEDIA_HOT_PUBLIC_BASE'),
    directBase: routing.directBase ?? envPublicBase('MEDIA_HOT_DIRECT_BASE'),
    coverBase: routing.coverBase ?? envPublicBase('MEDIA_COVER_PUBLIC_BASE'),
  };
  return routing;
}

/** Reload the routing table into the serializer snapshot (startup / after writes). */
export async function refreshPlaybackSnapshot(): Promise<PlaybackSnapshot> {
  await getMediaRouting();
  return playbackSnapshot;
}

function pickExtras(route: MediaRouting): MediaRoutingExtras {
  const out: MediaRoutingExtras = {};
  if (route.preferHot !== undefined) out.preferHot = route.preferHot;
  if (route.variantToCdn !== undefined) out.variantToCdn = route.variantToCdn;
  if (route.hotBase !== undefined) out.hotBase = route.hotBase;
  if (route.directBase !== undefined) out.directBase = route.directBase;
  if (route.coverBase !== undefined) out.coverBase = route.coverBase;
  return out;
}

export async function getMediaRouting(): Promise<MediaRouting> {
  const row = await prisma.config.findUnique({ where: { key: MEDIA_ROUTING_KEY } });
  if (!row) return applyRoutingSnapshot({ mode: DEFAULT_MEDIA_MODE, hosts: [] });
  try {
    const stored = JSON.parse(row.value) as Record<string, unknown> | null;
    const parsed = parseMediaRoutingHosts(stored?.hosts);
    const mode = parseMediaRoutingMode(stored?.mode);
    const routing: MediaRouting = {
      mode: mode.ok && mode.mode ? mode.mode : DEFAULT_MEDIA_MODE,
      hosts: parsed.ok ? parsed.hosts : [],
    };
    const extras = parseMediaRoutingExtras(stored ?? {});
    if (extras.ok) Object.assign(routing, extras.extras);
    return applyRoutingSnapshot(routing);
  } catch {
    return applyRoutingSnapshot({ mode: DEFAULT_MEDIA_MODE, hosts: [] });
  }
}

export async function setMediaRouting(
  hosts: string[],
  mode: MediaPlaybackMode = DEFAULT_MEDIA_MODE,
  extras: MediaRoutingExtras = {},
): Promise<MediaRouting> {
  const routing: MediaRouting = { mode, hosts, ...extras };
  const stored: Record<string, unknown> = { mode, hosts };
  for (const key of ['preferHot', 'variantToCdn', 'hotBase', 'directBase', 'coverBase'] as const) {
    if (routing[key] !== undefined) stored[key] = routing[key];
  }
  await setConfigValue(MEDIA_ROUTING_KEY, JSON.stringify(stored));
  return applyRoutingSnapshot(routing);
}

async function requireAdmin(req: { headers: Record<string, string | string[] | undefined> }) {
  return requirePermission(req, 'config', 'write');
}

export const ANNOUNCEMENT_KEY = 'announcement';

export interface SiteAnnouncement {
  text: string;
  level: 'info' | 'warning';
}

export async function getAnnouncement(): Promise<SiteAnnouncement | null> {
  const value = await getConfigValueCached(ANNOUNCEMENT_KEY, async () =>
    (await prisma.config.findUnique({ where: { key: ANNOUNCEMENT_KEY }, select: { value: true } }))?.value);
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as { text?: unknown; level?: unknown } | null;
    const text = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
    if (!text) return null;
    const level = parsed?.level === 'warning' ? 'warning' : 'info';
    return { text, level };
  } catch {
    return null;
  }
}

export async function setAnnouncement(text: string, level: 'info' | 'warning'): Promise<SiteAnnouncement | null> {
  const clean = text.trim().slice(0, 300);
  if (!clean) {
    await prisma.config.deleteMany({ where: { key: ANNOUNCEMENT_KEY } });
    invalidateConfigValue(ANNOUNCEMENT_KEY);
    return null;
  }
  const payload: SiteAnnouncement = { text: clean, level: level === 'warning' ? 'warning' : 'info' };
  await setConfigValue(ANNOUNCEMENT_KEY, JSON.stringify(payload));
  return payload;
}

/* ── White-Label Branding Engine ─────────────────────────────────────────── */

export const BRANDING_KEY = 'siteBranding';

export interface SiteBranding {
  brandName: string;
  tagline: string;
  description: string;
  logoLightUrl: string;
  logoDarkUrl: string;
  faviconUrl: string;
  accentColor: string;
  secondaryColor: string;
  heroTitle: string;
  heroSubtitle: string;
  footerText: string;
  seoKeywords: string;
  socialLinks: {
    telegram: string;
    instagram: string;
    github: string;
    website: string;
  };
}

export const DEFAULT_BRANDING: SiteBranding = {
  brandName: 'کانژه',
  tagline: 'پلیر موزیک فارسی و بین‌المللی',
  description: 'پخش موسیقی با کیفیت بالا، همگام‌سازی بین دستگاه‌ها، هوش مصنوعی و کارائوکه.',
  logoLightUrl: '/icon.svg',
  logoDarkUrl: '/icon.svg',
  faviconUrl: '/icon.svg',
  accentColor: '#1db9a3',
  secondaryColor: '#e8a33d',
  heroTitle: 'موسیقی واقعی، بدون محدودیت',
  heroSubtitle: 'آرشیو شخصی، میکس هوش مصنوعی، اتاق‌های گوش دادن هم‌زمان و کارائوکه',
  footerText: 'ساخته‌شده با عشق برای علاقه‌مندان به موسیقی',
  seoKeywords: 'موسیقی, پلیر موزیک, دانلود آهنگ, استریم موسیقی, Radio Kanzhe',
  socialLinks: {
    telegram: '',
    instagram: '',
    github: '',
    website: '',
  },
};

function sanitizeColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function sanitizeAssetUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().slice(0, 500);
  if (!trimmed) return '';
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
}

function sanitizeText(raw: unknown, fallback: string, maxLen = 200): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().slice(0, maxLen);
  return trimmed || fallback;
}

export function normalizeBranding(raw: unknown): SiteBranding {
  const obj = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const social = typeof obj.socialLinks === 'object' && obj.socialLinks !== null
    ? (obj.socialLinks as Record<string, unknown>)
    : {};
  return {
    brandName: sanitizeText(obj.brandName, DEFAULT_BRANDING.brandName, 80),
    tagline: sanitizeText(obj.tagline, DEFAULT_BRANDING.tagline, 140),
    description: sanitizeText(obj.description, DEFAULT_BRANDING.description, 320),
    logoLightUrl: sanitizeAssetUrl(obj.logoLightUrl, DEFAULT_BRANDING.logoLightUrl),
    logoDarkUrl: sanitizeAssetUrl(obj.logoDarkUrl, DEFAULT_BRANDING.logoDarkUrl),
    faviconUrl: sanitizeAssetUrl(obj.faviconUrl, DEFAULT_BRANDING.faviconUrl),
    accentColor: sanitizeColor(obj.accentColor, DEFAULT_BRANDING.accentColor),
    secondaryColor: sanitizeColor(obj.secondaryColor, DEFAULT_BRANDING.secondaryColor),
    heroTitle: sanitizeText(obj.heroTitle, DEFAULT_BRANDING.heroTitle, 140),
    heroSubtitle: sanitizeText(obj.heroSubtitle, DEFAULT_BRANDING.heroSubtitle, 240),
    footerText: sanitizeText(obj.footerText, DEFAULT_BRANDING.footerText, 240),
    seoKeywords: sanitizeText(obj.seoKeywords, DEFAULT_BRANDING.seoKeywords, 320),
    socialLinks: {
      telegram: sanitizeAssetUrl(social.telegram, ''),
      instagram: sanitizeAssetUrl(social.instagram, ''),
      github: sanitizeAssetUrl(social.github, ''),
      website: sanitizeAssetUrl(social.website, ''),
    },
  };
}

export async function getBranding(): Promise<SiteBranding> {
  const value = await getConfigValueCached(BRANDING_KEY, async () =>
    (await prisma.config.findUnique({ where: { key: BRANDING_KEY }, select: { value: true } }))?.value);
  if (!value) return DEFAULT_BRANDING;
  try {
    return normalizeBranding(JSON.parse(value));
  } catch {
    return DEFAULT_BRANDING;
  }
}

export async function setBranding(patch: Record<string, unknown>): Promise<SiteBranding> {
  const current = await getBranding();
  const merged = normalizeBranding({
    ...current,
    ...patch,
    socialLinks: {
      ...current.socialLinks,
      ...(typeof patch.socialLinks === 'object' && patch.socialLinks !== null ? patch.socialLinks : {}),
    },
  });
  await setConfigValue(BRANDING_KEY, JSON.stringify(merged));
  return merged;
}

export async function resetBranding(): Promise<SiteBranding> {
  await prisma.config.deleteMany({ where: { key: BRANDING_KEY } });
  invalidateConfigValue(BRANDING_KEY);
  return DEFAULT_BRANDING;
}

/**
 * The boot payload every web page loads before anything else. Declaring it makes
 * Fastify serialise it directly and pins the shape; `flags` and `announcement`
 * stay open on purpose (new feature flags and a future announcement body must
 * not be silently truncated).
 */
export function getStreamCdnUrl(): string | null {
  const raw = process.env.STREAM_CDN_URL?.trim().replace(/\/+$/, '') ?? '';
  return /^https?:\/\/[^/\s]+/i.test(raw) ? raw : null;
}

const CONFIG_RESPONSE = {
  type: 'object',
  required: ['flags', 'mediaRouting', 'announcement', 'branding'],
  properties: {
    flags: { type: 'object', additionalProperties: { type: 'boolean' } },
    mediaRouting: {
      type: 'object',
      required: ['mode', 'hosts'],
      properties: {
        mode: { type: 'string' },
        hosts: { type: 'array', items: { type: 'string' } },
        preferHot: { type: 'boolean' },
        variantToCdn: { type: 'boolean' },
        hotBase: { type: 'string', nullable: true },
        directBase: { type: 'string', nullable: true },
        coverBase: { type: 'string', nullable: true },
      },
    },
    streamCdnUrl: { type: 'string', nullable: true },
    announcement: { type: 'object', nullable: true, additionalProperties: true },
    branding: {
      type: 'object',
      required: [
        'brandName', 'tagline', 'description', 'logoLightUrl', 'logoDarkUrl', 'faviconUrl',
        'accentColor', 'secondaryColor', 'heroTitle', 'heroSubtitle', 'footerText',
        'seoKeywords', 'socialLinks',
      ],
      properties: {
        brandName: { type: 'string' },
        tagline: { type: 'string' },
        description: { type: 'string' },
        logoLightUrl: { type: 'string' },
        logoDarkUrl: { type: 'string' },
        faviconUrl: { type: 'string' },
        accentColor: { type: 'string' },
        secondaryColor: { type: 'string' },
        heroTitle: { type: 'string' },
        heroSubtitle: { type: 'string' },
        footerText: { type: 'string' },
        seoKeywords: { type: 'string' },
        socialLinks: {
          type: 'object',
          required: ['telegram', 'instagram', 'github', 'website'],
          properties: {
            telegram: { type: 'string' },
            instagram: { type: 'string' },
            github: { type: 'string' },
            website: { type: 'string' },
          },
        },
      },
    },
  },
} as const;
export const MOBILE_APP_CONFIG_KEY = 'mobileAppConfig';

export interface MobileAppConfig {
  versionCode: number;
  versionName: string;
  minSupportedVersionCode?: number;
  downloadUrl: string;
  releaseNotes: string;
}

export async function getMobileAppConfig(): Promise<MobileAppConfig | null> {
  try {
    const row = await prisma.config.findUnique({ where: { key: MOBILE_APP_CONFIG_KEY } });
    if (!row) return null;
    const parsed = JSON.parse(row.value) as Partial<MobileAppConfig>;
    if (!parsed || typeof parsed.versionCode !== 'number' || !parsed.versionName) return null;
    return {
      versionCode: parsed.versionCode,
      versionName: String(parsed.versionName),
      minSupportedVersionCode: typeof parsed.minSupportedVersionCode === 'number' ? parsed.minSupportedVersionCode : 1,
      downloadUrl: typeof parsed.downloadUrl === 'string' && parsed.downloadUrl ? parsed.downloadUrl : 'https://kanzhe.ir/downloads/kanzhe-mobile.apk',
      releaseNotes: typeof parsed.releaseNotes === 'string' ? parsed.releaseNotes : '',
    };
  } catch {
    return null;
  }
}

export async function setMobileAppConfig(cfg: MobileAppConfig): Promise<MobileAppConfig> {
  await prisma.config.upsert({
    where: { key: MOBILE_APP_CONFIG_KEY },
    update: { value: JSON.stringify(cfg) },
    create: { key: MOBILE_APP_CONFIG_KEY, value: JSON.stringify(cfg) },
  });
  return cfg;
}

export async function registerConfigRoutes(app: FastifyInstance) {
  /** Public flags the client needs before it renders (no secrets here). */


  app.get('/api/v1/config', {
    schema: { response: { 200: CONFIG_RESPONSE } },
  }, async () => {
    const [flags, mediaRouting, announcement, branding] = await Promise.all([
      getAllConfigFlags(),
      getMediaRouting(),
      getAnnouncement(),
      getBranding(),
    ]);
    return { flags, mediaRouting, streamCdnUrl: getStreamCdnUrl(), announcement, branding };
  });

  /** Public White-Label branding payload (safe defaults on a fresh DB). */
  app.get('/api/v1/branding', async () => ({
    branding: await getBranding(),
  }));

  app.get('/api/v1/admin/branding', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { branding: await getBranding(), defaults: DEFAULT_BRANDING };
  });

  app.patch('/api/v1/admin/branding', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const before = await getBranding();
    const after = await setBranding(body);
    await auditFromReq(req, 'config.branding', { type: 'config', id: BRANDING_KEY }, before, after);
    return { branding: after };
  });

  app.post('/api/v1/admin/branding/reset', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const before = await getBranding();
    const after = await resetBranding();
    await auditFromReq(req, 'config.branding.reset', { type: 'config', id: BRANDING_KEY }, before, after);
    return { branding: after };
  });

  /** Set or clear the global announcement banner shown on the home page. */
  app.patch('/api/v1/admin/config/announcement', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { text, level } = (req.body ?? {}) as { text?: unknown; level?: unknown };
    if (typeof text !== 'string') return reply.code(400).send({ error: 'متن اطلاعیه باید رشته باشد.' });
    const normLevel = level === 'warning' ? 'warning' : 'info';
    const before = await getAnnouncement();
    const after = await setAnnouncement(text, normLevel);
    await auditFromReq(req, 'config.announcement', { type: 'config', id: ANNOUNCEMENT_KEY }, before, after);
    return { announcement: after };
  });

  app.get('/api/v1/admin/relay-health', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const relayUrl = (process.env.EU_RELAY_URL ?? '').trim().replace(/\/+$/, '');
    if (!relayUrl) {
      return { configured: false, url: null, ok: false, status: null, latencyMs: null, error: 'EU_RELAY_URL تنظیم نشده است' };
    }
    const started = Date.now();
    try {
      const res = await fetch(`${relayUrl}/health`, { signal: AbortSignal.timeout(4000) });
      return {
        configured: true,
        url: relayUrl,
        ok: res.ok,
        status: res.status,
        latencyMs: Date.now() - started,
        error: res.ok ? null : `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        configured: true,
        url: relayUrl,
        ok: false,
        status: null,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : 'Connection failed',
      };
    }
  });

  app.get('/api/v1/admin/config/mobile-app', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { mobileApp: await getMobileAppConfig() };
  });

  app.patch('/api/v1/admin/config/mobile-app', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as {
      versionCode?: unknown;
      versionName?: unknown;
      minSupportedVersionCode?: unknown;
      downloadUrl?: unknown;
      releaseNotes?: unknown;
    };
    const code = Number(body.versionCode);
    if (!Number.isInteger(code) || code < 1 || code > 100000) {
      return reply.code(400).send({ error: 'versionCode باید عدد صحیح معتبر باشد.' });
    }
    const minCodeRaw = Number(body.minSupportedVersionCode ?? 1);
    if (!Number.isInteger(minCodeRaw) || minCodeRaw < 1 || minCodeRaw > code) {
      return reply.code(400).send({ error: 'minSupportedVersionCode باید عدد صحیح بین ۱ و versionCode باشد.' });
    }
    const minCode = minCodeRaw;
    const name = typeof body.versionName === 'string' ? body.versionName.trim().slice(0, 40) : '';
    if (!name) return reply.code(400).send({ error: 'versionName الزامی است.' });
    const urlRaw = typeof body.downloadUrl === 'string' ? body.downloadUrl.trim() : '';
    let parsedUrl: URL | null = null;
    try { parsedUrl = new URL(urlRaw); } catch { parsedUrl = null; }
    if (!parsedUrl || !['http:', 'https:'].includes(parsedUrl.protocol) || urlRaw.length > 500) {
      return reply.code(400).send({ error: 'downloadUrl باید یک نشانی کامل http یا https باشد.' });
    }
    const url = urlRaw;
    const notes = typeof body.releaseNotes === 'string' ? body.releaseNotes.trim().slice(0, 400) : '';
    const before = await getMobileAppConfig();
    const after = await setMobileAppConfig({
      versionCode: code,
      versionName: name,
      minSupportedVersionCode: minCode,
      downloadUrl: url,
      releaseNotes: notes,
    });
    await auditFromReq(req, 'config.mobile-app', { type: 'config', id: MOBILE_APP_CONFIG_KEY }, before, after);
    return { mobileApp: after };
  });

  /**
   * Replace the media-routing host list. Same `config:write` gate as the flag
   * route next to it; the before/after lands in the audit trail because this
   * changes where a client is told to fetch audio from.
   */
  app.patch('/api/v1/admin/config/media-routing', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { hosts, mode } = body;
    const parsed = parseMediaRoutingHosts(hosts);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    const parsedMode = parseMediaRoutingMode(mode);
    if (!parsedMode.ok) return reply.code(400).send({ error: parsedMode.error });
    const parsedExtras = parseMediaRoutingExtras(body);
    if (!parsedExtras.ok) return reply.code(400).send({ error: parsedExtras.error });
    const before = await getMediaRouting();
    // Extras not mentioned in the body keep their stored values.
    const extras: MediaRoutingExtras = { ...pickExtras(before), ...parsedExtras.extras };
    const after = await setMediaRouting(parsed.hosts, parsedMode.mode ?? before.mode, extras);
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
