/**
 * Admin workbench (/api/v1/admin/tasks) and internal content notes
 * (/api/v1/admin/notes).
 *
 * Tasks are a shared to-do list for the admin team. Any admin may read them;
 * any admin holding write on at least one module may create or change them.
 * /admin/assistant suggestions can be promoted into tasks with a stable
 * sourceKey, so the same alert is not converted twice.
 *
 * Content notes are internal annotations pinned to a track or an artist
 * (polymorphic targetType + targetId). They follow the tracks permission:
 * tracks:read lists them, tracks:write adds or removes them. Neither list ever
 * leaves the admin panel.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { can, hasAnyAdmin, requirePermission, ADMIN_MODULES } from './acl';
import { auditFromReq } from './audit';
import { currentMaintenanceState } from './maintenance-mode';
import { listBackups } from './backup';
import { buildAssistant, type AssistantSnapshot, type AssistantItem } from './admin-assistant';
import { catalogueAssistantGaps } from './catalogue-health';

type Req = { headers: Record<string, string | string[] | undefined> };
type TaskPriority = 'low' | 'normal' | 'high';
type TaskStatus = 'open' | 'done';

const ADMIN_ROLES = ['superadmin', 'editor', 'moderator', 'viewer'];
const TASK_TAKE = 300;
const NOTE_TAKE = 100;

/** Any admin role holding write on at least one module. Read-only viewers fail. */
export async function allowedWrite(req: Req) {
  const user = await userFromRequest(req);
  if (!user) return null;
  const writable = ADMIN_MODULES.some((m) => can(user.role, m, 'write', user.scopes));
  return writable ? user : null;
}

export function suggestionSourceKey(id: string): string {
  return 'assistant:' + id;
}

/** Suggestions that have not already been promoted (open or done) to a task. */
export function filterSuggestions<T extends { id: string }>(items: T[], existingKeys: Iterable<string>): T[] {
  const taken = new Set(existingKeys);
  return items.filter((item) => !taken.has(suggestionSourceKey(item.id)));
}

/** A task link must be an in-panel route; returns undefined for an invalid value. */
export function cleanHref(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (!value) return null;
  if (value.length > 500) return undefined;
  if (!value.startsWith('/') || value.startsWith('//')) return undefined;
  if (/[\s\p{Cc}]/u.test(value)) return undefined;
  return value;
}

export function parsePriority(raw: unknown): TaskPriority | null {
  return raw === 'low' || raw === 'normal' || raw === 'high' ? raw : null;
}

export function parseDueAt(raw: unknown): Date | null | undefined {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') return undefined;
  const value = new Date(raw);
  if (Number.isNaN(value.getTime())) return undefined;
  // Keep timestamps inside a sane range: the UI uses Jalali dates from 1300-1500.
  const year = value.getUTCFullYear();
  if (year < 2000 || year > 2200) return undefined;
  return value;
}

