import crypto from 'node:crypto';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { prisma } from './db';
import { auditFromReq } from './audit';
import { adminStepUp, requirePermission, STEP_UP_REQUIRED } from './acl';
import { getConfigNumber, setConfigValue } from './config';
import { openSecretSafe, sealSecret } from './lib/secrets';

/**
 * Backups (docs/ADMIN.md §0 — "backups"). A self-contained JSON snapshot of the
 * content + account tables, written to `./backups/` on the server and
 * downloadable by a superadmin.
 *
 * Credentials are the dangerous part of a snapshot:
 *   • With `KANZHE_BACKUP_KEY` set (recommended), the whole file is encrypted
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
const ENVELOPE_FORMAT = 'kanzhe-backup-encrypted-v1';

/** Bump when the on-disk snapshot layout changes incompatibly. */
export const BACKUP_VERSION = 3;

/**
 * Model → snapshot key, in restore-safe dependency order (parents first). The
 * snapshot and the restore script both walk this one list, so a table can never
 * be captured but not restored — or silently skipped by both.
 */
export const BACKUP_TABLES = [
  ['User', 'users'],
  ['ContentReport', 'contentReports'],
  ['AdminNote', 'adminNotes'],
  // Admin workbench: shared team tasks, internal content notes and in-app notices.
  ['AdminTask', 'adminTasks'],
  ['ContentNote', 'contentNotes'],
  ['AdminNotice', 'adminNotices'],
  ['Artist', 'artists'],
  ['ArtistAlias', 'artistAliases'],
  // Credits live in their own table: without it a restore resurrects tracks whose
  // artist pages are empty (the audit's backup test caught exactly this).
  ['Track', 'tracks'],
  ['TrackCredit', 'trackCredits'],
  ['TrackArtist', 'trackArtists'],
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
  ['AdminOperation', 'adminOperations'],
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
  // Mail panel + campaigns. Templates and canned replies first (no parents),
  // then campaigns before their recipient rows, then ticket threads.
  ['MailTemplate', 'mailTemplates'],
  ['MailCannedReply', 'mailCannedReplies'],
  ['EmailOptOut', 'emailOptOuts'],
  ['MailCampaign', 'mailCampaigns'],
  ['MailCampaignRecipient', 'mailCampaignRecipients'],
  ['BroadcastCampaign', 'broadcastCampaigns'],
  ['BroadcastRecipient', 'broadcastRecipients'],
  ['SmsOptOut', 'smsOptOuts'],
  ['MailTicket', 'mailTickets'],
  ['MailTicketNote', 'mailTicketNotes'],
] as const;

/**
 * Tables whose model has no scalar `id` field (composite primary keys like
 * ProfileLike/PlaylistMember, and keyed tables like Config). Prisma rejects
 * `orderBy: { id }` for them and logs a prisma:error before the fallback
 * kicks in, so these go straight to offset paging.
 */
const MODELS_WITHOUT_ID = new Set(
  Prisma.dmmf.datamodel.models
    .filter((model) => !model.fields.some((field) => field.name === 'id'))
    .map((model) => model.name),
);
export const BACKUP_NO_ID_TABLES: ReadonlySet<string> = new Set(
  BACKUP_TABLES.filter(([model]) => MODELS_WITHOUT_ID.has(model)).map(([, table]) => table),
);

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
  // Chat bindings and e-mail verification tokens: like TelegramLink and
  // PasswordResetToken, a restored row would be a replayable credential.
  'BaleLink', 'EmailVerificationToken',
  // A cache of resolved external stream URLs. Restoring it would resurrect
  // signed URLs that have long expired, so it is rebuilt on demand instead.
  'StreamResolution',
  // A hash of a live password-reset code or phone OTP. A snapshot is a replayable
  // credential and would outlive the short expiry the code is supposed to have.
  'PasswordResetToken', 'PhoneOtp',
  // Storage-plan metadata (docs/STORAGE-CDN-PLAN-FA.md). MediaObject.sizeBytes is
  // a BIGINT that the JSON snapshot cannot serialise, and the replica keys are
  // content-addressed facts rebuilt by the storage inventory / manifest backup
  // (Phase 4) rather than restored from a row dump. Tracks keep their own
  // streamUrl/sourceUrl, so a restore without these rows still plays today.
  'MediaObject', 'MediaReplica',
  // Disposable telemetry: per-day bandwidth counters are rebuilt by the meter.
  'BandwidthSample',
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
    contentReports: client.contentReport as unknown as TableDelegate,
    adminNotes: client.adminNote as unknown as TableDelegate,
    adminTasks: client.adminTask as unknown as TableDelegate,
    contentNotes: client.contentNote as unknown as TableDelegate,
    adminNotices: client.adminNotice as unknown as TableDelegate,
    artists: client.artist as unknown as TableDelegate,
    artistAliases: client.artistAlias as unknown as TableDelegate,
    trackArtists: client.trackArtist as unknown as TableDelegate,
    tracks: client.track as unknown as TableDelegate,
    trackCredits: client.trackCredit as unknown as TableDelegate,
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
    adminOperations: client.adminOperation as unknown as TableDelegate,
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
    mailTemplates: client.mailTemplate as unknown as TableDelegate,
    mailCannedReplies: client.mailCannedReply as unknown as TableDelegate,
    emailOptOuts: client.emailOptOut as unknown as TableDelegate,
    mailCampaigns: client.mailCampaign as unknown as TableDelegate,
    mailCampaignRecipients: client.mailCampaignRecipient as unknown as TableDelegate,
    broadcastCampaigns: client.broadcastCampaign as unknown as TableDelegate,
    broadcastRecipients: client.broadcastRecipient as unknown as TableDelegate,
    smsOptOuts: client.smsOptOut as unknown as TableDelegate,
    mailTickets: client.mailTicket as unknown as TableDelegate,
    mailTicketNotes: client.mailTicketNote as unknown as TableDelegate,
  };
}

