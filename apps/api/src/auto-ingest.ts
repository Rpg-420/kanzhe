import { prisma } from './db';
import { SOURCES } from './sourcer';

/**
 * Live ingestion without an admin.
 *
 * The crawl engine already exists — `SOURCES` + `runSource()` + the `source.run`
 * job type + the scheduler that runs due jobs — but nothing ever CREATED those
 * jobs, so a fresh install only ingested when an operator clicked "run" in the
 * panel. This module seeds one job per source and keeps them in step with the
 * per-source enable toggle.
 *
 * Everything here is idempotent: it only adds the missing pieces, so it is safe
 * to run at every boot and again on a schedule (a deploy that adds a source
 * picks it up on its own).
 */

/** Tracks requested per run. Small on purpose: the scheduler runs often. */
export const AUTO_INGEST_LIMIT = 15;

/** Default cadence per source; overridable with KANZHE_AUTO_INGEST_MINUTES. */
export const DEFAULT_INTERVAL_MINUTES = 60;

export interface PlannedIngestJob {
  name: string;
  type: 'source.run';
  payload: { key: string; limit: number };
  intervalMinutes: number;
  nextRunAt: Date;
}

export interface PlanInput {
  /** Source keys the crawler knows about (from SOURCES). */
  sources: readonly string[];
  /** SourceConfig rows: false disables that source, missing means enabled. */
  enabledByKey: ReadonlyMap<string, boolean>;
  /** Keys that already have a source.run job. */
  existingKeys: ReadonlySet<string>;
  now: Date;
  intervalMinutes?: number;
  limit?: number;
}

/**
 * Which `source.run` jobs are missing. Pure, so the policy is testable without a
 * database or a network: it decides enablement, de-duplication and the stagger.
 */
export function planAutoIngestJobs(input: PlanInput): PlannedIngestJob[] {
  const intervalMinutes = Math.max(5, Math.floor(input.intervalMinutes ?? DEFAULT_INTERVAL_MINUTES));
  const limit = Math.max(1, Math.floor(input.limit ?? AUTO_INGEST_LIMIT));
  const missing = input.sources
    .filter((key) => input.enabledByKey.get(key) !== false)
    .filter((key) => !input.existingKeys.has(key));

  // Spread the first runs across the interval instead of firing every source in
  // the same minute: ten crawls at once is a self-inflicted burst.
  const intervalMs = intervalMinutes * 60_000;
  return missing.map((key, index) => ({
    name: `auto: ${key}`,
    type: 'source.run' as const,
    payload: { key, limit },
    intervalMinutes,
    nextRunAt: new Date(input.now.getTime() + Math.round((index / Math.max(missing.length, 1)) * intervalMs)),
  }));
}

/** Read the current state and create whatever jobs are missing. Returns how many. */
export async function ensureAutoIngestJobs(now: Date = new Date()): Promise<number> {
  // One switch for the whole feature: an operator who wants manual control can
  // keep it off without disabling the scheduler's other sweeps.
  if (process.env.KANZHE_AUTO_INGEST === '0') return 0;

  let configs: Array<{ key: string; enabled: boolean }>;
  let jobs: Array<{ payload: unknown }>;
  try {
    [configs, jobs] = await Promise.all([
      prisma.sourceConfig.findMany({ select: { key: true, enabled: true } }),
      prisma.scheduledJob.findMany({ where: { type: 'source.run' }, select: { payload: true } }),
    ]);
  } catch {
    return 0; // table missing or the database is down: the next tick retries
  }

  const enabledByKey = new Map<string, boolean>();
  for (const row of configs) enabledByKey.set(row.key, row.enabled);
  // A job carries its source in `payload.key`; a hand-made job with a different
  // payload shape simply does not match, and the planner adds its own.
  const existingKeys = new Set<string>();
  for (const job of jobs) {
    const key = (job.payload as { key?: unknown } | null)?.key;
    if (typeof key === 'string') existingKeys.add(key);
  }

  const planned = planAutoIngestJobs({
    sources: SOURCES.map((s) => s.key),
    enabledByKey,
    existingKeys,
    now,
    intervalMinutes: Number(process.env.KANZHE_AUTO_INGEST_MINUTES) || DEFAULT_INTERVAL_MINUTES,
  });
  // No early return when the source jobs already exist: the surface jobs below
  // are seeded independently, and returning here is what kept them from ever
  // being created on a server whose sources were already scheduled.
  if (planned.length > 0) {
    await prisma.scheduledJob.createMany({ data: planned }).catch(() => undefined);
    console.log(`[auto-ingest] scheduled ${planned.length} source run(s): ${planned.map((p) => p.payload.key).join(', ')}`);
  }

  // Two "surface" jobs, seeded the same way: the charts keep an international
  // catalogue moving, and playlist generation keeps the curated rails from going
  // stale. Both are daily and idempotent (created only when that type is missing).
  let createdSurface = 0;
  // Every job type that keeps the catalogue honest must be seeded here. Only three
  // were, so on a fresh deploy lyrics backfill, genre/artist refresh, the monitor
  // and backups were declared in jobs.ts but nothing ever created a schedule for
  // them — the features existed and silently never ran.
  for (const job of [
    { name: 'auto: charts', type: 'chart.sync', payload: { limit: 50 }, everyMin: 24 * 60 },
    { name: 'auto: playlists', type: 'playlist.generate', payload: undefined, everyMin: 24 * 60 },
    { name: 'auto: stream health', type: 'stream.health', payload: { limit: 40, warm: 40 }, everyMin: 24 * 60 },
    { name: 'auto: genres', type: 'genre.refresh', payload: { genresPerRun: 2 }, everyMin: 6 * 60 },
    { name: 'auto: artists', type: 'artist.refresh', payload: { artistsPerRun: 6 }, everyMin: 6 * 60 },
    { name: 'auto: lyrics', type: 'lyrics.backfill', payload: { limit: 300 }, everyMin: 24 * 60 },
    { name: 'auto: monitor', type: 'monitor.alert', payload: undefined, everyMin: 60 },
    { name: 'auto: backup', type: 'backup', payload: undefined, everyMin: 24 * 60 },
  ]) {
    // findFirst→create is a race across replicas: two of them could both see
    // "missing" and seed the same job twice. The advisory lock serialises the
    // check-and-create exactly like the first-superadmin registration does.
    const made = await prisma
      .$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(728313002)`;
        const exists = await tx.scheduledJob.findFirst({ where: { type: job.type }, select: { id: true } });
        if (exists) return null;
        return tx.scheduledJob.create({
          data: {
            name: job.name,
            type: job.type,
            payload: job.payload,
            intervalMinutes: job.everyMin,
            enabled: true,
            nextRunAt: new Date(),
          },
        });
      })
      .catch(() => null);
    if (made) {
      createdSurface += 1;
      console.log(`[auto-ingest] seeded ${job.name}`);
    }
  }

  return planned.length + createdSurface;
}
