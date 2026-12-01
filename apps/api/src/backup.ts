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
 * `Session`, `ApiKey` and the plaintext `Webhook.secret` are always excluded;
 * a restored webhook therefore needs a secret rotation. `Room*` rows are
 * ephemeral runtime state (the hourly sweep deletes memberless rooms) and are
 * deliberately not snapshotted. Every other model is covered — the offline
 * coverage test (`backup.test.ts`) fails if a new model drifts out of the list.
 */
const BACKUP_DIR = path.resolve(process.cwd(), 'backups');
const NAME_RE = /^[A-Za-z0-9._-]+\.json$/;
const ALGORITHM = 'aes-256-gcm';
const ENVELOPE_FORMAT = 'jamio-backup-encrypted-v1';

/** Bump when the on-disk snapshot layout changes incompatibly. */
export const BACKUP_VERSION = 3;

/**
 * Model → snapshot key, in restore-safe dependency order (parents first). The
 * snapshot and the restore script both walk this one list, so a table can never
 * be captured but not restored — or silently skipped by both.
 */
export const BACKUP_TABLES = [
  ['User', 'users'],
  ['Artist', 'artists'],
  // Credits live in their own table: without it a restore resurrects tracks whose
  // artist pages are empty (the audit's backup test caught exactly this).
  ['TrackArtist', 'trackArtists'],
  ['Track', 'tracks'],
  ['Playlist', 'playlists'],
  ['PlaylistItem', 'playlistItems'],
  ['PlaylistReaction', 'playlistReactions'],
  ['PodcastShow', 'podcastShows'],
  ['PodcastEpisode', 'podcastEpisodes'],
  ['PodcastSubscription', 'podcastSubscriptions'],
  ['TrackComment', 'trackComments'],
  ['PlaylistRule', 'playlistRules'],
  ['ArtistFollow', 'artistFollows'],
  ['Like', 'likes'],
  ['PlayEvent', 'playEvents'],
  ['SourceConfig', 'sourceConfigs'],
  ['Config', 'configs'],
  ['DownloadTask', 'downloadTasks'],
  ['DeviceSync', 'deviceSyncs'],
  ['ScheduledJob', 'scheduledJobs'],
  ['Profile', 'profiles'],
  ['ProfileLike', 'profileLikes'],
  ['ProfilePlay', 'profilePlays'],
  ['PlaylistMember', 'playlistMembers'],
  ['UserFollow', 'userFollows'],
  ['TrackVariant', 'trackVariants'],
  ['Webhook', 'webhooks'],
  ['WebhookDelivery', 'webhookDeliveries'],
  ['AuditLog', 'auditLogs'],
  ['IngestJob', 'ingestJobs'],
] as const;

/**
 * Deliberately excluded: credentials and ephemeral room state.
 *
 * `LastfmLink` holds a per-user `sessionKey` (a bearer credential, like
 * `Session`/`ApiKey`) and `Scrobble` is a delivery queue for it — restoring the
 * queue without its link would either strand every row or re-scrobble plays
 * Last.fm already has. Both are re-creatable by the user in two clicks.
 *
 * `TelegramLink` is excluded for the same reason as `ApiKey`: a chat binding is
 * *derived* from a bot key, so restoring it without the key would leave a link
 * nobody can prove owns it. One `/link <key>` in the chat rebuilds it.
 */
export const BACKUP_EXCLUDED_MODELS = [
  'Session', 'ApiKey', 'Room', 'RoomMember', 'RoomQueueItem', 'RoomMessage', 'Scrobble', 'LastfmLink', 'TelegramLink',
  // One-time link tokens are single-use and expire in minutes; a backup copy
  // would be a replayable credential. SearchQuery is disposable telemetry.
  'TelegramLinkToken', 'SearchQuery', 'Approval',
  // A cache of resolved external stream URLs. Restoring it would resurrect
  // signed URLs that have long expired, so it is rebuilt on demand instead.
  'StreamResolution',
] as const;

/** The subset of Prisma's delegate surface a restore needs, so one map can cover every table. */
export interface TableDelegate {
  createMany(args: { data: never[]; skipDuplicates?: boolean }): Promise<{ count: number }>;
  deleteMany(args?: Record<string, never>): Promise<{ count: number }>;
  count(): Promise<number>;
}

/**
 * Semantic backup key → Prisma model delegate.
 *
 * Deliberately built from a CLIENT rather than from the `prisma` singleton: the
 * restore path has to run every statement on the interactive transaction's
 * client. Binding the delegates to the root client made `$transaction` wrap
 * nothing, so a mid-restore failure left the database half-written.
 */
type DelegateSource = { [K in keyof typeof prisma]?: unknown };