interface TaskRow {
  id: string;
  title: string;
  note: string | null;
  href: string | null;
  module: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  assigneeId: string | null;
  assigneeName: string | null;
  dueAt: string | null;
  createdBy: string | null;
  sourceKey: string | null;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function toRow(task: {
  id: string; title: string; note: string | null; href: string | null; module: string | null;
  priority: string; status: string; assigneeId: string | null; assignee?: { displayName: string } | null;
  dueAt: Date | null; createdBy: string | null; sourceKey: string | null; doneAt: Date | null;
  createdAt: Date; updatedAt: Date;
}): TaskRow {
  return {
    id: task.id,
    title: task.title,
    note: task.note,
    href: task.href,
    module: task.module,
    priority: task.priority === 'low' || task.priority === 'high' ? task.priority : 'normal',
    status: task.status === 'done' ? 'done' : 'open',
    assigneeId: task.assigneeId,
    assigneeName: task.assignee?.displayName ?? null,
    dueAt: task.dueAt ? task.dueAt.toISOString() : null,
    createdBy: task.createdBy,
    sourceKey: task.sourceKey,
    doneAt: task.doneAt ? task.doneAt.toISOString() : null,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

async function collectSnapshot(caller: Awaited<ReturnType<typeof userFromRequest>>): Promise<AssistantSnapshot> {
  const snapshot: AssistantSnapshot = {};
  if (!caller) return snapshot;
  const checks: Array<Promise<void>> = [];
  if (can(caller.role, 'jobs', 'read', caller.scopes)) {
    checks.push(prisma.scheduledJob.count({ where: { lastStatus: 'FAILED' } })
      .then((n) => { snapshot.failedJobs = n; }).catch(() => undefined));
  }
  if (can(caller.role, 'downloads', 'read', caller.scopes)) {
    checks.push(prisma.downloadTask.count({ where: { status: 'FAILED' } })
      .then((n) => { snapshot.failedDownloads = n; }).catch(() => undefined));
    checks.push(prisma.ingestJob.count({ where: { status: 'PENDING' } })
      .then((n) => { snapshot.pendingIngest = n; }).catch(() => undefined));
  }
  if (can(caller.role, 'tracks', 'read', caller.scopes)) {
    checks.push(catalogueAssistantGaps()
      .then((gaps) => {
        snapshot.unverifiedStream = gaps.unverifiedStream;
        snapshot.noCover = gaps.noCover;
      })
      .catch(() => undefined));
  }
  if (can(caller.role, 'moderation', 'read', caller.scopes)) {
    checks.push(prisma.contentReport.count({ where: { status: 'OPEN' } })
      .then((n) => { snapshot.openReports = n; }).catch(() => undefined));
  }
  if (can(caller.role, 'config', 'read', caller.scopes)) {
    checks.push(prisma.approval.count({ where: { status: 'PENDING' } })
      .then((n) => { snapshot.pendingApprovals = n; }).catch(() => undefined));
    checks.push(currentMaintenanceState()
      .then((state) => { snapshot.maintenanceActive = state.active; }).catch(() => undefined));
  }
  if (can(caller.role, 'backup', 'read', caller.scopes)) {
    try {
      const backups = listBackups();
      snapshot.backupCount = backups.length;
      snapshot.latestBackupAt = backups.reduce<string | null>(
        (best, b) => (!best || b.createdAt > best ? b.createdAt : best),
        null,
      );
    } catch {
      // Unreadable backup directory: leave the fields undefined.
    }
  }
  await Promise.all(checks);
  return snapshot;
}

export async function registerAdminWorkRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/tasks', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasAnyAdmin(user.role, user.scopes)) return reply.code(403).send({ error: 'unauthorized' });

    let tasks: TaskRow[] = [];
    let admins: Array<{ id: string; displayName: string }> = [];
    let suggestions: Array<AssistantItem & { sourceKey: string }> = [];
    try {
      const [rows, adminRows, existingKeys] = await Promise.all([
        prisma.adminTask.findMany({
          orderBy: [{ createdAt: 'desc' }],
          take: TASK_TAKE,
          include: { assignee: { select: { displayName: true } } },
        }),
        prisma.user.findMany({
          where: { role: { in: ADMIN_ROLES } },
          orderBy: [{ displayName: 'asc' }],
          take: 100,
          select: { id: true, displayName: true },
        }),
        prisma.adminTask.findMany({ where: { sourceKey: { not: null } }, select: { sourceKey: true } }),
      ]);
      tasks = rows.map(toRow);
      admins = adminRows;
      const keys = existingKeys.map((r) => r.sourceKey).filter((k): k is string => Boolean(k));
      const snapshot = await collectSnapshot(user);
      const assistant = buildAssistant(snapshot);
      suggestions = filterSuggestions(assistant.items, keys)
        .map((item) => ({ ...item, sourceKey: suggestionSourceKey(item.id) }));
    } catch (err) {
      req.log?.error?.({ err }, 'admin tasks load failed');
      return reply.code(503).send({ error: 'tasks_unavailable' });
    }

    const now = Date.now();
    const counts = { open: 0, done: 0, overdue: 0 };
    for (const t of tasks) {
      if (t.status === 'done') counts.done += 1;
      else {
        counts.open += 1;
        if (t.dueAt && Date.parse(t.dueAt) < now) counts.overdue += 1;
      }
    }
    return { tasks, admins, suggestions, counts, generatedAt: new Date().toISOString() };
  });

