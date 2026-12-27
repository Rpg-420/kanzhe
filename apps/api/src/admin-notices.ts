/**
 * In-panel admin announcements (/api/v1/admin/notices).
 *
 * A notice is shown only inside Kanzhe (profile page, via /api/v1/notifications)
 * for a date window and an audience (all | verified | unverified | admins).
 * Listing follows any admin access; creating/changing/deleting needs config:write.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { hasAnyAdmin, requirePermission } from './acl';
import { auditFromReq } from './audit';
import { cleanHref } from './admin-work';

export type NoticeAudience = 'all' | 'verified' | 'unverified' | 'admins';
export type NoticeTone = 'info' | 'success' | 'warning';

const AUDIENCES: NoticeAudience[] = ['all', 'verified', 'unverified', 'admins'];
const TONES: NoticeTone[] = ['info', 'success', 'warning'];
const ADMIN_ROLES = ['superadmin', 'editor', 'moderator', 'viewer'];

/** Whether a notice should be displayed at the given instant. */
export function noticeIsLive(
  notice: { active: boolean; startsAt: Date | string; endsAt: Date | string | null },
  now: number = Date.now(),
): boolean {
  if (!notice.active) return false;
  const start = new Date(notice.startsAt).getTime();
  if (!Number.isFinite(start) || start > now) return false;
  if (notice.endsAt === null) return true;
  const end = new Date(notice.endsAt).getTime();
  return Number.isFinite(end) && end >= now;
}

/** Audiences a signed-in user belongs to. */
export function audiencesForUser(verified: boolean, isAdmin: boolean): NoticeAudience[] {
  const list: NoticeAudience[] = ['all', verified ? 'verified' : 'unverified'];
  if (isAdmin) list.push('admins');
  return list;
}

function parseInstant(raw: unknown): Date | null | undefined {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') return undefined;
  const value = new Date(raw);
  if (Number.isNaN(value.getTime())) return undefined;
  const year = value.getUTCFullYear();
  if (year < 2000 || year > 2200) return undefined;
  return value;
}

function parseAudience(raw: unknown): NoticeAudience | null {
  return typeof raw === 'string' && (AUDIENCES as string[]).includes(raw) ? raw as NoticeAudience : null;
}

function parseTone(raw: unknown): NoticeTone | null {
  return typeof raw === 'string' && (TONES as string[]).includes(raw) ? raw as NoticeTone : null;
}

async function audienceCounts(): Promise<Record<NoticeAudience, number>> {
  const [all, verified, unverified, admins] = await Promise.all([
    prisma.user.count({ where: { bannedAt: null } }),
    prisma.user.count({ where: { bannedAt: null, OR: [{ phoneVerifiedAt: { not: null } }, { emailVerifiedAt: { not: null } }] } }),
    prisma.user.count({ where: { bannedAt: null, phoneVerifiedAt: null, emailVerifiedAt: null } }),
    prisma.user.count({ where: { bannedAt: null, role: { in: ADMIN_ROLES } } }),
  ]);
  return { all, verified, unverified, admins };
}

function toRow(n: {
  id: string; title: string; body: string; href: string | null; tone: string; audience: string;
  startsAt: Date; endsAt: Date | null; active: boolean; createdBy: string | null;
  createdAt: Date; updatedAt: Date;
}, counts: Record<NoticeAudience, number>, now: number) {
  const tone: NoticeTone = (TONES as string[]).includes(n.tone) ? n.tone as NoticeTone : 'info';
  const audience: NoticeAudience = (AUDIENCES as string[]).includes(n.audience) ? n.audience as NoticeAudience : 'all';
  return {
    id: n.id,
    title: n.title,
    body: n.body,
    href: n.href,
    tone,
    audience,
    startsAt: n.startsAt.toISOString(),
    endsAt: n.endsAt ? n.endsAt.toISOString() : null,
    active: n.active,
    live: noticeIsLive(n, now),
    audienceCount: counts[audience],
    createdBy: n.createdBy,
    createdAt: n.createdAt.toISOString(),
    updatedAt: n.updatedAt.toISOString(),
  };
}

