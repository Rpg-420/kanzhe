import crypto from 'node:crypto';
import { prisma } from './db';

/** scrypt password hashing — salted, timing-safe compare. */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

export interface AuthedUser {
  id: string;
  email: string;
  displayName: string;
  role: string;
}

/**
 * API keys (bots / integrations) — `jamk_<hex>`, stored sha256-hashed so a DB
 * leak never yields a usable key; the plaintext is shown exactly once at
 * creation. `prefix` is the only displayable slice.
 */
export function hashApiKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export function generateApiKey(): { raw: string; prefix: string; keyHash: string } {
  const raw = 'jamk_' + crypto.randomBytes(24).toString('hex');
  return { raw, prefix: raw.slice(0, 12), keyHash: hashApiKey(raw) };
}

/**
 * Bearer session **or** `x-api-key` → user (or null). Sessions are hashed at
 * rest. A key authenticates as its owner but with the reduced role `bot`, so
 * even an admin's key can never reach an admin-only route.
 */
export async function userFromRequest(req: { headers: Record<string, string | string[] | undefined> }): Promise<AuthedUser | null> {
  const raw = req.headers.authorization;
  const token = Array.isArray(raw) ? raw[0] : raw;
  if (token?.startsWith('Bearer ')) {
    const tokenHash = crypto.createHash('sha256').update(token.slice(7)).digest('hex');
    const session = await prisma.session.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    if (session && session.expiresAt >= new Date()) {
      return { id: session.user.id, email: session.user.email, displayName: session.user.displayName, role: session.user.role };
    }
  }

  const apiHeader = req.headers['x-api-key'];
  const apiRaw = Array.isArray(apiHeader) ? apiHeader[0] : apiHeader;
  if (apiRaw) {
    const key = await prisma.apiKey.findUnique({ where: { keyHash: hashApiKey(apiRaw) }, include: { user: true } });
    if (key && !key.revokedAt) {
      // Best-effort telemetry only — never blocks the request.
      prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
      return { id: key.user.id, email: key.user.email, displayName: key.user.displayName, role: 'bot' };
    }
  }
  return null;
}

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  await prisma.session.create({ data: { tokenHash, userId, expiresAt } });
  return { token, expiresAt };
}