  app.post('/api/v1/admin/tasks', async (req, reply) => {
    const user = await allowedWrite(req);
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as Record<string, unknown>;

    if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 200) {
      return reply.code(400).send({ error: 'invalid_title' });
    }
    const title = body.title.trim();
    let note: string | null = null;
    if (body.note !== undefined && body.note !== null && body.note !== '') {
      if (typeof body.note !== 'string' || body.note.trim().length > 2000) {
        return reply.code(400).send({ error: 'invalid_note' });
      }
      note = body.note.trim() || null;
    }
    const href = cleanHref(body.href);
    if (href === undefined) return reply.code(400).send({ error: 'invalid_href' });
    let moduleName: string | null = null;
    if (body.module !== undefined && body.module !== null && body.module !== '') {
      if (typeof body.module !== 'string' || body.module.trim().length > 40) {
        return reply.code(400).send({ error: 'invalid_module' });
      }
      moduleName = body.module.trim();
    }
    const priority = body.priority === undefined ? 'normal' : parsePriority(body.priority);
    if (!priority) return reply.code(400).send({ error: 'invalid_priority' });
    const dueAt = body.dueAt === undefined ? null : parseDueAt(body.dueAt);
    if (dueAt === undefined) return reply.code(400).send({ error: 'invalid_due_at' });
    let assigneeId: string | null = null;
    if (body.assigneeId !== undefined && body.assigneeId !== null && body.assigneeId !== '') {
      if (typeof body.assigneeId !== 'string') return reply.code(400).send({ error: 'invalid_assignee' });
      const assignee = await prisma.user.findFirst({
        where: { id: body.assigneeId, role: { in: ADMIN_ROLES } },
        select: { id: true },
      });
      if (!assignee) return reply.code(400).send({ error: 'invalid_assignee' });
      assigneeId = assignee.id;
    }
    let sourceKey: string | null = null;
    if (body.sourceKey !== undefined && body.sourceKey !== null && body.sourceKey !== '') {
      if (typeof body.sourceKey !== 'string' || body.sourceKey.trim().length > 120) {
        return reply.code(400).send({ error: 'invalid_source' });
      }
      sourceKey = body.sourceKey.trim();
    }

    try {
      const created = await prisma.adminTask.create({
        data: {
          title, note, href, module: moduleName, priority, dueAt, assigneeId, sourceKey,
          createdBy: user.id, status: 'open',
        },
        include: { assignee: { select: { displayName: true } } },
      });
      await auditFromReq(req, 'admin_task.create', { type: 'task', id: created.id }, undefined,
        { title: created.title, priority: created.priority, assigneeId: created.assigneeId, sourceKey: created.sourceKey });
      return { task: toRow(created) };
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') {
        return reply.code(409).send({ error: 'already_converted' });
      }
      req.log?.error?.({ err }, 'admin task create failed');
      return reply.code(503).send({ error: 'task_create_failed' });
    }
  });

  app.patch('/api/v1/admin/tasks/:id', async (req, reply) => {
    const user = await allowedWrite(req);
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);

    const existing = await prisma.adminTask.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'not_found' });

    const data: {
      title?: string; note?: string | null; href?: string | null; module?: string | null;
      priority?: TaskPriority; status?: TaskStatus; assigneeId?: string | null;
      dueAt?: Date | null; doneAt?: Date | null;
    } = {};

    if (has('title')) {
      if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 200) {
        return reply.code(400).send({ error: 'invalid_title' });
      }
      data.title = body.title.trim();
    }
    if (has('note')) {
      if (body.note === null || body.note === '') data.note = null;
      else if (typeof body.note !== 'string' || body.note.trim().length > 2000) {
        return reply.code(400).send({ error: 'invalid_note' });
      } else data.note = body.note.trim() || null;
    }
    if (has('href')) {
      const href = cleanHref(body.href);
      if (href === undefined) return reply.code(400).send({ error: 'invalid_href' });
      data.href = href;
    }
    if (has('module')) {
      if (body.module === null || body.module === '') data.module = null;
      else if (typeof body.module !== 'string' || body.module.trim().length > 40) {
        return reply.code(400).send({ error: 'invalid_module' });
      } else data.module = body.module.trim();
    }
    if (has('priority')) {
      const priority = parsePriority(body.priority);
      if (!priority) return reply.code(400).send({ error: 'invalid_priority' });
      data.priority = priority;
    }
    if (has('status')) {
      if (body.status !== 'open' && body.status !== 'done') return reply.code(400).send({ error: 'invalid_status' });
      data.status = body.status;
      data.doneAt = body.status === 'done' ? (existing.doneAt ?? new Date()) : null;
    }
    if (has('assigneeId')) {
      if (body.assigneeId === null || body.assigneeId === '') data.assigneeId = null;
      else {
        if (typeof body.assigneeId !== 'string') return reply.code(400).send({ error: 'invalid_assignee' });
        const assignee = await prisma.user.findFirst({
          where: { id: body.assigneeId, role: { in: ADMIN_ROLES } },
          select: { id: true },
        });
        if (!assignee) return reply.code(400).send({ error: 'invalid_assignee' });
        data.assigneeId = assignee.id;
      }
    }
    if (has('dueAt')) {
      const dueAt = parseDueAt(body.dueAt);
      if (dueAt === undefined) return reply.code(400).send({ error: 'invalid_due_at' });
      data.dueAt = dueAt;
    }

    if (Object.keys(data).length === 0) return reply.code(400).send({ error: 'empty_update' });

    try {
      const updated = await prisma.adminTask.update({
        where: { id },
        data,
        include: { assignee: { select: { displayName: true } } },
      });
      await auditFromReq(req, 'admin_task.update', { type: 'task', id }, {
        title: existing.title, status: existing.status, priority: existing.priority, assigneeId: existing.assigneeId,
      }, {
        title: updated.title, status: updated.status, priority: updated.priority, assigneeId: updated.assigneeId,
      });
      return { task: toRow(updated) };
    } catch (err) {
      req.log?.error?.({ err }, 'admin task update failed');
      return reply.code(503).send({ error: 'task_update_failed' });
    }
  });

  app.delete('/api/v1/admin/tasks/:id', async (req, reply) => {
    const user = await allowedWrite(req);
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const existing = await prisma.adminTask.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'not_found' });
    await prisma.adminTask.delete({ where: { id } });
    await auditFromReq(req, 'admin_task.delete', { type: 'task', id }, {
      title: existing.title, status: existing.status, sourceKey: existing.sourceKey,
    });
    return { ok: true };
  });

  app.get('/api/v1/admin/notes', async (req, reply) => {
    const user = await requirePermission(req, 'tracks', 'read');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const query = (req.query ?? {}) as { targetType?: string; targetId?: string };
    const targetType = query.targetType;
    const targetId = typeof query.targetId === 'string' ? query.targetId.trim() : '';
    if ((targetType !== 'track' && targetType !== 'artist') || !targetId || targetId.length > 100) {
      return reply.code(400).send({ error: 'invalid_target' });
    }
    try {
      const rows = await prisma.contentNote.findMany({
        where: { targetType, targetId },
        orderBy: { createdAt: 'desc' },
        take: NOTE_TAKE,
        include: { author: { select: { displayName: true } } },
      });
      return {
        notes: rows.map((n) => ({
          id: n.id,
          targetType: n.targetType,
          targetId: n.targetId,
          body: n.body,
          authorId: n.authorId,
          authorName: n.author?.displayName ?? '',
          createdAt: n.createdAt.toISOString(),
        })),
      };
    } catch (err) {
      req.log?.error?.({ err }, 'content notes load failed');
      return reply.code(503).send({ error: 'notes_unavailable' });
    }
  });

  app.post('/api/v1/admin/notes', async (req, reply) => {
    const user = await requirePermission(req, 'tracks', 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const targetType = body.targetType;
    const targetId = typeof body.targetId === 'string' ? body.targetId.trim() : '';
    if ((targetType !== 'track' && targetType !== 'artist') || !targetId || targetId.length > 100) {
      return reply.code(400).send({ error: 'invalid_target' });
    }
    if (typeof body.body !== 'string' || !body.body.trim() || body.body.trim().length > 2000) {
      return reply.code(400).send({ error: 'invalid_body' });
    }
    const exists = targetType === 'track'
      ? await prisma.track.findUnique({ where: { id: targetId }, select: { id: true } })
      : await prisma.artist.findUnique({ where: { id: targetId }, select: { id: true } });
    if (!exists) return reply.code(404).send({ error: 'not_found' });

    try {
      const created = await prisma.contentNote.create({
        data: { targetType, targetId, authorId: user.id, body: body.body.trim() },
        include: { author: { select: { displayName: true } } },
      });
      await auditFromReq(req, 'content_note.create', { type: targetType, id: targetId }, undefined,
        { noteId: created.id });
      return {
        note: {
          id: created.id,
          targetType: created.targetType,
          targetId: created.targetId,
          body: created.body,
          authorId: created.authorId,
          authorName: created.author?.displayName ?? '',
          createdAt: created.createdAt.toISOString(),
        },
      };
    } catch (err) {
      req.log?.error?.({ err }, 'content note create failed');
      return reply.code(503).send({ error: 'note_create_failed' });
    }
  });

  app.delete('/api/v1/admin/notes/:id', async (req, reply) => {
    const user = await requirePermission(req, 'tracks', 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const existing = await prisma.contentNote.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'not_found' });
    await prisma.contentNote.delete({ where: { id } });
    await auditFromReq(req, 'content_note.delete', { type: existing.targetType, id: existing.targetId }, {
      noteId: existing.id, body: existing.body,
    });
    return { ok: true };
  });
}
