import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from './db';
import { normalizeJobCreate, normalizeJobUpdate } from './job-input';
import { runSource } from './sourcer';
import { createBackup } from './backup';
import { generateAutoPlaylists, generateSmartCatalogPlaylists } from './playlists-auto';
import { CHART_SOURCES, syncChart } from './charts';
import { scanStreamHealth, warmPendingStreams } from './stream-patrol';
import { refreshGenres } from './genre-refresh';
import { refreshArtists } from './artist-refresh';
import { runMonitor } from './monitor';
import { backfillLyrics } from './lyrics-backfill';
import { auditFromReq } from './audit';
import { runReplicaLoop } from './storage/worker';
import { flushBandwidth } from './storage/bandwidth';
import { diskStatus, pruneStaging } from './storage/policy';
import { IMPORT_ROOT } from './lib/media-input';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { requirePermission } from './acl';

/**
 * Scheduled jobs (docs/ADMIN.md §0 — "scheduled-jobs UI"). A small registry of
 * recurring tasks the in-process scheduler runs when `nextRunAt` is due. `type`
 * keys map to executors here; `payload` carries executor args. A `backup` job is
 * superadmin-only to create (it can read account rows), `source.run` is not.
 */
export type JobType =
  | 'source.run' | 'backup' | 'playlist.generate' | 'chart.sync'
  | 'stream.health' | 'genre.refresh' | 'artist.refresh' | 'monitor.alert' | 'lyrics.backfill'
  | 'storage.sync' | 'storage.cleanup' | 'bandwidth.flush';
export const JOB_TYPES: JobType[] = [
  'source.run', 'backup', 'playlist.generate', 'chart.sync',
  'stream.health', 'genre.refresh', 'artist.refresh', 'monitor.alert', 'lyrics.backfill',
  'storage.sync', 'storage.cleanup', 'bandwidth.flush',
];

type JobRow = { type: string; payload: unknown; intervalMinutes: number };

/** Chart sync limit is always an integer in 1..50. */
export function clampChartLimit(raw: unknown, fallback = 50): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(50, Math.max(1, Math.trunc(n)));
}

