import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { userFromRequest } from './auth';
import { can, hasAnyAdmin } from './acl';
import { currentMaintenanceState } from './maintenance-mode';
import { listBackups } from './backup';
import { buildAssistant, type AssistantSnapshot } from './admin-assistant';
import { catalogueAssistantGaps } from './catalogue-health';

/**
 * GET /api/v1/admin/assistant — every admin may ask; the snapshot only counts
 * the modules the caller can read, so the advice never leaks another role's data.
 */
export async function registerAdminAssistantRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/assistant', async (req, reply) => {
    const user = await userFromRequest(req);
    if (!user || !hasAnyAdmin(user.role, user.scopes)) return reply.code(403).send({ error: 'unauthorized' });

    const snapshot: AssistantSnapshot = {};
    const checks: Array<Promise<void>> = [];
    if (can(user.role, 'jobs', 'read', user.scopes)) {
      checks.push(prisma.scheduledJob.count({ where: { lastStatus: 'FAILED' } })
        .then((n) => { snapshot.failedJobs = n; }).catch(() => undefined));
    }
    if (can(user.role, 'downloads', 'read', user.scopes)) {
      checks.push(prisma.downloadTask.count({ where: { status: 'FAILED' } })
        .then((n) => { snapshot.failedDownloads = n; }).catch(() => undefined));
      checks.push(prisma.ingestJob.count({ where: { status: 'PENDING' } })
        .then((n) => { snapshot.pendingIngest = n; }).catch(() => undefined));
    }
    if (can(user.role, 'tracks', 'read', user.scopes)) {
      checks.push(catalogueAssistantGaps()
        .then((gaps) => {
          snapshot.unverifiedStream = gaps.unverifiedStream;
          snapshot.noCover = gaps.noCover;
        })
        .catch(() => undefined));
    }
    if (can(user.role, 'moderation', 'read', user.scopes)) {
      checks.push(prisma.contentReport.count({ where: { status: 'OPEN' } })
        .then((n) => { snapshot.openReports = n; }).catch(() => undefined));
    }
    if (can(user.role, 'config', 'read', user.scopes)) {
      checks.push(prisma.approval.count({ where: { status: 'PENDING' } })
        .then((n) => { snapshot.pendingApprovals = n; }).catch(() => undefined));
      checks.push(currentMaintenanceState()
        .then((state) => { snapshot.maintenanceActive = state.active; }).catch(() => undefined));
    }
    if (can(user.role, 'backup', 'read', user.scopes)) {
      try {
        const backups = listBackups();
        snapshot.backupCount = backups.length;
        snapshot.latestBackupAt = backups.reduce<string | null>(
          (best, b) => (!best || b.createdAt > best ? b.createdAt : best),
          null,
        );
      } catch {
        // Unreadable backup directory: leave the fields undefined so the
        // assistant does not claim "no backup" when it simply could not look.
      }
    }
    await Promise.all(checks);
    return buildAssistant(snapshot);
  });
}