export async function registerAdminNoticeRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/notices', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasAnyAdmin(user.role, user.scopes)) return reply.code(403).send({ error: 'unauthorized' });
    try {
      const now = Date.now();
      const [rows, counts] = await Promise.all([
        prisma.adminNotice.findMany({ orderBy: [{ createdAt: 'desc' }], take: 100 }),
        audienceCounts(),
      ]);
      return {
        notices: rows.map((n) => toRow(n, counts, now)),
        audienceCounts: counts,
        generatedAt: new Date(now).toISOString(),
      };
    } catch (err) {
      req.log?.error?.({ err }, 'admin notices load failed');
      return reply.code(503).send({ error: 'notices_unavailable' });
    }
  });

  app.post('/api/v1/admin/notices', async (req, reply) => {
    const user = await requirePermission(req, 'config', 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as Record<string, unknown>;

    if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 160) {
      return reply.code(400).send({ error: 'invalid_title' });
    }
    if (typeof body.body !== 'string' || !body.body.trim() || body.body.trim().length > 2000) {
      return reply.code(400).send({ error: 'invalid_body' });
    }
    const href = cleanHref(body.href);
    if (href === undefined) return reply.code(400).send({ error: 'invalid_href' });
    const tone = body.tone === undefined ? 'info' : parseTone(body.tone);
    if (!tone) return reply.code(400).send({ error: 'invalid_tone' });
    const audience = body.audience === undefined ? 'all' : parseAudience(body.audience);
    if (!audience) return reply.code(400).send({ error: 'invalid_audience' });
    const startsAt = body.startsAt === undefined || body.startsAt === null || body.startsAt === ''
      ? new Date()
      : parseInstant(body.startsAt);
    if (!startsAt) return reply.code(400).send({ error: 'invalid_starts_at' });
    const endsAt = body.endsAt === undefined ? null : parseInstant(body.endsAt);
    if (endsAt === undefined) return reply.code(400).send({ error: 'invalid_ends_at' });
    if (endsAt && endsAt <= startsAt) return reply.code(400).send({ error: 'invalid_window' });
    if (body.active !== undefined && typeof body.active !== 'boolean') {
      return reply.code(400).send({ error: 'invalid_active' });
    }
    const active = body.active === undefined ? true : body.active;

    try {
      const created = await prisma.adminNotice.create({
        data: {
          title: body.title.trim(),
          body: body.body.trim(),
          href,
          tone,
          audience,
          startsAt,
          endsAt,
          active,
          createdBy: user.id,
        },
      });
      await auditFromReq(req, 'admin_notice.create', { type: 'notice', id: created.id }, undefined, {
        title: created.title, audience: created.audience, startsAt: created.startsAt, endsAt: created.endsAt, active: created.active,
      });
      const counts = await audienceCounts().catch(() => ({ all: 0, verified: 0, unverified: 0, admins: 0 }));
      return { notice: toRow(created, counts, Date.now()) };
    } catch (err) {
      req.log?.error?.({ err }, 'admin notice create failed');
      return reply.code(503).send({ error: 'notice_create_failed' });
    }
  });

  app.patch('/api/v1/admin/notices/:id', async (req, reply) => {
    const user = await requirePermission(req, 'config', 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
    const existing = await prisma.adminNotice.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'not_found' });

    const data: {
      title?: string; body?: string; href?: string | null; tone?: NoticeTone; audience?: NoticeAudience;
      startsAt?: Date; endsAt?: Date | null; active?: boolean;
    } = {};

    if (has('title')) {
      if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 160) {
        return reply.code(400).send({ error: 'invalid_title' });
      }
      data.title = body.title.trim();
    }
    if (has('body')) {
      if (typeof body.body !== 'string' || !body.body.trim() || body.body.trim().length > 2000) {
        return reply.code(400).send({ error: 'invalid_body' });
      }
      data.body = body.body.trim();
    }
    if (has('href')) {
      const href = cleanHref(body.href);
      if (href === undefined) return reply.code(400).send({ error: 'invalid_href' });
      data.href = href;
    }
    if (has('tone')) {
      const tone = parseTone(body.tone);
      if (!tone) return reply.code(400).send({ error: 'invalid_tone' });
      data.tone = tone;
    }
    if (has('audience')) {
      const audience = parseAudience(body.audience);
      if (!audience) return reply.code(400).send({ error: 'invalid_audience' });
      data.audience = audience;
    }
    if (has('startsAt')) {
      const startsAt = parseInstant(body.startsAt);
      if (!startsAt) return reply.code(400).send({ error: 'invalid_starts_at' });
      data.startsAt = startsAt;
    }
    if (has('endsAt')) {
      const endsAt = parseInstant(body.endsAt);
      if (endsAt === undefined) return reply.code(400).send({ error: 'invalid_ends_at' });
      data.endsAt = endsAt;
    }
    if (has('active')) {
      if (typeof body.active !== 'boolean') return reply.code(400).send({ error: 'invalid_active' });
      data.active = body.active;
    }
    if (Object.keys(data).length === 0) return reply.code(400).send({ error: 'empty_update' });

    const nextStart = data.startsAt ?? existing.startsAt;
    const nextEnd = has('endsAt') ? (data.endsAt ?? null) : existing.endsAt;
    if (nextEnd && nextEnd <= nextStart) return reply.code(400).send({ error: 'invalid_window' });

    try {
      const updated = await prisma.adminNotice.update({ where: { id }, data });
      await auditFromReq(req, 'admin_notice.update', { type: 'notice', id }, {
        title: existing.title, audience: existing.audience, active: existing.active,
        startsAt: existing.startsAt, endsAt: existing.endsAt,
      }, {
        title: updated.title, audience: updated.audience, active: updated.active,
        startsAt: updated.startsAt, endsAt: updated.endsAt,
      });
      const counts = await audienceCounts().catch(() => ({ all: 0, verified: 0, unverified: 0, admins: 0 }));
      return { notice: toRow(updated, counts, Date.now()) };
    } catch (err) {
      req.log?.error?.({ err }, 'admin notice update failed');
      return reply.code(503).send({ error: 'notice_update_failed' });
    }
  });

  app.delete('/api/v1/admin/notices/:id', async (req, reply) => {
    const user = await requirePermission(req, 'config', 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const existing = await prisma.adminNotice.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'not_found' });
    await prisma.adminNotice.delete({ where: { id } });
    await auditFromReq(req, 'admin_notice.delete', { type: 'notice', id }, {
      title: existing.title, audience: existing.audience, active: existing.active,
    });
    return { ok: true };
  });
}