function tableDelegates(client: DelegateSource): Record<string, TableDelegate> {
  return {
    users: client.user as unknown as TableDelegate,
    artists: client.artist as unknown as TableDelegate,
    trackArtists: client.trackArtist as unknown as TableDelegate,
    tracks: client.track as unknown as TableDelegate,
    playlists: client.playlist as unknown as TableDelegate,
    playlistItems: client.playlistItem as unknown as TableDelegate,
    playlistReactions: client.playlistReaction as unknown as TableDelegate,
    podcastShows: client.podcastShow as unknown as TableDelegate,
    podcastEpisodes: client.podcastEpisode as unknown as TableDelegate,
    podcastSubscriptions: client.podcastSubscription as unknown as TableDelegate,
    trackComments: client.trackComment as unknown as TableDelegate,
    playlistRules: client.playlistRule as unknown as TableDelegate,
    artistFollows: client.artistFollow as unknown as TableDelegate,
    likes: client.like as unknown as TableDelegate,
    playEvents: client.playEvent as unknown as TableDelegate,
    sourceConfigs: client.sourceConfig as unknown as TableDelegate,
    configs: client.config as unknown as TableDelegate,
    downloadTasks: client.downloadTask as unknown as TableDelegate,
    deviceSyncs: client.deviceSync as unknown as TableDelegate,
    scheduledJobs: client.scheduledJob as unknown as TableDelegate,
    profiles: client.profile as unknown as TableDelegate,
    profileLikes: client.profileLike as unknown as TableDelegate,
    profilePlays: client.profilePlay as unknown as TableDelegate,
    playlistMembers: client.playlistMember as unknown as TableDelegate,
    userFollows: client.userFollow as unknown as TableDelegate,
    trackVariants: client.trackVariant as unknown as TableDelegate,
    webhooks: client.webhook as unknown as TableDelegate,
    webhookDeliveries: client.webhookDelivery as unknown as TableDelegate,
    auditLogs: client.auditLog as unknown as TableDelegate,
    ingestJobs: client.ingestJob as unknown as TableDelegate,
  };
}

export const DELEGATES: Record<string, TableDelegate> = tableDelegates(prisma);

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
    format: ENVELOPE_FORMAT,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  });
}

export function decryptBackup(body: string, key: Buffer): string {
  const envelope = JSON.parse(body) as { format?: string; iv?: string; tag?: string; data?: string };
  if (envelope.format !== ENVELOPE_FORMAT || !envelope.iv || !envelope.tag || !envelope.data) {
    throw new Error('not an encrypted backup');
  }
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString('utf8');
}

