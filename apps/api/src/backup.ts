import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { auditFromReq } from './audit';
import { requirePermission } from './acl';

/**
 * Backups (docs/ADMIN.md §0 — "backups"). A self-contained JSON snapshot of the
 * content + account tables, written to `./backups/` on the server and
 * downloadable by a superadmin. `Session` (ephemeral), `ApiKey.keyHash` and the
 * plaintext `Webhook.secret` are deliberately **excluded** — a backup must not
 * become a credential leak. `User.passwordHash` **is** included so the snapshot
 * is actually restorable.
 */
const BACKUP_DIR = path.resolve(process.cwd(), 'backups');
const NAME_RE = /^[A-Za-z0-9._-]+\.json$/;

export async function createBackup(): Promise<{ file: string; bytes: number; counts: Record<string, number> }> {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const [users, artists, tracks, playlists, playlistItems, artistFollows, likes, playEvents, sourceConfigs, configs, downloadTasks, deviceSyncs, scheduledJobs] =
    await Promise.all([
      prisma.user.findMany(),
      prisma.artist.findMany(),
      prisma.track.findMany(),
      prisma.playlist.findMany(),
      prisma.playlistItem.findMany(),
      prisma.artistFollow.findMany(),
      prisma.like.findMany(),
      prisma.playEvent.findMany(),
      prisma.sourceConfig.findMany(),
      prisma.config.findMany(),
      prisma.downloadTask.findMany(),
      prisma.deviceSync.findMany(),
      prisma.scheduledJob.findMany(),
    ]);

  const data = { users, artists, tracks, playlists, playlistItems, artistFollows, likes, playEvents, sourceConfigs, configs, downloadTasks, deviceSyncs, scheduledJobs };
  const counts = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, (v as unknown[]).length]));
  const name = `jamio-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const file = path.join(BACKUP_DIR, name);
  const body = JSON.stringify({ version: 1, createdAt: new Date().toISOString(), counts, data }, null, 0);
  fs.writeFileSync(file, body);
  return { file: name, bytes: Buffer.byteLength(body), counts };
}

function listBackups(): Array<{ name: string; bytes: number; createdAt: string }> {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => NAME_RE.test(f))
    .map((f) => {
      const s = fs.statSync(path.join(BACKUP_DIR, f));
      return { name: f, bytes: s.size, createdAt: s.mtime.toISOString() };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function registerBackupRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/backups', async (req, reply) => {
    if (!(await requirePermission(req, 'backup', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    return { backups: listBackups() };
  });

  app.post('/api/v1/admin/backups', async (req, reply) => {
    if (!(await requirePermission(req, 'backup', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const result = await createBackup();
    await auditFromReq(req, 'backup.create', { type: 'backup', id: result.file }, undefined, { bytes: result.bytes, counts: result.counts });
    return result;
  });

  app.get('/api/v1/admin/backups/:name', async (req, reply) => {
    if (!(await requirePermission(req, 'backup', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const { name } = req.params as { name: string };
    if (!NAME_RE.test(name)) return reply.code(400).send({ error: 'bad name' });
    const file = path.join(BACKUP_DIR, name);
    if (!fs.existsSync(file)) return reply.code(404).send({ error: 'not found' });
    return reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${name}"`)
      .send(fs.createReadStream(file));
  });
}
