/**
 * CSV exports for the admin tables that did not have one (users, artists).
 *
 * Tracks and the audit log already export themselves in bulk.ts / audit.ts; this
 * module follows the same contract: permission-gated in the handler, filtered
 * query params matching the on-screen list, a spreadsheet-safe CSV with a UTF-8
 * BOM, and an audit row recording how many rows left the system.
 */
import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { prisma } from './db';
import { requirePermission } from './acl';
import { auditFromReq } from './audit';

const EXPORT_MAX_ROWS = 10_000;

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = value instanceof Date ? value.toISOString() : String(value);
  // Neutralise spreadsheet formulas before quoting.
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

function toCsv(header: string[], rows: unknown[][]): string {
  const lines = [header.join(','), ...rows.map((r) => r.map(csvCell).join(','))];
  return '\uFEFF' + lines.join('\r\n');
}

function stamp(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function registerAdminExportRoutes(app: FastifyInstance): Promise<void> {
  /** CSV of the user accounts, honouring the same search/filter as the list. */
  app.get('/api/v1/admin/users/export', async (req, reply) => {
    if (!(await requirePermission(req, 'users', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const query = (req.query ?? {}) as { q?: string; role?: string; status?: string };
    const now = new Date();
    const search = typeof query.q === 'string' ? query.q.trim().slice(0, 120) : '';
    const roleFilter = typeof query.role === 'string' && ['user', 'moderator', 'editor', 'superadmin'].includes(query.role)
      ? query.role : null;
    const and: Prisma.UserWhereInput[] = [];
    if (search) {
      and.push({
        OR: [
          { displayName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { username: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search } },
        ],
      });
    }
    if (roleFilter) and.push({ role: roleFilter });
    if (query.status === 'banned') {
      and.push({ bannedAt: { not: null } }, { OR: [{ banExpiresAt: null }, { banExpiresAt: { gt: now } }] });
    } else if (query.status === 'muted') {
      and.push({ mutedUntil: { gt: now } });
    }
    const where: Prisma.UserWhereInput = and.length ? { AND: and } : {};
    const users = await prisma.user.findMany({
      where,
      select: {
        id: true, email: true, displayName: true, username: true, phone: true,
        role: true, phoneVerifiedAt: true, totpEnabled: true,
        bannedAt: true, banExpiresAt: true, mutedUntil: true, createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: EXPORT_MAX_ROWS,
    });
    const csv = toCsv(
      ['id', 'email', 'displayName', 'username', 'phone', 'role', 'phoneVerified', 'totpEnabled', 'bannedAt', 'banExpiresAt', 'mutedUntil', 'createdAt'],
      users.map((u) => [
        u.id, u.email, u.displayName, u.username, u.phone, u.role,
        u.phoneVerifiedAt ? 'yes' : 'no', u.totpEnabled ? 'yes' : 'no',
        u.bannedAt, u.banExpiresAt, u.mutedUntil, u.createdAt,
      ]),
    );
    await auditFromReq(req, 'user.export', undefined, undefined, undefined, {
      count: users.length, truncated: users.length === EXPORT_MAX_ROWS,
    });
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="kanzhe-users-${stamp()}.csv"`)
      .send(csv);
  });

  /** CSV of the artist roster (with track/follow/alias counts), same search as the list. */
  app.get('/api/v1/admin/artists/export', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const query = (req.query ?? {}) as { q?: string };
    const raw = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : '';
    const where: Prisma.ArtistWhereInput = raw
      ? {
          OR: [
            { name: { contains: raw, mode: 'insensitive' } },
            { slug: { contains: raw, mode: 'insensitive' } },
            { aliases: { some: { alias: { contains: raw, mode: 'insensitive' } } } },
          ],
        }
      : {};
    const artists = await prisma.artist.findMany({
      where,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: EXPORT_MAX_ROWS,
      select: {
        id: true, name: true, slug: true, verified: true,
        _count: { select: { tracks: true, follows: true, aliases: true } },
      },
    });
    const csv = toCsv(
      ['id', 'name', 'slug', 'verified', 'tracks', 'follows', 'aliases'],
      artists.map((a) => [
        a.id, a.name, a.slug, a.verified ? 'yes' : 'no',
        a._count.tracks, a._count.follows, a._count.aliases,
      ]),
    );
    await auditFromReq(req, 'artist.export', undefined, undefined, undefined, {
      count: artists.length, truncated: artists.length === EXPORT_MAX_ROWS,
    });
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="kanzhe-artists-${stamp()}.csv"`)
      .send(csv);
  });
}
