/**
 * Unified error & event center (GET /api/v1/admin/errors).
 *
 * Failed scheduled jobs and operations, failed webhook deliveries, failed
 * downloads, failed storage replicas and live HTTP 5xx counters are usually
 * spread across five screens. This route aggregates the recent failures the
 * caller is allowed to read into one filterable list, each item carrying a link
 * to its home screen and, where a one-click retry exists, the retry endpoint.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { can, hasAnyAdmin, type AdminModule } from './acl';
import { snapshot } from './observability';

export type ErrorSeverity = 'bad' | 'warn' | 'info';
export type ErrorSource = 'operation' | 'job' | 'webhook' | 'download' | 'replica' | 'http';

export interface ErrorEvent {
  id: string;
  source: ErrorSource;
  severity: ErrorSeverity;
  module: 'jobs' | 'webhooks' | 'downloads' | 'config' | 'analytics';
  title: string;
  detail: string | null;
  at: string;
  count: number;
  href: string;
  /** One-click retry, when the caller may write and the source supports it. */
  retry?: { path: string; body?: Record<string, unknown> };
}

export interface ErrorCenter {
  events: ErrorEvent[];
  counts: { bad: number; warn: number; info: number; total: number };
  availableModules: AdminModule[];
  truncated: boolean;
  generatedAt: string;
}

const TAKE_PER_SOURCE = 60;
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

/** Pull the sum of live http_requests_total counters labelled status=5xx. */
export function http5xxTotal(metrics: ReturnType<typeof snapshot>): number {
  const entry = metrics.counters.find((c) => c.name === 'http_requests_total');
  if (!entry) return 0;
  let total = 0;
  for (const [key, value] of Object.entries(entry.byLabel)) {
    const pairs = key.split(',').map((part) => part.split('='));
    const status = pairs.find(([k]) => k === 'status')?.[1];
    if (status === '5xx') total += value;
  }
  return total;
}

