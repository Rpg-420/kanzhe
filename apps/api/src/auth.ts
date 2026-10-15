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

/** Bearer token → user (or null). Sessions are hashed at rest. */
export async function userFromRequest(req: { headers: Record<string, string | string[] | undefined> }): Promise<AuthedUser | null> {
  const raw = req.headers.authorization;
  const token = Array.isArray(raw) ? raw[0] : raw;
  if (!token?.startsWith('Bearer ')) return null;
  const tokenHash = crypto.createHash('sha256').update(token.slice(7)).digest('hex');
  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: { user: true },
  });
  if (!session || session.expiresAt < new Date()) return null;
  return { id: session.user.id, email: session.user.email, displayName: session.user.displayName, role: session.user.role };
}

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  await prisma.session.create({ data: { tokenHash, userId, expiresAt } });
  return { token, expiresAt };
}