export const DELEGATES: Record<string, TableDelegate> = tableDelegates(prisma);

export function backupKey(): Buffer | null {
  const raw = process.env.KANZHE_BACKUP_KEY?.trim();
  if (!raw) return null;
  // Accept a 32-byte hex/base64 secret or a passphrase (hashed to 32 bytes).
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  if (/^[A-Za-z0-9+/]{43}=?$/.test(raw)) {
    const decoded = Buffer.from(raw, 'base64');
    if (decoded.length === 32) return decoded;
  }
  return crypto.createHash('sha256').update(raw).digest();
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

/** Rows read per page. Big enough to keep the dump fast, small enough to stay flat. */
const BACKUP_PAGE = 1_000;
/** Fallback snapshot count when `backupRetentionKeep` is not set in Config. */
const DEFAULT_BACKUP_KEEP = Math.max(1, Number(process.env.BACKUP_KEEP) || 7);
/** Config key holding how many snapshots to keep (1–100). */
export const BACKUP_RETENTION_KEY = 'backupRetentionKeep';

/** Effective retention count, clamped to a sane range. */
export async function backupRetentionKeep(): Promise<number> {
  const raw = await getConfigNumber(BACKUP_RETENTION_KEY, DEFAULT_BACKUP_KEEP);
  return Math.min(100, Math.max(1, Math.floor(Number.isFinite(raw) ? raw : DEFAULT_BACKUP_KEEP)));
}

/** Largest snapshot the restore path will read into memory. */
export const MAX_RESTORE_BYTES = 512 * 1024 * 1024;
/** Snapshots contain password hashes and other secrets: readable only by the API user. */
const BACKUP_FILE_MODE = 0o600;

/** Append to a stream, waiting for the write to flush so memory stays bounded. */
export function writeChunk(stream: fs.WriteStream, chunk: string): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(chunk, (err?: Error | null) => (err ? reject(err) : resolve()));
  });
}

/**
 * Base64 encode a byte stream correctly.
 *
 * `chunk.toString('base64')` per chunk is wrong: base64 encodes three bytes at a
 * time, so a chunk boundary that is not a multiple of three injects padding in the
 * middle of the string and the envelope fails to authenticate on restore. This keeps
 * the leftover bytes until the next chunk.
 */
class Base64Encoder extends Transform {
  private rest: Buffer = Buffer.alloc(0);

  override _transform(chunk: Buffer, _enc: BufferEncoding, done: (err?: Error | null, data?: Buffer | string) => void): void {
    const buf = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
    const usable = buf.length - (buf.length % 3);
    this.rest = buf.subarray(usable);
    done(null, usable > 0 ? buf.subarray(0, usable).toString('base64') : '');
  }

  override _flush(done: (err?: Error | null, data?: Buffer | string) => void): void {
    done(null, this.rest.length ? this.rest.toString('base64') : '');
  }
}