export async function registerAdminErrorRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/errors', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasAnyAdmin(user.role, user.scopes)) return reply.code(403).send({ error: 'unauthorized' });

    const query = (req.query ?? {}) as { module?: string; severity?: string; q?: string; limit?: string };
    const writeJobs = can(user.role, 'jobs', 'write', user.scopes);
    const writeWebhooks = can(user.role, 'webhooks', 'write', user.scopes);
    const writeDownloads = can(user.role, 'downloads', 'write', user.scopes);
    const availableModules: AdminModule[] = [];
    const events: ErrorEvent[] = [];

    const canJobs = can(user.role, 'jobs', 'read', user.scopes);
    const canWebhooks = can(user.role, 'webhooks', 'read', user.scopes);
    const canDownloads = can(user.role, 'downloads', 'read', user.scopes);
    const canConfig = can(user.role, 'config', 'read', user.scopes);
    const canAnalytics = can(user.role, 'analytics', 'read', user.scopes);
    if (canJobs) availableModules.push('jobs');
    if (canWebhooks) availableModules.push('webhooks');
    if (canDownloads) availableModules.push('downloads');
    if (canConfig) availableModules.push('config');
    if (canAnalytics) availableModules.push('analytics');

    const jobs: Array<Promise<void>> = [];

    if (canJobs) {
      jobs.push((async () => {
        const [operations, failedJobs] = await Promise.all([
          prisma.adminOperation.findMany({
            where: { status: 'FAILED' },
            orderBy: { updatedAt: 'desc' },
            take: TAKE_PER_SOURCE,
            select: { id: true, kind: true, resourceId: true, message: true, createdAt: true, updatedAt: true },
          }),
          prisma.scheduledJob.findMany({
            where: { lastStatus: 'FAILED' },
            orderBy: { lastRunAt: 'desc' },
            take: TAKE_PER_SOURCE,
            select: { id: true, name: true, type: true, lastMessage: true, lastRunAt: true, lastOperationId: true },
          }),
        ]);
        for (const op of operations) {
          events.push({
            id: 'operation:' + op.id,
            source: 'operation',
            severity: 'bad',
            module: 'jobs',
            title: op.kind,
            detail: op.message ?? null,
            at: op.updatedAt.toISOString(),
            count: 1,
            href: op.resourceId ? '/admin/jobs?resourceId=' + encodeURIComponent(op.resourceId) : '/admin/jobs',
          });
        }
        for (const job of failedJobs) {
          const canRun = writeJobs && (job.type !== 'backup' || user.role === 'superadmin');
          events.push({
            id: 'job:' + job.id,
            source: 'job',
            severity: 'bad',
            module: 'jobs',
            title: job.name,
            detail: job.lastMessage ?? job.type,
            at: (job.lastRunAt ?? new Date(0)).toISOString(),
            count: 1,
            href: '/admin/jobs',
            ...(canRun ? { retry: { path: '/admin/jobs/' + job.id + '/run', body: {} } } : {}),
          });
        }
      })().catch(() => undefined));
    }

    if (canWebhooks) {
      jobs.push((async () => {
        const deliveries = await prisma.webhookDelivery.findMany({
          where: { status: 'FAILED' },
          orderBy: { createdAt: 'desc' },
          take: TAKE_PER_SOURCE,
          select: {
            id: true, event: true, error: true, attempts: true, responseStatus: true, createdAt: true,
            webhook: { select: { url: true } },
          },
        });
        for (const d of deliveries) {
          const detail = [d.error, d.responseStatus ? 'HTTP ' + d.responseStatus : null, d.attempts + ' attempts']
            .filter(Boolean).join(' · ');
          events.push({
            id: 'webhook:' + d.id,
            source: 'webhook',
            severity: 'warn',
            module: 'webhooks',
            title: d.event,
            detail: detail || d.webhook.url,
            at: d.createdAt.toISOString(),
            count: 1,
            href: '/admin/webhooks',
            ...(writeWebhooks ? { retry: { path: '/admin/webhooks/deliveries/' + d.id + '/retry', body: {} } } : {}),
          });
        }
      })().catch(() => undefined));
    }

    if (canDownloads) {
      jobs.push((async () => {
        const tasks = await prisma.downloadTask.findMany({
          where: { status: 'FAILED' },
          orderBy: { updatedAt: 'desc' },
          take: TAKE_PER_SOURCE,
          select: { id: true, title: true, artist: true, source: true, error: true, attempts: true, updatedAt: true },
        });
        for (const t of tasks) {
          events.push({
            id: 'download:' + t.id,
            source: 'download',
            severity: 'warn',
            module: 'downloads',
            title: t.title + ' — ' + t.artist,
            detail: [t.error, t.source, t.attempts + ' attempts'].filter(Boolean).join(' · '),
            at: t.updatedAt.toISOString(),
            count: 1,
            href: '/admin/downloads',
            ...(writeDownloads ? { retry: { path: '/admin/downloads/' + t.id + '/retry', body: {} } } : {}),
          });
        }
      })().catch(() => undefined));
    }

    if (canConfig) {
      jobs.push((async () => {
        const replicas = await prisma.mediaReplica.findMany({
          where: { status: 'FAILED' },
          orderBy: { updatedAt: 'desc' },
          take: TAKE_PER_SOURCE,
          select: { id: true, backend: true, key: true, lastError: true, attempts: true, updatedAt: true },
        });
        const retry = writeJobs ? { path: '/admin/storage/sync', body: { limit: 5 } } : undefined;
        for (const rep of replicas) {
          events.push({
            id: 'replica:' + rep.id,
            source: 'replica',
            severity: 'warn',
            module: 'config',
            title: rep.backend + ' · ' + rep.key,
            detail: [rep.lastError, rep.attempts + ' attempts'].filter(Boolean).join(' · ') || null,
            at: rep.updatedAt.toISOString(),
            count: 1,
            href: '/admin/storage',
            ...(retry ? { retry } : {}),
          });
        }
      })().catch(() => undefined));
    }

    if (canAnalytics) {
      const total = http5xxTotal(snapshot());
      if (total > 0) {
        events.push({
          id: 'http:5xx',
          source: 'http',
          severity: 'bad',
          module: 'analytics',
          title: 'HTTP 5xx',
          detail: null,
          at: new Date().toISOString(),
          count: total,
          href: '/admin/metrics',
        });
      }
    }

    await Promise.all(jobs);

    const moduleFilter = typeof query.module === 'string' && (availableModules as string[]).includes(query.module)
      ? query.module : null;
    const severityFilter = query.severity === 'bad' || query.severity === 'warn' || query.severity === 'info'
      ? query.severity : null;
    const search = typeof query.q === 'string' ? query.q.trim().toLowerCase().slice(0, 120) : '';
    const limitRaw = Number(query.limit);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0
      ? Math.min(MAX_LIMIT, Math.trunc(limitRaw))
      : DEFAULT_LIMIT;

    const filtered = events
      .filter((e) => !moduleFilter || e.module === moduleFilter)
      .filter((e) => !severityFilter || e.severity === severityFilter)
      .filter((e) => !search
        || e.title.toLowerCase().includes(search)
        || (e.detail ?? '').toLowerCase().includes(search))
      .sort((a, b) => b.at.localeCompare(a.at));

    const counts = { bad: 0, warn: 0, info: 0, total: filtered.length };
    for (const e of filtered) counts[e.severity] += 1;

    const body: ErrorCenter = {
      events: filtered.slice(0, limit),
      counts,
      availableModules,
      truncated: filtered.length > limit,
      generatedAt: new Date().toISOString(),
    };
    return body;
  });
}