async function execute(job: JobRow): Promise<{ status: 'OK' | 'FAILED'; message: string }> {
  const payload = (job.payload ?? {}) as {
    key?: string; limit?: number; source?: string; warm?: number;
    genresPerRun?: number; langs?: Array<'fa' | 'en' | 'finglish'>; runIndex?: number;
    artistsPerRun?: number; perArtist?: number; always?: boolean; skipSources?: string[];
    staleHours?: number;
  };
  try {
    if (job.type === 'source.run') {
      if (!payload.key) return { status: 'FAILED', message: 'payload.key لازم است' };
      // The per-source toggle in the panel must win over a scheduled job: an
      // auto-seeded job would otherwise keep crawling a source an operator
      // deliberately switched off.
      const config = await prisma.sourceConfig
        .findUnique({ where: { key: payload.key }, select: { enabled: true } })
        .catch(() => null);
      if (config && config.enabled === false) return { status: 'OK', message: 'منبع غیرفعال است' };
      const res = await runSource(payload.key, Number(payload.limit) || 15);
      // The crawler's own verdict used to be thrown away, so CIRCUIT_OPEN / PARTIAL /
      // zero-seen runs were all recorded as OK and monitor could never see a dead
      // source. Mirror the classification runSource already makes.
      const blocked = Boolean((res as { blocked?: boolean }).blocked);
      const runStatus = String((res as { status?: string }).status ?? '');
      // A run that saw nothing and was blocked or unfinished is not a success:
      // recording CIRCUIT_OPEN as OK hid a dead source from the monitor.
      const failed =
        (res.seen ?? 0) === 0 && (blocked || (runStatus !== 'COMPLETED' && runStatus !== 'OK'));
      return {
        status: failed ? 'FAILED' : 'OK',
        message: `${blocked ? 'BLOCKED ' : ''}saved=${res.saved} seen=${res.seen}${runStatus ? ` status=${runStatus}` : ''}`,
      };
    }
    if (job.type === 'backup') {
      const r = await createBackup();
      return { status: 'OK', message: `${r.file} (${r.bytes} bytes)` };
    }
    if (job.type === 'stream.health') {
      // Charts arrive unmeasured by design; this is the pass that turns the flag
      // into a verified fact instead of a promise nobody kept. A small warm budget
      // runs alongside it so the first play of a freshly imported chart row is not
      // 20-40 seconds of silence while the resolver works.
      const warm = await warmPendingStreams(Number(payload.warm) || 40).catch(() => ({ warmed: 0, failed: 0, skipped: 0 }));
      const r = await scanStreamHealth({ limit: Number(payload.limit) || 40, onlyUnmeasured: true, autoRepair: true });
      return {
        // Dead streams are exactly what the monitor is for: recording the pass
        // as OK cleared its warning while the problem was still on the board.
        status: r.dead > 0 ? 'FAILED' : 'OK',
        message: `scanned=${r.scanned} healthy=${r.healthy} dead=${r.dead} unchecked=${r.unchecked} repaired=${r.repaired} warmed=${warm.warmed}`,
      };
    }
    if (job.type === 'bandwidth.flush') {
      const r = await flushBandwidth();
      return { status: 'OK', message: `flushed=${r.flushed} bytes=${r.bytes} requests=${r.requests}` };
    }
    if (job.type === 'storage.sync') {
      // Drain due MediaReplica rows (PENDING / FAILED-due / expired lease):
      // claim → upload → verify → READY. An unverified upload never goes READY.
      const r = await runReplicaLoop({ limit: Number(payload.limit) || 5 });
      return {
        status: r.failed > 0 ? 'FAILED' : 'OK',
        message: `scanned=${r.scanned} ready=${r.ready} failed=${r.failed} skipped=${r.skipped}`,
      };
    }
    if (job.type === 'storage.cleanup') {
      // Disk hygiene: drop stale .part/.measure-* temp files and report free space.
      const cacheDir = process.env.KANZHE_AUDIO_CACHE?.trim() || path.join(tmpdir(), 'kanzhe-audio-cache');
      const pruned = await pruneStaging({ dirs: [IMPORT_ROOT, cacheDir], olderThanMs: Number(payload.staleHours || 24) * 60 * 60 * 1000 });
      const disk = diskStatus(IMPORT_ROOT);
      const low = disk?.low ?? false;
      return {
        status: low ? 'FAILED' : 'OK',
        message: `removed=${pruned.removed} (${pruned.bytes} bytes)${disk ? ` diskUsed=${disk.usedPct}% free=${(disk.freeBytes / 1024 ** 3).toFixed(1)}GB` : ''}${low ? ' LOW_DISK' : ''}`,
      };
    }
    if (job.type === 'genre.refresh') {
      // Unattended catalogue growth: rotates through the taxonomy and three
      // search languages, importing only rows the catalogue does not hold.
      const r = await refreshGenres({
        genresPerRun: Number(payload.genresPerRun) || 4,
        langs: Array.isArray(payload.langs) && payload.langs.length > 0 ? payload.langs : undefined,
        runIndex: Number.isFinite(payload.runIndex) ? Number(payload.runIndex) : undefined,
        budgetSeconds: Math.max(60, Math.min(Math.round(job.intervalMinutes * 60 * 0.8), 1800)),
      });
      const detail = r.perGenre
        .filter((g) => g.imported > 0 || g.failed > 0)
        .map((g) => `${g.genre}/${g.lang}:+${g.imported}${g.errors && g.errors.length > 0 ? ` (${g.errors[0]})` : ''}`)
        .join('، ');
      const noop = r.imported === 0 && r.failed === 0;
      return {
        status: 'OK',
        // A run that imported nothing and failed nothing is not a success story: the
        // dashboard used to show green for a job that had been a no-op for days.
        message: `${noop ? 'NOOP ' : ''}imported=${r.imported} skipped=${r.skipped} failed=${r.failed}${detail ? ` | ${detail}` : ''}`,
      };
    }
    if (job.type === 'artist.refresh') {
      // Turns «دنبال کردن هنرمند» — ArtistFollow rows nothing consumed — into
      // imports of that artist's recent uploads.
      const r = await refreshArtists({
        artistsPerRun: Number(payload.artistsPerRun) || 6,
        perArtist: Number(payload.perArtist) || 4,
        budgetSeconds: Math.max(60, Math.min(Math.round(job.intervalMinutes * 60 * 0.8), 1800)),
      });
      const detail = r.perArtist.filter((a) => a.imported > 0)
        .map((a) => `${a.artist}:+${a.imported}`)
        .slice(0, 8)
        .join('، ');
      const noop = r.imported === 0 && r.failed === 0;
      return {
        status: 'OK',
        message: `${noop ? 'NOOP ' : ''}imported=${r.imported} skipped=${r.skipped} failed=${r.failed}${detail ? ` | ${detail}` : ''}`,
      };
    }
    if (job.type === 'lyrics.backfill') {
      const r = await backfillLyrics({ limit: Number(payload.limit) || 60 });
      return { status: 'OK', message: `scanned=${r.scanned} filled=${r.filled} missed=${r.missed} finished=${r.finished}` };
    }
    if (job.type === 'monitor.alert') {
      const r = await runMonitor({ always: payload.always === true });
      return {
        status: 'OK',
        message: r.problems.length > 0
          ? `${r.problems.length} هشدار، ${r.sent} پیام ارسال شد`
          : r.skipped
            ? 'همه‌چیز سالم است (پیامی ارسال نشد)'
            : 'همه‌چیز سالم است',
      };
    }
    if (job.type === 'chart.sync') {
      const limit = clampChartLimit(payload.limit ?? 50);
      const which = typeof payload.source === 'string' && payload.source ? payload.source.toLowerCase() : 'all';
      // Providers that are permanently unreachable from this host (Deezer's API
      // refuses both datacentres) are skipped rather than reported as a failure
      // every single day — a permanent red line trains people to ignore the board.
      const skip = new Set((payload.skipSources ?? []).map((s) => String(s).toLowerCase()));
      const targets = (which === 'all' ? [...CHART_SOURCES] : [which]).filter((t) => !skip.has(t));
      const parts: string[] = [];
      let ok = 0;
      for (const target of targets) {
        try {
          const r = await syncChart(target, limit);
          ok += 1;
          parts.push(`${target}: +${r.saved}/${r.seen}${r.playlist ? ` (${r.playlist.trackCount})` : ''}`);
        } catch (err) {
          parts.push(`${target}: ${(err as Error).message}`);
        }
      }
      return { status: ok > 0 ? 'OK' : 'FAILED', message: parts.join(' | ') };
    }
    if (job.type === 'playlist.generate') {
      // Two generators: the play-history charts and the catalogue-keyword moods.
      // Only the first used to run, so a fresh install (no history yet) produced
      // no playlists at all even though the moods had plenty to work with.
      const [made, moods] = await Promise.all([generateAutoPlaylists(), generateSmartCatalogPlaylists()]);
      const all = [...made, ...moods];
      return {
        status: 'OK',
        message: all.length ? all.map((m) => `${m.title} (${m.trackCount})`).join('، ') : 'کاتالوگ برای ساخت پلی‌لیست کافی نبود',
      };
    }
    return { status: 'FAILED', message: `نوع ناشناخته: ${job.type}` };
  } catch (err) {
    return { status: 'FAILED', message: (err as Error)?.message ?? String(err) };
  }
}

