import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { prisma } from './db';

const scrypt = promisify(crypto.scrypt) as (password: string, salt: string, keylen: number) => Promise<Buffer>;
const KEY_LEN = 64;

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * scrypt password hashing — salted, timing-safe compare. Async so a login never
 * blocks the event loop for every other request (scrypt is deliberately slow).
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, KEY_LEN);
  return `${salt}:${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  if (expected.length !== KEY_LEN) return false;
  const candidate = await scrypt(password, salt, KEY_LEN);
  return crypto.timingSafeEqual(candidate, expected);
}

export interface AuthedUser {
  id: string;
  email: string;
  displayName: string;
  role: string;
  /**
   * Trust boundary: `session` is an interactive login and may reach the owner's
   * personal data; an `apiKey` authenticates as the owner with reduced rights.
   * It needs `personal:read` for reads and `personal:write` for every mutation.
   */
  kind: 'session' | 'apiKey';
  /** API-key scopes; a session-authenticated user has none (their role decides). */
  scopes?: string[];
  /** Whether TOTP enrolment was completed — used by the admin UI gate. */
  totpEnabled?: boolean;
  /** Moderation mute end time; comments are refused while in the future. */
  mutedUntil?: Date | null;
  /** Superadmin id when this session was opened through impersonation. */
  impersonatedBy?: string | null;
}

/**
 * A ban is active from `bannedAt` until `banExpiresAt` (inclusive of an open
 * ended ban when the expiry is null). Expired bans stop blocking without
 * needing a cleanup job.
 */
export function banActive(user: { bannedAt?: Date | null; banExpiresAt?: Date | null }, now = Date.now()): boolean {
  if (!user.bannedAt) return false;
  if (user.banExpiresAt && user.banExpiresAt.getTime() <= now) return false;
  return true;
}

/**
 * API keys (bots / integrations) — `kanzhe_<hex>`, stored sha256-hashed so a DB
 * leak never yields a usable key; the plaintext is shown exactly once at
 * creation. `prefix` is the only displayable slice.
 */
export function hashApiKey(raw: string): string {
  return sha256(raw);
}

export function generateApiKey(): { raw: string; prefix: string; keyHash: string } {
  const raw = 'kanzhe_' + crypto.randomBytes(24).toString('hex');
  return { raw, prefix: raw.slice(0, 12), keyHash: hashApiKey(raw) };
}

/** The bearer token from an Authorization header, or null. */
export function bearerToken(headers: Record<string, string | string[] | undefined>): string | null {
  const raw = headers.authorization;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value?.startsWith('Bearer ') ? value.slice(7) : null;
}

/**
 * Bearer session **or** `x-api-key` → user (or null). Sessions are hashed at
 * rest. A key authenticates as its owner but with the reduced role `bot`, so
 * even an admin's key can never reach an admin-only route.
 */
export async function userFromRequest(req: { headers: Record<string, string | string[] | undefined> }): Promise<AuthedUser | null> {
  const token = bearerToken(req.headers);
  if (token) {
    const session = await prisma.session.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    if (session && session.expiresAt >= new Date() && !banActive(session.user)) {
      return {
        id: session.user.id, email: session.user.email, displayName: session.user.displayName, role: session.user.role,
        kind: 'session', totpEnabled: session.user.totpEnabled, mutedUntil: session.user.mutedUntil,
        impersonatedBy: session.impersonatedBy,
      };
    }
  }

  const apiHeader = req.headers['x-api-key'];
  const apiRaw = Array.isArray(apiHeader) ? apiHeader[0] : apiHeader;
  if (apiRaw) {
    const key = await prisma.apiKey.findUnique({ where: { keyHash: hashApiKey(apiRaw) }, include: { user: true } });
    const expired = key?.expiresAt ? key.expiresAt.getTime() <= Date.now() : false;
    if (key && !key.revokedAt && !expired && !banActive(key.user)) {
      // Best-effort telemetry only — never blocks the request.
      prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
      return { id: key.user.id, email: key.user.email, displayName: key.user.displayName, role: 'bot', kind: 'apiKey', scopes: key.scopes };
    }
  }
  return null;
}

export interface SessionMeta {
  userAgent?: string | null;
  ip?: string | null;
  /** Admin id when a superadmin opened this session as the user. */
  impersonatedBy?: string | null;
  /** Override the default 30-day lifetime (impersonation uses a short one). */
  ttlMs?: number;
}

export async function createSession(userId: string, meta: SessionMeta = {}): Promise<{ token: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + (meta.ttlMs ?? 30 * 24 * 3600 * 1000));
  await prisma.session.create({
    data: {
      tokenHash: sha256(token),
      userId,
      expiresAt,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
      ip: meta.ip?.slice(0, 64) ?? null,
      impersonatedBy: meta.impersonatedBy ?? null,
    },
  });
  return { token, expiresAt };
}

/** Revoke one session (logout). Returns whether a session was actually deleted. */
export async function revokeSession(token: string): Promise<boolean> {
  const res = await prisma.session.deleteMany({ where: { tokenHash: sha256(token) } });
  return res.count > 0;
}

/** Drop sessions past their expiry — called by the maintenance scheduler. */
export async function pruneExpiredSessions(): Promise<number> {
  const res = await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return res.count;
}

/** Sign out everywhere: every session of this account, except optionally the current one. */
export async function revokeAllSessions(userId: string, keepToken?: string | null): Promise<number> {
  const where = keepToken
    ? { userId, NOT: { tokenHash: sha256(keepToken) } }
    : { userId };
  const res = await prisma.session.deleteMany({ where });
  return res.count;
}

/**
 * Revoke every API key of a user. Called when an admin forces a logout (a stolen
 * laptop keeps its bearer token *and* its stored key) and when a role is demoted
 * (a key created by a superadmin kept `backup:read` forever otherwise — the key
 * authenticates as `bot` with its own scopes, never the owner's new role).
 */
export async function revokeApiKeys(userId: string): Promise<number> {
  const res = await prisma.apiKey.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return res.count;
}
