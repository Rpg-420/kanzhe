import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { auditFromReq } from './audit';
import { requirePermission } from './acl';

/**
 * Backups (docs/ADMIN.md §0 — "backups"). A self-contained JSON snapshot of the
 * content + account tables, written to `./backups/` on the server and
 * downloadable by a superadmin.
 *
 * Credentials are the dangerous part of a snapshot:
 *   • With `JAMIO_BACKUP_KEY` set (recommended), the whole file is encrypted
 *     with AES-256-GCM, so even a leaked backup is useless without the key.
 *   • Without a key, `User.passwordHash` is stripped and the file is marked
 *     `restorable: false`. A hash dump in a plaintext file was the original
 *     problem; a snapshot that needs a password reset on restore is the honest
 *     trade-off.
 * `Session`, `ApiKey.keyHash` and the plaintext `Webhook.secret` are always
 * excluded.
 */
const BACKUP_DIR = path.resolve(process.cwd(), 'backups');
const NAME_RE = /^[A-Za-z0-9._-]+\.json$/;
const ALGORITHM = 'aes-256-gcm';

export function backupKey(): Buffer | null {
  const raw = process.env.JAMIO_BACKUP_KEY?.trim();
  if (!raw) return null;
  // Accept a 32-byte hex/base64 secret or a passphrase (hashed to 32 bytes).
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  if (/^[A-Za-z0-9+/]{43}=?$/.test(raw)) {
    const decoded = Buffer.from(raw, 'base64');
    if (decoded.length === 32) return decoded;
  }
  return crypto.createHash('sha256').update(raw).digest();
}

function encrypt(body: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const data = Buffer.concat([cipher.update(body, 'utf8'), cipher.final()]);
  return JSON.stringify({
    format: 'jamio-backup-encrypted-v1',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  });
}

export function decryptBackup(body: string, key: Buffer): string {
  const envelope = JSON.parse(body) as { format?: string; iv?: string; tag?: string; data?: string };
  if (envelope.format !== 'jamio-backup-encrypted-v1' || !envelope.iv || !envelope.tag || !envelope.data) {
    throw new Error('not an encrypted backup');
  }
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString('utf8');
}

export async function createBackup(): Promise<{ file: string; bytes: number; counts: Record<string, number>; encrypted: boolean; restorable: boolean }> {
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

  const key = backupKey();
  const safeUsers = key
    ? users
    : users.map(({ passwordHash: _passwordHash, ...user }) => user);

  const data = { users: safeUsers, artists, tracks, playlists, playlistItems, artistFollows, likes, playEvents, sourceConfigs, configs, downloadTasks, deviceSyncs, scheduledJobs };
  const counts = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, (v as unknown[]).length]));
  const name = `jamio-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const file = path.join(BACKUP_DIR, name);
  const plaintext = JSON.stringify({
    version: 2,
    createdAt: new Date().toISOString(),
    encrypted: Boolean(key),
    restorable: Boolean(key),
    counts,
    data,
  }, null, 0);
  const body = key ? encrypt(plaintext, key) : plaintext;
  await fs.promises.writeFile(file, body);
  return { file: name, bytes: Buffer.byteLength(body), counts, encrypted: Boolean(key), restorable: Boolean(key) };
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
    return { backups: listBackups(), encryptionEnabled: Boolean(backupKey()) };
  });

  app.post('/api/v1/admin/backups', async (req, reply) => {
    if (!(await requirePermission(req, 'backup', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const result = await createBackup();
    await auditFromReq(req, 'backup.create', { type: 'backup', id: result.file }, undefined, { bytes: result.bytes, counts: result.counts, encrypted: result.encrypted });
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