/**
 * Lease one run of a job.
 *
 * The scheduler's `nextRunAt` claim keeps a job from re-firing on its own, but
 * nothing kept a manual "run now" from overlapping a scheduled run of the same
 * job (or a second click while the first was still going). `lastStatus` doubles
 * as the lease marker: RUNNING means someone owns it, and a RUNNING row whose
 * lastRunAt is older than the stale window (a crash) can be taken over.
 */
async function leaseJobRun(id: string): Promise<boolean> {
  const stale = new Date(Date.now() - 2 * 3600_000);
  const res = await prisma.scheduledJob
    .updateMany({
      where: {
        id,
        OR: [
          { lastStatus: null },
          { lastStatus: { not: 'RUNNING' } },
          { lastRunAt: null },
          { lastRunAt: { lt: stale } },
        ],
      },
      data: { lastStatus: 'RUNNING', lastRunAt: new Date() },
    })
    .catch(() => ({ count: 0 }));
  return res.count > 0;
}

async function startOperation(job: JobRow & { id: string }, requestedBy: string | null): Promise<string> {
  const operationId = randomUUID();
  await prisma.adminOperation.create({
    data: {
      id: operationId,
      kind: `job:${job.type}`,
      resourceId: job.id,
      status: 'RUNNING',
      progress: 5,
      requestedBy,
    },
  }).catch(() => {});
  await prisma.scheduledJob
    .update({ where: { id: job.id }, data: { lastOperationId: operationId } })
    .catch(() => {});
  return operationId;
}

async function finishOperation(operationId: string, outcome: { status: 'OK' | 'FAILED'; message: string }): Promise<void> {
  await prisma.adminOperation.update({
    where: { id: operationId },
    data: {
      status: outcome.status === 'OK' ? 'SUCCEEDED' : 'FAILED',
      progress: 100,
      message: outcome.message,
      result: outcome as never,
    },
  }).catch(() => {});
}