/** Strip the columns a snapshot must never carry. */
function scrub(table: string, row: Record<string, unknown>, key: Buffer | null): Record<string, unknown> {
  if (table === 'users') {
    // Pending enrolments never survive a restore. Active factors are portable only
    // inside the authenticated encrypted envelope, independent of the old sealing key.
    const { totpSecret, totpPendingSecret: _pending, totpPendingExpiresAt: _expires, ...userRow } = row;
    if (key) {
      const plain = typeof totpSecret === 'string' ? openSecretSafe(totpSecret) : null;
      if (row.totpEnabled && !plain) throw new Error('factor recovery required: active TOTP secret is unreadable');
      return { ...userRow, totpSecret: plain };
    }
    const { passwordHash: _passwordHash, ...rest } = userRow;
    return rest;
  }
  if (table === 'webhooks') {
    // A webhook secret is a credential: never snapshot it, even encrypted.
    const { secret: _secret, ...rest } = row;
    return rest;
  }
  return row;
}

/**
 * Iterate a table in id order, one page at a time.
 *
 * The previous implementation ran `findMany()` with no bound on thirty tables at
 * once and then `JSON.stringify`ed the whole thing: a real catalogue would OOM the
 * API inside the scheduled job. Keyset paging keeps peak memory at one page while
 * producing exactly the same file shape, so restore is untouched.
 */
