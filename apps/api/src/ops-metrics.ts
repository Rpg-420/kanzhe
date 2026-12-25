/**
 * Operational metrics for the admin board: backup freshness, relay health,
 * background queue pressure and delivery backlogs. These are real probes / DB
 * counts, not estimates; every probe is bounded so the endpoint stays fast.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { ytQueueStats } from './discover';

export interface OpsMetrics {
  generatedAt: string;
  backup: { latestName: string | null; latestAt: string | null; ageSeconds: number | null; bytes: number | null; restorable: boolean };
  relay: { configured: boolean; ok: boolean; status: number | null; latencyMs: number | null };
  queue: { ytQueued: number; ytInflight: number; ytMaxQueue: number; ytMaxInflight: number; scheduledFailed: number; ingestPending: number };
  backlogs: { scrobblePending: number; scrobbleFailed: number; webhookFailed: number };
  coverage: { tileTracks: number };
}

function backupDir(): string {
  return process.env.KANZHE_BACKUP_DIR?.trim() || path.resolve(process.cwd(), 'backups');
}

type BackupKind = 'json' | 'json-enc' | 'sql' | 'media';

const BACKUP_KINDS: Array<{ re: RegExp; kind: BackupKind }> = [
  { re: /^kanzhe-.*\.json$/, kind: 'json' },
  { re: /^kanzhe-.*\.json\.enc$/, kind: 'json-enc' },
  { re: /^(?:kanzhe-db-.*|db-.*)\.sql\.gz$/, kind: 'sql' },
  { re: /^kanzhe-media-.*\.tar\.gz$/, kind: 'media' },
];

function backupKind(name: string): BackupKind | null {
  for (const rule of BACKUP_KINDS) if (rule.re.test(name)) return rule.kind;
  return null;
}

/** Can this backup file be restored with the configuration we have right now? */
function backupRestorable(dir: string, name: string, kind: BackupKind, hasKey: boolean): boolean {
  const file = path.join(dir, name);
  if (kind === 'json-enc') return hasKey;
  if (kind === 'sql' || kind === 'media') {
    // A real gzip archive starts with 1f 8b; a truncated/empty dump is not restorable.
    try {
      const fd = fs.openSync(file, 'r');
      const head = Buffer.alloc(2);
      const read = fs.readSync(fd, head, 0, 2, 0);
      fs.closeSync(fd);
      return read === 2 && head[0] === 0x1f && head[1] === 0x8b;
    } catch {
      return false;
    }
  }
  // Plain JSON snapshot: the header written first says whether it is encrypted
  // or marked restorable. Reading a bounded prefix keeps this cheap for 30MB+ files.
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.min(256, fs.fstatSync(fd).size));
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const head = buf.toString('utf8');
    const parsed = JSON.parse(head.slice(0, head.lastIndexOf('}') + 1)) as { encrypted?: boolean; restorable?: boolean };
    if (parsed.encrypted === true) return hasKey;
    return parsed.restorable === true;
  } catch {
    return false;
  }
}

/**
 * Newest backup in the directory across every format the project writes:
 * JSON snapshots (plain or encrypted), pg_dump `*.sql.gz` (both `kanzhe-db-*`
 * from scripts/backup.sh and `db-*` from the host cron) and media tarballs.
 * Zero-byte files and `.tmp` leftovers are ignored.
 */
export function latestBackup(dir = backupDir(), now = new Date()) {
  try {
    const hasKey = Boolean(process.env.KANZHE_BACKUP_KEY?.trim());
    const files = fs.readdirSync(dir)
      .filter((name) => !name.endsWith('.tmp') && !name.endsWith('.tmp.'))
      .map((name) => {
        const kind = backupKind(name);
        if (!kind) return null;
        const st = fs.statSync(path.join(dir, name));
        if (!st.isFile() || st.size === 0) return null;
        return { name, kind, bytes: st.size, mtime: st.mtime };
      })
      .filter((x): x is { name: string; kind: BackupKind; bytes: number; mtime: Date } => x !== null)
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
    const first = files[0];
    if (!first) return { latestName: null, latestAt: null, ageSeconds: null, bytes: null, restorable: false };
    return {
      latestName: first.name,
      latestAt: first.mtime.toISOString(),
      ageSeconds: Math.max(0, Math.round((now.getTime() - first.mtime.getTime()) / 1000)),
      bytes: first.bytes,
      restorable: backupRestorable(dir, first.name, first.kind, hasKey),
    };
  } catch {
    return { latestName: null, latestAt: null, ageSeconds: null, bytes: null, restorable: false };
  }
}

async function relayHealth(now: () => number = Date.now) {
  const raw = process.env.EU_RELAY_URL?.trim();
  if (!raw) return { configured: false, ok: false, status: null, latencyMs: null };
  const base = raw.replace(/\/relay\/?$/, '');
  const started = now();
  try {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2500), cache: 'no-store' });
    return { configured: true, ok: res.ok, status: res.status, latencyMs: Math.max(0, now() - started) };
  } catch {
    return { configured: true, ok: false, status: null, latencyMs: Math.max(0, now() - started) };
  }
}

export async function collectOpsMetrics(options: { now?: Date; relay?: typeof relayHealth } = {}): Promise<OpsMetrics> {
  const now = options.now ?? new Date();
  const [relay, scheduledFailed, ingestPending, scrobblePending, scrobbleFailed, webhookFailed, tileTracks] = await Promise.all([
    (options.relay ?? relayHealth)(),
    prisma.scheduledJob.count({ where: { lastStatus: 'FAILED' } }),
    prisma.ingestJob.count({ where: { status: 'PENDING' } }),
    prisma.scrobble.count({ where: { status: 'pending' } }),
    prisma.scrobble.count({ where: { status: 'failed' } }),
    prisma.webhookDelivery.count({ where: { status: 'FAILED' } }),
    prisma.track.count({ where: { coverUrl: { contains: '/tile-' } } }),
  ]);
  return {
    generatedAt: now.toISOString(),
    backup: latestBackup(backupDir(), now),
    relay,
    queue: {
      ytQueued: ytQueueStats.queued,
      ytInflight: ytQueueStats.inflight,
      ytMaxQueue: ytQueueStats.maxQueue,
      ytMaxInflight: ytQueueStats.maxInflight,
      scheduledFailed,
      ingestPending,
    },
    backlogs: { scrobblePending, scrobbleFailed, webhookFailed },
    coverage: { tileTracks },
  };
}

export async function registerOpsMetricsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/admin/metrics/operations', async (req, reply) => {
    const allowed = !!(await requirePermission(req, 'analytics', 'read'));
    if (!allowed) return reply.code(403).send({ error: 'unauthorized' });
    try {
      return await collectOpsMetrics();
    } catch {
      return reply.code(503).send({ error: 'ops metrics unavailable' });
    }
  });
}