/** Run every enabled job whose `nextRunAt` is due. Called by the scheduler tick. */
export async function runDueJobs(limit = 10): Promise<number> {
  let due;
  try {
    due = await prisma.scheduledJob.findMany({
      where: { enabled: true, OR: [{ nextRunAt: null }, { nextRunAt: { lte: new Date() } }] },
      orderBy: { nextRunAt: 'asc' },
      take: limit,
    });
  } catch {
    return 0; // table missing / DB down
  }
  let ran = 0;
  for (const job of due) {
    // Claim BEFORE running: a crash (or a failed update below) used to leave
    // `nextRunAt` in the past, so the same job re-fired every 60 s forever.
    const nextRunAt = new Date(Date.now() + job.intervalMinutes * 60_000);
    const claim = await prisma.scheduledJob.updateMany({
      where: { id: job.id, enabled: true, OR: [{ nextRunAt: null }, { nextRunAt: { lte: new Date() } }] },
      data: { nextRunAt },
    }).catch(() => ({ count: 0 }));
    if (claim.count === 0) continue;
    if (!(await leaseJobRun(job.id))) continue; // a manual run owns it
    const operationId = await startOperation(job, null);
    const outcome = await execute(job);
    await finishOperation(operationId, outcome);
    await prisma.scheduledJob
      .update({
        where: { id: job.id },
        data: { lastRunAt: new Date(), nextRunAt, lastStatus: outcome.status, lastMessage: outcome.message, lastOperationId: operationId },
      })
      .catch(() => {});
    ran += 1;
  }
  return ran;
}