async function* tablePages(
  delegate: TableDelegate & { findMany?: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>> },
  hasId = true,
): AsyncGenerator<Array<Record<string, unknown>>> {
  if (!delegate.findMany) return;
  // Join tables (TrackArtist, ProfileLike, …) have a composite key and no `id`,
  // so keyset paging cannot address them. They start in offset paging instead
  // of failing once; the catch below stays as a safety net for anything else.
  let cursor: string | null = null;
  let offset = 0;
  let mode: 'cursor' | 'offset' = hasId ? 'cursor' : 'offset';
  for (;;) {
    let rows: Array<Record<string, unknown>>;
    if (mode === 'cursor') {
      try {
        rows = await delegate.findMany({
          take: BACKUP_PAGE,
          orderBy: { id: 'asc' },
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
      } catch {
        mode = 'offset';
        rows = await delegate.findMany({ take: BACKUP_PAGE, skip: offset });
      }
    } else {
      rows = await delegate.findMany({ take: BACKUP_PAGE, skip: offset });
    }
    if (rows.length === 0) return;
    yield rows;
    if (rows.length < BACKUP_PAGE) return;
    offset += rows.length;
    const last = rows[rows.length - 1]?.id;
    if (mode === 'cursor' && typeof last === 'string' && last !== cursor) cursor = last;
  }
}

async function writeDataSnapshot(
  plain: fs.WriteStream,
  delegates: Record<string, TableDelegate>,
  key: Buffer | null,
  counts: Record<string, number>,
  createdAt: string,
  restorable: boolean,
): Promise<void> {
  await writeChunk(
    plain,
    `{"version":${BACKUP_VERSION},"createdAt":${JSON.stringify(createdAt)},"encrypted":${Boolean(key)},"restorable":${restorable},"data":{`,
  );
  let firstTable = true;
  for (const [, table] of BACKUP_TABLES) {
    const delegate = delegates[table] as TableDelegate | undefined;
    const findMany = delegate && (delegate as unknown as { findMany?: unknown }).findMany;
    if (!delegate || typeof findMany !== 'function') continue;
    await writeChunk(plain, `${firstTable ? '' : ','}${JSON.stringify(table)}:[`);
    firstTable = false;
    let firstRow = true;
    for await (const rows of tablePages(delegate as never, !BACKUP_NO_ID_TABLES.has(table))) {
      for (const row of rows) {
        if (table === 'configs' && typeof row.key === 'string' && (row.key.startsWith('auth.factor.') || row.key.startsWith('auth.exchange.'))) continue;
        const safe = scrub(table, row, key);
        await writeChunk(plain, `${firstRow ? '' : ','}${JSON.stringify(safe)}`);
        firstRow = false;
        counts[table] = (counts[table] ?? 0) + 1;
      }
    }
    await writeChunk(plain, ']');
  }
  await writeChunk(plain, `},"counts":${JSON.stringify(counts)}}`);
}

export async function createBackup(): Promise<{ file: string; bytes: number; counts: Record<string, number>; encrypted: boolean; restorable: boolean }> {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const key = backupKey();
  const createdAt = new Date().toISOString();
  const name = `kanzhe-${createdAt.replace(/[:.]/g, '-')}.json`;
  const file = path.join(BACKUP_DIR, name);
  const plainPath = `${file}.tmp`;
  const restorable = Boolean(key);
  // Counts are tallied from the rows actually written (see below) so the header
  // can never disagree with the data it describes when the DB changes mid-backup.
  const counts: Record<string, number> = {};
  for (const [, table] of BACKUP_TABLES) counts[table] = 0;

  // ── plaintext pass: one table at a time, straight to disk ────────────────
  try {
    // The temp file holds password hashes when a key is set. Remove any stale
    // temp file first so the create mode (0600) is guaranteed to apply.
    fs.rmSync(plainPath, { force: true });
    const plain = fs.createWriteStream(plainPath, { encoding: 'utf8', mode: BACKUP_FILE_MODE });
    let plainError: Error | null = null;
    const onPlainError = (err: Error) => { plainError = err; };
    plain.on('error', onPlainError);
    try {
      // Repeatable-read transaction: every table page is read from one
      // consistent database snapshot even while live writes continue, so the
      // exported rows and their counts describe the same moment.
      await prisma.$transaction(async (tx) => {
        const delegates = tableDelegates(tx as unknown as DelegateSource);
        await writeDataSnapshot(plain, delegates, key, counts, createdAt, restorable);
      }, { isolationLevel: 'RepeatableRead', timeout: 3_600_000, maxWait: 10_000 });
    } finally {
      await new Promise<void>((resolve, reject) => {
        plain.end((err?: Error | null) => {
          plain.off('error', onPlainError);
          if (err || plainError) reject(err ?? plainError!);
          else resolve();
        });
      });
    }

    // ── envelope pass: encrypt while streaming, base64 as we go ──────────────
    if (key) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
      const out = fs.createWriteStream(file, { encoding: 'utf8', mode: BACKUP_FILE_MODE });
      let outError: Error | null = null;
      const onOutError = (err: Error) => { outError = err; };
      out.on('error', onOutError);
      try {
        await writeChunk(out, `{"format":${JSON.stringify(ENVELOPE_FORMAT)},"iv":${JSON.stringify(iv.toString('base64'))},"data":"`);
        const encoder = new Base64Encoder();
        const sink = new Writable({
          write(chunk, _enc, cb) {
            const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
            if (!text) { cb(); return; }
            out.write(text, (err?: Error | null) => cb(err ?? undefined));
          },
        });
        await pipeline(fs.createReadStream(plainPath), cipher, encoder, sink);
        await writeChunk(out, `","tag":${JSON.stringify(cipher.getAuthTag().toString('base64'))}}`);
      } finally {
        await new Promise<void>((resolve, reject) => {
          out.end((err?: Error | null) => {
            out.off('error', onOutError);
            if (err || outError) reject(err ?? outError!);
            else resolve();
          });
        });
      }
    } else {
      await fs.promises.copyFile(plainPath, file);
      await fs.promises.chmod(file, BACKUP_FILE_MODE).catch(() => undefined);
    }
  } finally {
    // Even a failed pass must never leave the plaintext dump (password hashes)
    // behind as a temp file.
    await fs.promises.rm(plainPath, { force: true }).catch(() => undefined);
  }

  const bytes = fs.statSync(file).size;

  // ── retention: the disk must not fill with snapshots ─────────────────────
  const keep = await backupRetentionKeep();
  const old = listBackups().filter((b) => b.name !== name).slice(keep - 1);
  for (const b of old) fs.rmSync(path.join(BACKUP_DIR, b.name), { force: true });

  return { file: name, bytes, counts, encrypted: Boolean(key), restorable };
}

export function listBackups(): Array<{ name: string; bytes: number; createdAt: string }> {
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
    throw new Error('not a Kanzhe backup (invalid JSON)');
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
  const authenticatedEnvelope = Boolean(probe && typeof probe === 'object' && probe.format === ENVELOPE_FORMAT);
  if (authenticatedEnvelope) {
    const key = backupKey();
    if (!key) throw new Error('this backup is encrypted and KANZHE_BACKUP_KEY is not set');
    text = decryptBackup(text, key);
  }
  const parsed = parseJson(text);
  if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
    throw new Error('not a Kanzhe backup');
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
  if (!authenticatedEnvelope && (parsed.data.users as Array<Record<string, unknown>> | undefined)?.some((row) => row.totpSecret)) {
    throw new Error('TOTP seeds require an authenticated encrypted backup');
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
  const stat = await fs.promises.stat(file);
  if (stat.size > MAX_RESTORE_BYTES) {
    throw new Error(`backup file is too large (${stat.size} bytes; limit ${MAX_RESTORE_BYTES})`);
  }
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
  options: { dryRun?: boolean; mode?: 'merge' | 'replace'; confirmReplace?: boolean } = {},
): Promise<RestoreReport> {
  const mode = options.mode === 'replace' ? 'replace' : 'merge';
  const dryRun = options.dryRun !== false;
  if (mode === 'replace' && !dryRun && options.confirmReplace !== true) {
    throw new Error('replace mode requires the explicit confirmReplace flag');
  }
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
      // Known and accepted: the deletes still cascade through foreign keys, so a
      // replace of `users` removes every row whose owner is not in the snapshot
      // (sessions, likes, rooms, api keys) even though those tables are not
      // snapshotted. Restoring into an empty database is the safe path.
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
      const prepared = key === 'users' ? sanitizeRestoredUsers(rows, usersNeedingReset) : key === 'configs' ? rows.filter((row) => typeof row.key !== 'string' || !row.key.startsWith('auth.factor.')) : rows;
      const res = await delegate.createMany({ data: prepared as never[], skipDuplicates: true });
      tables.push({ table: key, inBackup: rows.length, existing: existingCounts.get(key) ?? 0, written: res.count });
    }
  }, { timeout: 120_000, maxWait: 30_000 });

  return { dryRun: false, mode, backup: { version: backup.version, createdAt: backup.createdAt, encrypted: backup.encrypted, restorable: backup.restorable }, tables, usersNeedingReset };
}

