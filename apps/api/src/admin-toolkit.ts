/**
 * Admin toolkit — the operational, moderation and content-management routes
 * added with the admin-completeness pass:
 *   • maintenance window (Config-backed, editable from the panel)
 *   • in-panel alert feed + queue stats + config-cache purge
 *   • content reports (public submission + moderation queue)
 *   • admin playlist management and genre/album rename
 *   • internal admin notes on accounts
 */
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { can, hasAnyAdmin, requirePermission } from './acl';
import { auditFromReq, paginationLimit, paginationOffset } from './audit';
import { setConfigValue } from './config';
import { invalidateAllConfigValues } from './lib/config-cache';
import {
  MAINTENANCE_CONFIG_KEYS, currentMaintenanceState, normalizeMaintenanceMode,
} from './maintenance-mode';

const REPORT_TARGET_TYPES = ['track', 'comment', 'playlist', 'user'] as const;
type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];
const REPORT_REASONS = ['spam', 'abuse', 'copyright', 'other'] as const;
const REPORT_STATUSES = ['OPEN', 'RESOLVED', 'DISMISSED'] as const;

function isReportTargetType(value: unknown): value is ReportTargetType {
  return typeof value === 'string' && (REPORT_TARGET_TYPES as readonly string[]).includes(value);
}

/** Human-readable snapshot of a report target, or null when it no longer exists. */
async function describeReportTarget(
  type: ReportTargetType,
  id: string,
): Promise<{ label: string } | null> {
  if (type === 'track') {
    const row = await prisma.track.findUnique({ where: { id }, select: { title: true, artistName: true } });
    return row ? { label: `${row.title} — ${row.artistName}` } : null;
  }
  if (type === 'comment') {
    const row = await prisma.trackComment.findUnique({
      where: { id },
      select: { body: true, track: { select: { title: true } } },
    });
    return row ? { label: `${row.track.title}: ${row.body.slice(0, 80)}` } : null;
  }
  if (type === 'playlist') {
    const row = await prisma.playlist.findUnique({ where: { id }, select: { title: true } });
    return row ? { label: row.title } : null;
  }
  const row = await prisma.user.findUnique({ where: { id }, select: { displayName: true, email: true } });
  return row ? { label: `${row.displayName} (${row.email})` } : null;
}

async function readMaintenanceConfig(): Promise<{ mode: 'off' | 'readonly' | 'full'; from: string | null; until: string | null; message: string }> {
  const rows = await prisma.config.findMany({
    where: { key: { in: Object.values(MAINTENANCE_CONFIG_KEYS) } },
    select: { key: true, value: true },
  });
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    mode: normalizeMaintenanceMode(map.get(MAINTENANCE_CONFIG_KEYS.mode)),
    from: map.get(MAINTENANCE_CONFIG_KEYS.from) ?? null,
    until: map.get(MAINTENANCE_CONFIG_KEYS.until) ?? null,
    message: map.get(MAINTENANCE_CONFIG_KEYS.message) ?? '',
  };
}