export async function registerScheduleRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/jobs', async (req, reply) => {
    if (!(await requirePermission(req, 'jobs', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const jobs = await prisma.scheduledJob.findMany({ orderBy: { createdAt: 'desc' } });
    return { jobs, types: JOB_TYPES };
  });

  app.post('/api/v1/admin/jobs', async (req, reply) => {
    const user = await requirePermission(req, 'jobs', 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const parsed = normalizeJobCreate((req.body ?? {}) as Record<string, unknown>, { types: JOB_TYPES, role: user.role });
    if (!parsed.ok) return reply.code(parsed.status).send({ error: parsed.error });
    const { name, type, payload, intervalMinutes: minutes, enabled } = parsed.value;
    const job = await prisma.scheduledJob.create({
      data: {
        name,
        type,
        payload: payload as never,
        intervalMinutes: minutes,
        enabled,
        nextRunAt: new Date(Date.now() + minutes * 60_000),
      },
    });
    await auditFromReq(req, 'job.create', { type: 'job', id: job.id }, undefined, { name: job.name, type: job.type, intervalMinutes: job.intervalMinutes });
    return { job };
  });

  /** Edit a job in place: name, interval, payload and enabled. Type is immutable. */
  app.patch('/api/v1/admin/jobs/:id', async (req, reply) => {
    const user = await requirePermission(req, 'jobs', 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const existing = await prisma.scheduledJob.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'not found' });
    const parsed = normalizeJobUpdate((req.body ?? {}) as Record<string, unknown>, {
      role: user.role,
      existing: { type: existing.type },
    });
    if (!parsed.ok) return reply.code(parsed.status).send({ error: parsed.error });
    const { name, payload, intervalMinutes, enabled } = parsed.value;
    const nextInterval = intervalMinutes ?? existing.intervalMinutes;
    const nextEnabled = enabled ?? existing.enabled;
    const data: Prisma.ScheduledJobUpdateInput = {};
    if (name !== undefined) data.name = name;
    if (payload !== undefined) {
      data.payload = payload === null ? Prisma.DbNull : (payload as Prisma.InputJsonValue);
    }
    if (intervalMinutes !== undefined) data.intervalMinutes = intervalMinutes;
    if (enabled !== undefined) data.enabled = enabled;
    // Keep nextRunAt honest: disabling clears it, enabling/re-timing restarts the
    // wait from now instead of leaving a stale timestamp in the past (which would
    // fire the job on the next scheduler tick).
    if (!nextEnabled) data.nextRunAt = null;
    else if ((enabled === true && !existing.enabled) || intervalMinutes !== undefined) {
      data.nextRunAt = new Date(Date.now() + nextInterval * 60_000);
    }
    const job = await prisma.scheduledJob.update({ where: { id }, data });
    await auditFromReq(
      req,
      'job.update',
      { type: 'job', id },
      { name: existing.name, intervalMinutes: existing.intervalMinutes, enabled: existing.enabled, payload: existing.payload },
      { name: job.name, intervalMinutes: job.intervalMinutes, enabled: job.enabled, payload: job.payload },
    );
    return { job };
  });

  app.post('/api/v1/admin/jobs/:id/run', async (req, reply) => {
    const user = await requirePermission(req, 'jobs', 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const job = await prisma.scheduledJob.findUnique({ where: { id } });
    if (!job) return reply.code(404).send({ error: 'not found' });
    // Same gate as job creation: a pre-existing backup job must not become a
    // superadmin-only action's escape hatch through the run endpoint.
    if (job.type === 'backup' && user.role !== 'superadmin') return reply.code(403).send({ error: 'اجرای backup فقط برای سوپرادمین است' });
    // A second click (or a scheduled run of the same job) must not run it twice.
    if (!(await leaseJobRun(id))) return reply.code(409).send({ error: 'این جاب همین حالا در حال اجراست.' });
    const operationId = await startOperation(job, user.id);
    const outcome = await execute(job);
    await finishOperation(operationId, outcome);
    // A manual run must not move the schedule: rewriting `nextRunAt` here made
    // every "run now" click push the job's cadence out (accumulating drift).
    const updated = await prisma.scheduledJob.update({
      where: { id },
      data: { lastRunAt: new Date(), lastStatus: outcome.status, lastMessage: outcome.message, lastOperationId: operationId },
    });
    await auditFromReq(req, 'job.run', { type: 'job', id }, undefined, { ...outcome, operationId });
    return { job: updated, outcome, operationId };
  });

  // Trackable operation status: the run response carries operationId, and this
  // endpoint lets the admin panel/automation read the final outcome or poll a
  // long scheduled run without holding the original request open.
  app.get('/api/v1/admin/operations', async (req, reply) => {
    if (!(await requirePermission(req, 'jobs', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const resourceId = (req.query as { resourceId?: string } | undefined)?.resourceId;
    const operations = await prisma.adminOperation.findMany({
      where: resourceId ? { resourceId } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { operations };
  });

  app.get('/api/v1/admin/operations/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'jobs', 'read'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const operation = await prisma.adminOperation.findUnique({ where: { id } });
    if (!operation) return reply.code(404).send({ error: 'not found' });
    return { operation };
  });

  // Charts are the day-to-day growth path, so an operator needs a one-click way to
  // pull them without waiting for the daily tick.
  app.post('/api/v1/admin/charts/:source/run', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { source } = req.params as { source: string };
    const which = String(source).toLowerCase();
    if (which !== 'all' && !(CHART_SOURCES as readonly string[]).includes(which)) {
      return reply.code(400).send({ error: `source باید یکی از ${['all', ...CHART_SOURCES].join(', ')} باشد` });
    }
    const limit = clampChartLimit((req.query as { limit?: string } | undefined)?.limit ?? 50);
    const targets = which === 'all' ? [...CHART_SOURCES] : [which];
    const results = [];
    for (const target of targets) {
      try {
        results.push(await syncChart(target, limit));
      } catch (err) {
        results.push({ source: target, error: (err as Error).message });
      }
    }
    const failed = results.filter((r) => 'error' in r);
    await auditFromReq(req, 'chart.run', { type: 'chart', id: which }, undefined, {
      limit,
      targets: targets.length,
      failed: failed.length,
    });
    return { ok: failed.length === 0, results };
  });

  app.post('/api/v1/admin/jobs/:id/toggle', {
    schema: {
      body: {
        type: 'object',
        required: ['enabled'],
        properties: { enabled: { type: 'boolean' } },
      },
    },
  }, async (req, reply) => {
    if (!(await requirePermission(req, 'jobs', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== 'boolean') return reply.code(400).send({ error: 'enabled باید boolean باشد' });
    // `update` on a missing row raised P2025 → 500 before the error handler existed.
    const res = await prisma.scheduledJob.updateMany({
      where: { id },
      data: { enabled, nextRunAt: enabled ? new Date(Date.now() + 60_000) : null },
    });
    if (res.count === 0) return reply.code(404).send({ error: 'not found' });
    const job = await prisma.scheduledJob.findUnique({ where: { id } });
    await auditFromReq(req, 'job.toggle', { type: 'job', id }, undefined, { enabled });
    return { job };
  });

  app.delete('/api/v1/admin/jobs/:id', async (req, reply) => {
    if (!(await requirePermission(req, 'jobs', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    await prisma.scheduledJob.deleteMany({ where: { id } });
    await auditFromReq(req, 'job.delete', { type: 'job', id });
    return { ok: true };
  });

  /** Regenerate the auto-curated playlists now (Weekly/Monthly Top). */
  app.post('/api/v1/admin/playlists/generate', async (req, reply) => {
    if (!(await requirePermission(req, 'tracks', 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const made = await generateAutoPlaylists();
    await auditFromReq(req, 'playlist.generate', { type: 'playlist', id: 'auto' }, undefined, { made });
    return { generated: made };
  });
}