/** A snapshot taken without KANZHE_BACKUP_KEY has no password hashes; never restore a blank one. */
export function sanitizeRestoredUsers(rows: Array<Record<string, unknown>>, needingReset: string[]): Array<Record<string, unknown>> {
  return rows.map((row) => {
    const { totpPendingSecret: _pending, totpPendingExpiresAt: _expires, ...rest } = row;
    const plain = typeof row.totpSecret === 'string' ? openSecretSafe(row.totpSecret) : null;
    if (row.totpEnabled && !plain) throw new Error('factor recovery required: backup lacks a usable active TOTP seed; use a validated SQL recovery with the original key');
    row = { ...rest, totpSecret: plain ? sealSecret(plain) : null, totpPendingSecret: null, totpPendingExpiresAt: null };
    // hashPassword() produces exactly `32-hex-salt:128-hex-scrypt-hash`.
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
    return {
      backups: listBackups(),
      encryptionEnabled: Boolean(backupKey()),
      retentionKeep: await backupRetentionKeep(),
    };
  });

  /** How many snapshots the retention sweep keeps (1–100). */
  app.post('/api/v1/admin/backups/retention', async (req, reply) => {
    if (!(await requirePermission(req, 'backup', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { keep } = (req.body ?? {}) as { keep?: unknown };
    const value = Number(keep);
    if (!Number.isInteger(value) || value < 1 || value > 100) {
      return reply.code(400).send({ error: 'تعداد نسخه‌های نگهداری‌شده باید عددی صحیح بین ۱ تا ۱۰۰ باشد.' });
    }
    await setConfigValue(BACKUP_RETENTION_KEY, String(value));
    await auditFromReq(req, 'backup.retention', { type: 'backup' }, undefined, { keep: value });
    return { retentionKeep: value };
  });

  /** Delete one snapshot by name. Sensitive: requires step-up for a session. */
  app.delete('/api/v1/admin/backups/:name', async (req, reply) => {
    const actor = await requirePermission(req, 'backup', 'write');
    if (!actor) return reply.code(403).send({ error: 'unauthorized' });
    const { name } = req.params as { name: string };
    if (!NAME_RE.test(name)) return reply.code(400).send({ error: 'bad name' });
    if (!(await adminStepUp(actor, req.body))) return reply.code(403).send({ ...STEP_UP_REQUIRED });
    const file = path.join(BACKUP_DIR, name);
    if (!fs.existsSync(file)) return reply.code(404).send({ error: 'not found' });
    fs.rmSync(file, { force: true });
    await auditFromReq(req, 'backup.delete', { type: 'backup', id: name });
    return { ok: true, deleted: name };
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
    const body = (req.body ?? {}) as { dryRun?: unknown; mode?: unknown; confirm?: unknown; confirmReplace?: unknown };
    const dryRun = body.dryRun !== false;
    const mode = body.mode === 'replace' ? 'replace' : 'merge';
    if (!dryRun && body.confirm !== name) {
      return reply.code(400).send({ error: 'برای بازیابی واقعی، نام فایل را در فیلد confirm تکرار کن.' });
    }
    if (!dryRun && mode === 'replace' && body.confirmReplace !== true) {
      return reply.code(400).send({ error: 'بازیابی حالت replace به تأیید اضافه نیاز دارد: confirmReplace را true بفرست.' });
    }
    // A real restore rewrites live rows: an interactive session must re-prove
    // its password or a current TOTP code before the destructive step.
    if (!dryRun && !(await adminStepUp(actor, body))) {
      return reply.code(403).send({ ...STEP_UP_REQUIRED });
    }
    try {
      const report = await restoreBackup(name, { dryRun, mode, confirmReplace: body.confirmReplace === true });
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