export async function createBackup(): Promise<{ file: string; bytes: number; counts: Record<string, number>; encrypted: boolean; restorable: boolean }> {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const [users, artists, trackArtists, tracks, playlists, playlistItems, playlistReactions, podcastShows, podcastEpisodes, podcastSubscriptions, trackComments, playlistRules, artistFollows, likes, playEvents, sourceConfigs, configs, downloadTasks, deviceSyncs, scheduledJobs, profiles, profileLikes, profilePlays, playlistMembers, userFollows, trackVariants, webhooks, webhookDeliveries, auditLogs, ingestJobs] =
    await Promise.all([
      prisma.user.findMany(),
      prisma.artist.findMany(),
      prisma.trackArtist.findMany(),
      prisma.track.findMany(),
      prisma.playlist.findMany(),
      prisma.playlistItem.findMany(),
      prisma.playlistReaction.findMany(),
      prisma.podcastShow.findMany(),
      prisma.podcastEpisode.findMany(),
      prisma.podcastSubscription.findMany(),
      prisma.trackComment.findMany(),
      prisma.playlistRule.findMany(),
      prisma.artistFollow.findMany(),
      prisma.like.findMany(),
      prisma.playEvent.findMany(),
      prisma.sourceConfig.findMany(),
      prisma.config.findMany(),
      prisma.downloadTask.findMany(),
      prisma.deviceSync.findMany(),
      prisma.scheduledJob.findMany(),
      prisma.profile.findMany(),
      prisma.profileLike.findMany(),
      prisma.profilePlay.findMany(),
      prisma.playlistMember.findMany(),
      prisma.userFollow.findMany(),
      prisma.trackVariant.findMany(),
      prisma.webhook.findMany(),
      prisma.webhookDelivery.findMany(),
      prisma.auditLog.findMany(),
      prisma.ingestJob.findMany(),
    ]);

  const key = backupKey();
  const safeUsers = key
    ? users
    : users.map(({ passwordHash: _passwordHash, ...user }) => user);
  // A webhook secret is a credential: never snapshot it, even encrypted.
  const safeWebhooks = webhooks.map(({ secret: _secret, ...hook }) => hook);

  const data = { users: safeUsers, artists, trackArtists, tracks, playlists, playlistItems, playlistReactions, podcastShows, podcastEpisodes, podcastSubscriptions, trackComments, playlistRules, artistFollows, likes, playEvents, sourceConfigs, configs, downloadTasks, deviceSyncs, scheduledJobs, profiles, profileLikes, profilePlays, playlistMembers, userFollows, trackVariants, webhooks: safeWebhooks, webhookDeliveries, auditLogs, ingestJobs };
  const counts = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, (v as unknown[]).length]));
  const name = `jamio-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const file = path.join(BACKUP_DIR, name);
  const plaintext = JSON.stringify({
    version: BACKUP_VERSION,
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

export interface BackupContents {
  version: number;
  createdAt: string;
  encrypted: boolean;
  restorable: boolean;
  data: Record<string, Array<Record<string, unknown>>>;
}

function parseJson(text: string): { format?: string; version?: number; createdAt?: string; encrypted?: boolean; restorable?: boolean; data?: Record<string, unknown> } {
  try {
    return JSON.parse(text) as ReturnType<typeof parseJson>;
  } catch {
    throw new Error('not a Jamio backup (invalid JSON)');
  }
}

/**
 * Validate + decode a snapshot body. Pure: no disk and no database, so the
 * restore contract is unit-testable without Postgres. The HTTP route and the
 * file reader both go through this one function — a body accepted here is a
 * body `restoreBackup` can actually write.
 */
export function parseBackupBody(body: string): BackupContents {
  let text = body;
  const probe = parseJson(text);
  if (probe && typeof probe === 'object' && probe.format === ENVELOPE_FORMAT) {
    const key = backupKey();
    if (!key) throw new Error('this backup is encrypted and JAMIO_BACKUP_KEY is not set');
    text = decryptBackup(text, key);
  }
  const parsed = parseJson(text);
  if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
    throw new Error('not a Jamio backup');
  }
  if (
    typeof parsed.version !== 'number' || !Number.isInteger(parsed.version) ||
    parsed.version < 1 || parsed.version > BACKUP_VERSION
  ) {
    throw new Error('unknown backup version');
  }
  for (const [key, value] of Object.entries(parsed.data)) {
    if (!(key in DELEGATES)) throw new Error(`unknown table in backup: ${key}`);
    if (!Array.isArray(value) || value.some((row) => row === null || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error(`bad rows for table: ${key}`);
    }
  }
  return {
    version: parsed.version,
    createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : '',
    encrypted: Boolean(parsed.encrypted),
    restorable: Boolean(parsed.restorable),
    data: parsed.data as Record<string, Array<Record<string, unknown>>>,
  };
}

/** Read + decrypt a snapshot from the backup directory, validating its shape. */
export async function readBackupFile(name: string): Promise<BackupContents> {
  if (!NAME_RE.test(name)) throw new Error('bad backup name');
  const file = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(file)) throw new Error('backup not found');
  return parseBackupBody(await fs.promises.readFile(file, 'utf8'));
}

export interface RestoreReport {
  dryRun: boolean;
  mode: 'merge' | 'replace';
  backup: { version: number; createdAt: string; encrypted: boolean; restorable: boolean };
  tables: Array<{ table: string; inBackup: number; existing: number; written: number }>;
  /** Users whose password hash was stripped at snapshot time: they must reset it. */
  usersNeedingReset: string[];
}

/**
 * Restore a snapshot.
 *
 * `dryRun` reports what would change and writes nothing — the panel always asks
 * for one before the real thing. `merge` (default) inserts rows that are missing
 * and leaves existing ones untouched; `replace` empties every snapshotted table
 * first, in reverse dependency order, inside one transaction.
 *
 * A plaintext snapshot has no password hashes (see the module note), so those
 * users get an unusable random hash and are reported back instead of silently
 * becoming passwordless.
 */
export async function restoreBackup(
  name: string,
  options: { dryRun?: boolean; mode?: 'merge' | 'replace' } = {},
): Promise<RestoreReport> {
  const mode = options.mode === 'replace' ? 'replace' : 'merge';
  const dryRun = options.dryRun !== false;
  const backup = await readBackupFile(name);
  const tables: RestoreReport['tables'] = [];
  const usersNeedingReset: string[] = [];

  if (dryRun) {
    for (const [, key] of BACKUP_TABLES) {
      const rows = backup.data[key] ?? [];
      const delegate = DELEGATES[key];
      const existing = delegate ? await delegate.count() : 0;
      tables.push({ table: key, inBackup: rows.length, existing, written: 0 });
    }
    return { dryRun: true, mode, backup: { version: backup.version, createdAt: backup.createdAt, encrypted: backup.encrypted, restorable: backup.restorable }, tables, usersNeedingReset };
  }

  const existingCounts = new Map<string, number>();
  for (const [, key] of BACKUP_TABLES) {
    const delegate = DELEGATES[key];
    existingCounts.set(key, delegate ? await delegate.count() : 0);
  }

  await prisma.$transaction(async (tx) => {
    // Every statement below must use the TRANSACTION's client. Using the
    // module-level DELEGATES map (bound to the root connection) made the
    // surrounding $transaction a no-op: each call committed on its own, so a
    // failure halfway through 'replace' left the database half-empty.
    const delegates = tableDelegates(tx);
    if (mode === 'replace') {
      // Never clear a table the backup did not explicitly include — otherwise a
      // partial snapshot would erase unrelated live rows. `key in data` also
      // counts an empty array, i.e. "this table should be empty after restore".
      const included = new Set(BACKUP_TABLES.filter(([, key]) => key in backup.data).map(([, key]) => key));
      for (const [, key] of [...BACKUP_TABLES].reverse()) {
        const delegate = delegates[key];
        if (delegate && included.has(key)) await delegate.deleteMany();
      }
    }
    for (const [, key] of BACKUP_TABLES) {
      const delegate = delegates[key];
      const rows = backup.data[key] ?? [];
      if (!delegate || rows.length === 0) {
        tables.push({ table: key, inBackup: rows.length, existing: existingCounts.get(key) ?? 0, written: 0 });
        continue;
      }
      const prepared = key === 'users' ? sanitizeRestoredUsers(rows, usersNeedingReset) : rows;
      const res = await delegate.createMany({ data: prepared as never[], skipDuplicates: true });
      tables.push({ table: key, inBackup: rows.length, existing: existingCounts.get(key) ?? 0, written: res.count });
    }
  }, { timeout: 120_000, maxWait: 30_000 });

  return { dryRun: false, mode, backup: { version: backup.version, createdAt: backup.createdAt, encrypted: backup.encrypted, restorable: backup.restorable }, tables, usersNeedingReset };
}

/** A snapshot taken without JAMIO_BACKUP_KEY has no password hashes; never restore a blank one. */
export function sanitizeRestoredUsers(rows: Array<Record<string, unknown>>, needingReset: string[]): Array<Record<string, unknown>> {
  return rows.map((row) => {
    // hashPassword() produces exactly `32-hex-salt:128-hex-scrypt-hash`.
    // A backup whose hash does not match this shape is treated as stripped.
    if (typeof row.passwordHash === 'string' && /^[0-9a-f]{32}:[0-9a-f]{128}$/i.test(row.passwordHash)) return row;
    const email = typeof row.email === 'string' ? row.email : String(row.id ?? 'unknown');
    needingReset.push(email);
    // Same shape as hashPassword(): `salt:hex`. Nothing matches it, so the account
    // can only be reached through an operator-issued password reset.
    return { ...row, passwordHash: `${crypto.randomBytes(16).toString('hex')}:${crypto.randomBytes(64).toString('hex')}` };
  });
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
      // A snapshot may be an encrypted credential dump; never let a proxy cache it.
      .header('cache-control', 'no-store')
      .header('content-disposition', `attachment; filename="${name}"`)
      .send(fs.createReadStream(file));
  });

  /**
   * Restore a snapshot. `dryRun` is the DEFAULT: it only reports what would be
   * written. A real restore must repeat the file name in `confirm` (so a stray
   * click cannot rewrite the database) and is superadmin-only — `backup:write`
   * alone is enough to create a snapshot, not to overwrite production rows.
   */
  app.post('/api/v1/admin/backups/:name/restore', async (req, reply) => {
    const actor = await requirePermission(req, 'backup', 'write');
    if (!actor) return reply.code(403).send({ error: 'unauthorized' });
    if (actor.role !== 'superadmin') return reply.code(403).send({ error: 'بازیابی فقط برای سوپرادمین است.' });
    const { name } = req.params as { name: string };
    if (!NAME_RE.test(name)) return reply.code(400).send({ error: 'bad name' });
    const body = (req.body ?? {}) as { dryRun?: unknown; mode?: unknown; confirm?: unknown };
    const dryRun = body.dryRun !== false;
    const mode = body.mode === 'replace' ? 'replace' : 'merge';
    if (!dryRun && body.confirm !== name) {
      return reply.code(400).send({ error: 'برای بازیابی واقعی، نام فایل را در فیلد confirm تکرار کن.' });
    }
    try {
      const report = await restoreBackup(name, { dryRun, mode });
      if (!dryRun) {
        await auditFromReq(req, 'backup.restore', { type: 'backup', id: name }, undefined, {
          mode,
          written: report.tables.reduce((sum, t) => sum + t.written, 0),
          usersNeedingReset: report.usersNeedingReset.length,
        });
      }
      return report;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(/not found/.test(message) ? 404 : 400).send({ error: message });
    }
  });
}