export async function registerAdminToolkitRoutes(app: FastifyInstance) {
  /* ── Maintenance window ─────────────────────────────────────────────── */

  app.get('/api/v1/admin/maintenance', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return {
      state: await currentMaintenanceState(),
      config: await readMaintenanceConfig(),
    };
  });

  app.post('/api/v1/admin/maintenance', async (req, reply) => {
    const admin = await requirePermission(req, 'config', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as { mode?: unknown; from?: unknown; until?: unknown; message?: unknown };
    const mode = normalizeMaintenanceMode(body.mode);
    if (body.mode !== 'off' && body.mode !== 'readonly' && body.mode !== 'full') {
      return reply.code(400).send({ error: 'حالت تعمیر و نگهداری باید off، readonly یا full باشد.' });
    }
    const parseDate = (raw: unknown): Date | null | 'invalid' => {
      if (raw === null || raw === undefined || raw === '') return null;
      if (typeof raw !== 'string' && typeof raw !== 'number') return 'invalid';
      const d = new Date(raw);
      return Number.isNaN(d.getTime()) ? 'invalid' : d;
    };
    const from = parseDate(body.from);
    const until = parseDate(body.until);
    if (from === 'invalid' || until === 'invalid') {
      return reply.code(400).send({ error: 'زمان شروع یا پایان معتبر نیست.' });
    }
    if (mode !== 'off') {
      if (!until) return reply.code(400).send({ error: 'برای فعال‌سازی حالت تعمیر، زمان پایان لازم است.' });
      if (until.getTime() <= Date.now()) return reply.code(400).send({ error: 'زمان پایان باید در آینده باشد.' });
      if (from && from.getTime() >= until.getTime()) {
        return reply.code(400).send({ error: 'زمان شروع باید پیش از زمان پایان باشد.' });
      }
    }
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 500) : '';
    await setConfigValue(MAINTENANCE_CONFIG_KEYS.mode, mode);
    await setConfigValue(MAINTENANCE_CONFIG_KEYS.from, from ? from.toISOString() : '');
    await setConfigValue(MAINTENANCE_CONFIG_KEYS.until, until ? until.toISOString() : '');
    await setConfigValue(MAINTENANCE_CONFIG_KEYS.message, message);
    await auditFromReq(req, 'maintenance.update', { type: 'system', id: 'maintenance' }, undefined, {
      mode, from: from ? from.toISOString() : null, until: until ? until.toISOString() : null,
    });
    return {
      state: await currentMaintenanceState(),
      config: await readMaintenanceConfig(),
    };
  });

  /* ── Alerts, queue stats, cache purge ───────────────────────────────── */

  /** One small feed for the top-bar bell; scoped to what the caller may read. */
  app.get('/api/v1/admin/alerts', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasAnyAdmin(user.role, user.scopes)) return reply.code(403).send({ error: 'unauthorized' });
    type Alert = { id: string; tone: 'bad' | 'warn'; count: number; href: string };
    const alerts: Alert[] = [];
    const checks: Array<Promise<void>> = [];
    if (can(user.role, 'moderation', 'read', user.scopes)) {
      checks.push(prisma.contentReport.count({ where: { status: 'OPEN' } }).then((count) => {
        if (count > 0) alerts.push({ id: 'reports', tone: 'warn', count, href: '/admin/reports' });
      }).catch(() => undefined));
    }
    if (can(user.role, 'config', 'read', user.scopes)) {
      checks.push(prisma.approval.count({ where: { status: 'PENDING' } }).then((count) => {
        if (count > 0) alerts.push({ id: 'approvals', tone: 'warn', count, href: '/admin/approvals' });
      }).catch(() => undefined));
      checks.push(currentMaintenanceState().then((state) => {
        if (state.active) alerts.push({ id: 'maintenance', tone: 'bad', count: 1, href: '/admin/settings' });
      }).catch(() => undefined));
    }
    if (can(user.role, 'jobs', 'read', user.scopes)) {
      checks.push(prisma.scheduledJob.count({ where: { lastStatus: 'FAILED' } }).then((count) => {
        if (count > 0) alerts.push({ id: 'jobs', tone: 'bad', count, href: '/admin/jobs' });
      }).catch(() => undefined));
    }
    if (can(user.role, 'downloads', 'read', user.scopes)) {
      checks.push(prisma.downloadTask.count({ where: { status: 'FAILED' } }).then((count) => {
        if (count > 0) alerts.push({ id: 'downloads', tone: 'bad', count, href: '/admin/downloads' });
      }).catch(() => undefined));
    }
    await Promise.all(checks);
    alerts.sort((a, b) => (a.tone === b.tone ? a.id.localeCompare(b.id) : a.tone === 'bad' ? -1 : 1));
    return { alerts };
  });

  /** Queue depth by status for jobs, downloads and tracked operations. */
  app.get('/api/v1/admin/queue/stats', async (req, reply) => {
    if (!(await requirePermission(req, 'jobs', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const [jobs, downloads, operations] = await Promise.all([
      prisma.scheduledJob.groupBy({ by: ['lastStatus'], _count: { _all: true } }),
      prisma.downloadTask.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.adminOperation.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    const pack = (rows: Array<{ _count: { _all: number } } & Record<string, unknown>>, key: string) =>
      rows.map((r) => ({ status: String(r[key] ?? 'NEVER'), count: r._count._all }));
    return {
      jobs: pack(jobs as never, 'lastStatus'),
      downloads: pack(downloads as never, 'status'),
      operations: pack(operations as never, 'status'),
    };
  });

  /** Drop process-local Config cache entries (useful after a manual DB edit). */
  app.post('/api/v1/admin/cache/purge', async (req, reply) => {
    if (!(await requirePermission(req, 'config', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const cleared = invalidateAllConfigValues();
    await auditFromReq(req, 'cache.purge', { type: 'system', id: 'config-cache' }, undefined, { cleared });
    return { ok: true, cleared };
  });

  /* ── Content reports ────────────────────────────────────────────────── */

  /** Public (signed-in) report submission from a listener. */
  app.post('/api/v1/reports', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user) return reply.code(401).send({ error: 'وارد حساب نشده‌ای.' });
    const body = (req.body ?? {}) as { targetType?: unknown; targetId?: unknown; reason?: unknown; details?: unknown };
    if (!isReportTargetType(body.targetType)) return reply.code(400).send({ error: 'نوع گزارش معتبر نیست.' });
    if (typeof body.targetId !== 'string' || !body.targetId.trim() || body.targetId.length > 200) {
      return reply.code(400).send({ error: 'شناسهٔ مورد گزارش معتبر نیست.' });
    }
    if (typeof body.reason !== 'string' || !(REPORT_REASONS as readonly string[]).includes(body.reason)) {
      return reply.code(400).send({ error: 'دلیل گزارش معتبر نیست.' });
    }
    const details = typeof body.details === 'string' ? body.details.trim().slice(0, 1000) : '';
    const targetId = body.targetId.trim();
    const target = await describeReportTarget(body.targetType, targetId);
    if (!target) return reply.code(404).send({ error: 'مورد گزارش پیدا نشد.' });
    const existing = await prisma.contentReport.findFirst({
      where: { reporterId: user.id, targetType: body.targetType, targetId, status: 'OPEN' },
      select: { id: true },
    });
    if (existing) return { ok: true, id: existing.id, alreadyReported: true };
    const report = await prisma.contentReport.create({
      data: {
        reporterId: user.id,
        targetType: body.targetType,
        targetId,
        targetLabel: target.label.slice(0, 300),
        reason: body.reason,
        details: details || null,
      },
      select: { id: true },
    });
    return { ok: true, id: report.id };
  });

  app.get('/api/v1/admin/reports', async (req, reply) => {
    if (!(await requirePermission(req, 'moderation', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const query = (req.query ?? {}) as { status?: string; limit?: string; offset?: string };
    const take = paginationLimit(query.limit, 50, 200);
    const skip = paginationOffset(query.offset);
    const status = typeof query.status === 'string' && (REPORT_STATUSES as readonly string[]).includes(query.status.toUpperCase())
      ? query.status.toUpperCase() : null;
    const where: Prisma.ContentReportWhereInput = status ? { status } : {};
    const [reports, total, openCount] = await Promise.all([
      prisma.contentReport.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take,
        skip,
        include: {
          reporter: { select: { id: true, displayName: true, email: true } },
          resolvedBy: { select: { id: true, displayName: true } },
        },
      }),
      prisma.contentReport.count({ where }),
      prisma.contentReport.count({ where: { status: 'OPEN' } }),
    ]);
    return { reports, total, openCount, limit: take, offset: skip };
  });

  app.patch('/api/v1/admin/reports/:id', async (req, reply) => {
    const admin = await requirePermission(req, 'moderation', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { status?: unknown; note?: unknown };
    if (typeof body.status !== 'string' || !(REPORT_STATUSES as readonly string[]).includes(body.status)) {
      return reply.code(400).send({ error: 'وضعیت گزارش معتبر نیست.' });
    }
    const existing = await prisma.contentReport.findUnique({ where: { id }, select: { id: true, status: true } });
    if (!existing) return reply.code(404).send({ error: 'گزارش پیدا نشد.' });
    const closed = body.status !== 'OPEN';
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : null;
    const updated = await prisma.contentReport.update({
      where: { id },
      data: {
        status: body.status,
        resolutionNote: note,
        resolvedAt: closed ? new Date() : null,
        resolvedById: closed ? admin.id : null,
      },
      include: {
        reporter: { select: { id: true, displayName: true, email: true } },
        resolvedBy: { select: { id: true, displayName: true } },
      },
    });
    await auditFromReq(req, 'report.update', { type: 'report', id }, { status: existing.status }, {
      status: body.status, note,
    });
    return { ok: true, report: updated };
  });

  /* ── Admin playlist management + taxonomy rename ────────────────────── */

  app.get('/api/v1/admin/playlists', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const query = (req.query ?? {}) as { q?: string; limit?: string; offset?: string };
    const take = paginationLimit(query.limit, 50, 200);
    const skip = paginationOffset(query.offset);
    const search = typeof query.q === 'string' ? query.q.trim().slice(0, 120) : '';
    const where: Prisma.PlaylistWhereInput = search
      ? { title: { contains: search, mode: 'insensitive' } }
      : {};
    const [playlists, total] = await Promise.all([
      prisma.playlist.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take,
        skip,
        select: {
          id: true, title: true, description: true, isPublic: true, isAuto: true, autoKind: true,
          coverUrl: true, createdAt: true, updatedAt: true,
          owner: { select: { id: true, displayName: true, email: true } },
          _count: { select: { items: true, members: true } },
        },
      }),
      prisma.playlist.count({ where }),
    ]);
    return {
      playlists: playlists.map((p) => ({
        id: p.id,
        title: p.title,
        description: p.description,
        isPublic: p.isPublic,
        isAuto: p.isAuto,
        autoKind: p.autoKind,
        coverUrl: p.coverUrl,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        owner: p.owner,
        itemCount: p._count.items,
        memberCount: p._count.members,
      })),
      total,
      limit: take,
      offset: skip,
    };
  });

  app.patch('/api/v1/admin/playlists/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { title?: unknown; isPublic?: unknown; description?: unknown; coverUrl?: unknown };
    const data: Prisma.PlaylistUpdateInput = {};
    if (body.title !== undefined) {
      if (typeof body.title !== 'string') return reply.code(400).send({ error: 'عنوان پلی‌لیست معتبر نیست.' });
      const title = body.title.trim();
      if (title.length < 1 || title.length > 120) return reply.code(400).send({ error: 'عنوان پلی‌لیست باید بین ۱ تا ۱۲۰ نویسه باشد.' });
      data.title = title;
    }
    if (body.isPublic !== undefined) {
      if (typeof body.isPublic !== 'boolean') return reply.code(400).send({ error: 'وضعیت عمومی بودن معتبر نیست.' });
      data.isPublic = body.isPublic;
    }
    if (body.description !== undefined) {
      if (body.description === null) {
        data.description = null;
      } else if (typeof body.description !== 'string') {
        return reply.code(400).send({ error: 'توضیحات پلی‌لیست معتبر نیست.' });
      } else if (body.description.trim().length > 1000) {
        return reply.code(400).send({ error: 'توضیحات پلی‌لیست حداکثر ۱۰۰۰ نویسه است.' });
      } else {
        data.description = body.description.trim() || null;
      }
    }
    if (body.coverUrl !== undefined) {
      if (body.coverUrl === null || body.coverUrl === '') {
        data.coverUrl = null;
      } else if (typeof body.coverUrl !== 'string') {
        return reply.code(400).send({ error: 'نشانی کاور معتبر نیست.' });
      } else {
        try {
          const u = new URL(body.coverUrl.trim());
          if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad protocol');
          data.coverUrl = body.coverUrl.trim();
        } catch {
          return reply.code(400).send({ error: 'نشانی کاور معتبر نیست.' });
        }
      }
    }
    if (Object.keys(data).length === 0) return reply.code(400).send({ error: 'هیچ تغییری ارسال نشده است.' });
    const existing = await prisma.playlist.findUnique({
      where: { id },
      select: { id: true, title: true, isPublic: true, description: true, coverUrl: true },
    });
    if (!existing) return reply.code(404).send({ error: 'پلی‌لیست پیدا نشد.' });
    const updated = await prisma.playlist.update({
      where: { id },
      data,
      select: { id: true, title: true, isPublic: true, description: true, coverUrl: true },
    });
    await auditFromReq(req, 'playlist.update', { type: 'playlist', id }, existing, updated);
    return { ok: true, playlist: updated };
  });

  app.delete('/api/v1/admin/playlists/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const existing = await prisma.playlist.findUnique({
      where: { id },
      select: { id: true, title: true, ownerId: true, _count: { select: { items: true } } },
    });
    if (!existing) return reply.code(404).send({ error: 'پلی‌لیست پیدا نشد.' });
    await prisma.playlist.delete({ where: { id } });
    await auditFromReq(req, 'playlist.delete', { type: 'playlist', id }, existing);
    return { ok: true, deleted: id };
  });

  /** Rename a genre across every track that carries it. */
  app.post('/api/v1/admin/genres/rename', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as { from?: unknown; to?: unknown };
    if (typeof body.from !== 'string' || typeof body.to !== 'string') {
      return reply.code(400).send({ error: 'نام ژانر مبدأ و مقصد لازم است.' });
    }
    const from = body.from.trim();
    const to = body.to.trim();
    if (!from || !to || from.length > 80 || to.length > 80) {
      return reply.code(400).send({ error: 'نام ژانر باید بین ۱ تا ۸۰ نویسه باشد.' });
    }
    if (from.toLowerCase() === to.toLowerCase()) return reply.code(400).send({ error: 'نام جدید با نام فعلی یکی است.' });
    const where = { genre: { equals: from, mode: 'insensitive' as const } };
    const matched = await prisma.track.count({ where });
    const res = await prisma.track.updateMany({ where, data: { genre: to } });
    await auditFromReq(req, 'genre.rename', { type: 'genre', id: from }, { genre: from, matched }, { genre: to, updated: res.count });
    return { ok: true, matched, updated: res.count };
  });

  /** Rename an album title across every track that carries it. */
  app.post('/api/v1/admin/albums/rename', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as { from?: unknown; to?: unknown };
    if (typeof body.from !== 'string' || typeof body.to !== 'string') {
      return reply.code(400).send({ error: 'نام آلبوم مبدأ و مقصد لازم است.' });
    }
    const from = body.from.trim();
    const to = body.to.trim();
    if (!from || !to || from.length > 160 || to.length > 160) {
      return reply.code(400).send({ error: 'نام آلبوم باید بین ۱ تا ۱۶۰ نویسه باشد.' });
    }
    if (from.toLowerCase() === to.toLowerCase()) return reply.code(400).send({ error: 'نام جدید با نام فعلی یکی است.' });
    const where = { albumTitle: { equals: from, mode: 'insensitive' as const } };
    const matched = await prisma.track.count({ where });
    const res = await prisma.track.updateMany({ where, data: { albumTitle: to } });
    await auditFromReq(req, 'album.rename', { type: 'album', id: from }, { albumTitle: from, matched }, { albumTitle: to, updated: res.count });
    return { ok: true, matched, updated: res.count };
  });

  /* ── Internal admin notes on accounts ───────────────────────────────── */

  app.get('/api/v1/admin/users/:id/notes', async (req, reply) => {
    if (!(await requirePermission(req, 'users', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const notes = await prisma.adminNote.findMany({
      where: { userId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
      include: { author: { select: { id: true, displayName: true, email: true } } },
    });
    return { notes };
  });

  app.post('/api/v1/admin/users/:id/notes', async (req, reply) => {
    const admin = await requirePermission(req, 'users', 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { body?: unknown };
    if (typeof body.body !== 'string' || !body.body.trim() || body.body.length > 2000) {
      return reply.code(400).send({ error: 'متن یادداشت باید بین ۱ تا ۲۰۰۰ نویسه باشد.' });
    }
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!target) return reply.code(404).send({ error: 'کاربر پیدا نشد.' });
    const note = await prisma.adminNote.create({
      data: { userId: id, authorId: admin.id, body: body.body.trim() },
      include: { author: { select: { id: true, displayName: true, email: true } } },
    });
    await auditFromReq(req, 'user.note.add', { type: 'user', id }, undefined, { noteId: note.id });
    return { ok: true, note };
  });

  app.delete('/api/v1/admin/users/:id/notes/:noteId', async (req, reply) => {
    if (!(await requirePermission(req, 'users', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id, noteId } = req.params as { id: string; noteId: string };
    const removed = await prisma.adminNote.deleteMany({ where: { id: noteId, userId: id } });
    if (removed.count === 0) return reply.code(404).send({ error: 'یادداشت پیدا نشد.' });
    await auditFromReq(req, 'user.note.delete', { type: 'user', id }, undefined, { noteId });
    return { ok: true };
  });
}
