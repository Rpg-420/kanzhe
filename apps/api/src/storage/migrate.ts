/**
 * Archive migration engine (Phase 3): LOCAL_FILE tracks (and optional resolver
 * cache files) → content-addressed MediaObject + PENDING replicas → verified
 * uploads to Hot / Master.
 *
 * Properties required by the plan:
 *   - `dryRun` reports volume/counts and writes nothing (no DB rows, no uploads)
 *   - idempotent: a second run skips READY replicas and performs zero re-uploads
 *   - a manifest (`storage-manifest.json`) is written BEFORE any upload
 *   - duplicates (same sha256) share one object and upload once
 *   - optional bitrate ladder (128/192 [+320]) built with ffmpeg; originals go
 *     only to Master, derivatives to Hot
 *   - progress recorded in AdminOperation when running for real
 *   - `verify` re-checks READY replicas and fails mismatches
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prisma } from '../db';
import { audioCachePath } from '../audio-cache';
import { streamCacheKey } from '../stream';
import { resolutionKeyFor } from '../lib/resolution-key';
import { AUDIO_EXTENSIONS, audioKey } from './keys';
import { ensureMediaObject, ensureReplica, markReplicaFailed } from './replicas';
import { sha256OfSource } from './source';
import { StorageError, type StorageBackend } from './types';
import { derivativePlan, transcodeMp3, type TranscodeRunner } from './ladder';
import { syncReplicaRow, type BackendMap } from './worker';
import { storageRuntime } from './registry';

export type MigrateTarget = 'hot' | 'master' | 'both';

export interface MigrateOptions {
  dryRun?: boolean;
  verify?: boolean;
  limit?: number;
  concurrency?: number;
  batch?: number;
  source?: 'local' | 'resolver';
  to?: MigrateTarget;
  ladder?: boolean;
  include320?: boolean;
  manifestPath?: string;
  /** Restrict the run to specific track ids (tests, targeted ops). */
  trackIds?: string[];
  /** Test seams: override drivers / ffmpeg runner / hot base URL. */
  backends?: { hot?: StorageBackend | null; master?: StorageBackend | null };
  hotPublicBase?: string | null;
  transcode?: TranscodeRunner;
  operation?: boolean;
}

export interface MigrateReport {
  dryRun: boolean;
  source: 'local' | 'resolver';
  to: MigrateTarget;
  scanned: number;
  planned: number;
  duplicates: number;
  missingFiles: number;
  unsupported: number;
  uploaded: number;
  derivativesBuilt: number;
  alreadyReady: number;
  verifyOk: number;
  verifyFailed: number;
  uploadFailed: number;
  linkedTracks: number;
  skippedUncached: number;
  manifestPath: string | null;
  operationId: string | null;
  durationMs: number;
  errors: string[];
}

interface ManifestEntry {
  sha256: string;
  sizeBytes: number;
  key: string;
  ext: string;
  title?: string;
  slug?: string;
  status: 'planned' | 'ready' | 'partial' | 'failed';
  replicas: Record<string, { id: string; status: string }>;
}

interface ManifestFile {
  version: 1;
  generatedAt: string;
  source: string;
  entries: Record<string, ManifestEntry>;
}

interface Candidate {
  trackId: string;
  title: string;
  slug: string;
  filePath: string;
  ext: string;
  bitrate: number | null;
}

interface Prepared extends Candidate {
  sha256: string;
  sizeBytes: number;
  key: string;
}

function isLocalRow(track: { streamUrl: string; source: string }): boolean {
  return track.streamUrl.startsWith('/api/v1/media/') || track.source === 'LOCAL_FILE';
}

async function loadCandidates(source: 'local' | 'resolver', limit?: number, trackIds?: string[]): Promise<{ candidates: Candidate[]; skippedUncached: number }> {
  const idFilter = trackIds && trackIds.length > 0 ? { id: { in: trackIds } } : {};
  if (source === 'local') {
    const rows = await prisma.track.findMany({
      where: { AND: [{ OR: [{ streamUrl: { startsWith: '/api/v1/media/' } }, { source: 'LOCAL_FILE' }] }, idFilter] },
      select: { id: true, title: true, slug: true, sourceUrl: true, streamUrl: true, source: true, qualityBitrate: true },
      orderBy: { createdAt: 'asc' },
      ...(limit && limit > 0 ? { take: limit } : {}),
    });
    const candidates: Candidate[] = rows
      .filter((r) => Boolean(r.sourceUrl) && isLocalRow(r))
      .map((r) => ({
        trackId: r.id, title: r.title, slug: r.slug, filePath: r.sourceUrl as string,
        ext: path.extname(r.sourceUrl as string).replace(/^\./, '').toLowerCase(),
        bitrate: r.qualityBitrate ?? null,
      }));
    return { candidates, skippedUncached: 0 };
  }
  // resolver: only rows whose resolved URL is cached on disk can be archived now.
  const rows = await prisma.track.findMany({
    where: { AND: [{ streamUrl: { startsWith: '/api/v1/discover/' } }, idFilter] },
    select: { id: true, title: true, slug: true, streamUrl: true, source: true, qualityBitrate: true },
    orderBy: { createdAt: 'asc' },
    ...(limit && limit > 0 ? { take: limit } : {}),
  });
  const candidates: Candidate[] = [];
  let skippedUncached = 0;
  for (const row of rows) {
    const query = resolutionKeyFor(row.streamUrl);
    if (!query) { skippedUncached += 1; continue; }
    const resolved = await prisma.streamResolution.findUnique({ where: { query }, select: { streamUrl: true } });
    if (!resolved?.streamUrl) { skippedUncached += 1; continue; }
    const cached = audioCachePath(streamCacheKey(row.id, undefined, resolved.streamUrl), 'mp3');
    const st = await fsp.stat(cached).catch(() => null);
    if (!st?.isFile()) { skippedUncached += 1; continue; }
    candidates.push({
      trackId: row.id, title: row.title, slug: row.slug, filePath: cached,
      ext: 'mp3', bitrate: row.qualityBitrate ?? null,
    });
  }
  return { candidates, skippedUncached };
}

async function readManifest(file: string): Promise<ManifestFile> {
  try {
    const parsed = JSON.parse(await fsp.readFile(file, 'utf8')) as Partial<ManifestFile>;
    if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
      return { version: 1, generatedAt: String(parsed.generatedAt ?? ''), source: String(parsed.source ?? ''), entries: parsed.entries as Record<string, ManifestEntry> };
    }
  } catch { /* new manifest */ }
  return { version: 1, generatedAt: new Date().toISOString(), source: '', entries: {} };
}

async function writeManifest(file: string, manifest: ManifestFile): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.part-${process.pid}`;
  await fsp.writeFile(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
  await fsp.rename(tmp, file);
}

async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      out[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return out;
}

export async function migrateArchive(options: MigrateOptions = {}): Promise<MigrateReport> {
  const started = Date.now();
  const dryRun = options.dryRun === true;
  const source = options.source === 'resolver' ? 'resolver' : 'local';
  const to: MigrateTarget = options.to ?? 'hot';
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 2, 8));
  const batchSize = Math.max(1, options.batch ?? 25);
  const report: MigrateReport = {
    dryRun, source, to, scanned: 0, planned: 0, duplicates: 0, missingFiles: 0, unsupported: 0,
    uploaded: 0, derivativesBuilt: 0, alreadyReady: 0, verifyOk: 0, verifyFailed: 0, uploadFailed: 0,
    linkedTracks: 0, skippedUncached: 0, manifestPath: null, operationId: null, durationMs: 0, errors: [],
  };

  const rt = storageRuntime();
  const hotDriver = options.backends?.hot ?? (rt.config.hotConfigured ? rt.backends.hot : null);
  const masterDriver = options.backends?.master ?? (rt.config.master ? rt.backends.master : null);
  const hotBase = options.hotPublicBase ?? rt.config.hot?.publicBase ?? null;
  const targets: Array<{ name: 'hot' | 'master'; driver: StorageBackend | null }> = [];
  if (to === 'hot' || to === 'both') targets.push({ name: 'hot', driver: hotDriver });
  if (to === 'master' || to === 'both') targets.push({ name: 'master', driver: masterDriver });
  if (!dryRun) {
    const missing = targets.filter((t) => !t.driver).map((t) => t.name);
    if (missing.length > 0) {
      throw new StorageError(`no configured ${missing.join('/')} backend for --to ${to} (set MEDIA_HOT_* / MEDIA_MASTER_S3_*)`, false);
    }
    if (options.ladder && !hotDriver) throw new StorageError('--ladder needs a Hot backend', false);
  }
  if (options.ladder && !dryRun && !hotBase) throw new StorageError('--ladder needs a Hot public base (MEDIA_HOT_PUBLIC_BASE)', false);

  const { candidates, skippedUncached } = await loadCandidates(source, options.limit, options.trackIds);
  report.scanned = candidates.length;
  report.skippedUncached = skippedUncached;

  // Phase A: prepare (stat + hash) — no DB writes, no uploads.
  const prepared: Prepared[] = [];
  const seenSha = new Set<string>();
  for (const c of candidates) {
    const st = await fsp.stat(c.filePath).catch(() => null);
    if (!st?.isFile()) { report.missingFiles += 1; continue; }
    if (!(AUDIO_EXTENSIONS as readonly string[]).includes(c.ext)) { report.unsupported += 1; continue; }
    const { sha256, sizeBytes } = await sha256OfSource({ filePath: c.filePath });
    if (seenSha.has(sha256)) report.duplicates += 1;
    seenSha.add(sha256);
    prepared.push({ ...c, sha256, sizeBytes, key: audioKey(sha256, c.ext) });
  }
  report.planned = prepared.length;

  let manifestFile: string | null = null;
  let manifest: ManifestFile | null = null;
  if (!dryRun) {
    manifestFile = options.manifestPath
      ? path.resolve(options.manifestPath)
      : path.join(process.cwd(), 'storage-manifest.json');
    report.manifestPath = manifestFile;
    manifest = await readManifest(manifestFile);
    manifest.generatedAt = new Date().toISOString();
    manifest.source = source;
    // Manifest BEFORE the first upload: a crash mid-run leaves an auditable plan.
    for (const p of prepared) {
      manifest.entries[p.trackId] = {
        sha256: p.sha256, sizeBytes: p.sizeBytes, key: p.key, ext: p.ext,
        title: p.title, slug: p.slug, status: 'planned', replicas: {},
      };
    }
    await writeManifest(manifestFile, manifest);
  }

  let operationId: string | null = null;
  if (!dryRun && options.operation !== false) {
    const op = await prisma.adminOperation.create({
      data: {
        kind: 'storage.migrate', status: 'RUNNING', progress: 0, total: prepared.length,
        message: `source=${source} to=${to}${options.ladder ? ' ladder' : ''}`,
      },
    });
    operationId = op.id;
    report.operationId = op.id;
  }

  // Duplicates reuse the object and upload once (see sharedPromises below).
  const backendsMap: BackendMap = {};
  for (const t of targets) if (t.driver) backendsMap[t.driver.name] = t.driver;

  // A sha is prepared/uploaded exactly once even when duplicate tracks land in
  // the same concurrent batch: later callers await the first caller's promise.
  const sharedPromises = new Map<string, Promise<{ objectId: string; replicas: Array<{ id: string; backend: string; key: string; status: string }> }>>();
  const getShared = (p: Prepared) => {
    const existing = sharedPromises.get(p.sha256);
    if (existing) return existing;
    const promise = (async () => {
      const object = await ensureMediaObject({
        sha256: p.sha256, sizeBytes: p.sizeBytes,
        mimeType: p.ext === 'm4a' ? 'audio/mp4' : p.ext === 'flac' ? 'audio/flac' : p.ext === 'wav' ? 'audio/wav' : 'audio/mpeg',
        kind: 'audio', ext: p.ext, bitrate: p.bitrate,
      });
      const replicas: Array<{ id: string; backend: string; key: string; status: string }> = [];
      for (const t of targets) {
        if (!t.driver) continue;
        const replica = await ensureReplica({ objectId: object.id, backend: t.driver.name, key: p.key });
        replicas.push({ id: replica.id, backend: replica.backend, key: replica.key, status: replica.status });
      }
      const shared = { objectId: object.id, replicas };
      // Upload each replica (idempotent: READY rows are skipped; --verify re-checks).
      for (const rep of shared.replicas) {
        const driver = backendsMap[rep.backend] ?? null;
        if (!driver) { report.uploadFailed += 1; report.errors.push(`${rep.backend}: driver missing`); continue; }
        if (rep.status === 'READY') {
          if (options.verify) {
            const v = await driver.verify(rep.key, { sizeBytes: p.sizeBytes, sha256: p.sha256 });
            if (v.ok) report.verifyOk += 1;
            else {
              report.verifyFailed += 1;
              await markReplicaFailed(rep.id, `verify mismatch: ${v.reason ?? 'unknown'}`, new Date());
              report.errors.push(`verify failed ${rep.backend}:${rep.key}: ${v.reason ?? ''}`);
            }
          } else {
            report.alreadyReady += 1;
          }
          continue;
        }
        const res = await syncReplicaRow(rep.id, { backends: backendsMap, sourcePath: p.filePath });
        if (res.status === 'ready') { report.uploaded += 1; rep.status = 'READY'; }
        else if (res.status === 'failed') { report.uploadFailed += 1; report.errors.push(`${rep.backend}: ${res.reason ?? 'upload failed'}`); }
        else report.errors.push(`${rep.backend}: skipped (${res.reason ?? ''})`);
      }
      return shared;
    })();
    sharedPromises.set(p.sha256, promise);
    return promise;
  };

  const processOne = async (p: Prepared): Promise<void> => {
    if (dryRun) return;
    const shared = await getShared(p);

    // Link the track to the object (duplicates link to the shared object).
    const linked = await prisma.track.updateMany({ where: { id: p.trackId, mediaObjectId: null }, data: { mediaObjectId: shared.objectId } });
    if (linked.count > 0) report.linkedTracks += 1;

    // Optional bitrate ladder: derivatives (128/192 [+320]) to Hot, variants updated.
    if (options.ladder && hotDriver && hotBase) {
      const rungs = derivativePlan(p.bitrate, { include320: options.include320 });
      if (rungs.length > 0) {
        const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kanzhe-ladder-'));
        try {
          for (const rung of rungs) {
            const outPath = path.join(tempDir, `${p.sha256}-${rung}.mp3`);
            try {
              await transcodeMp3(p.filePath, outPath, rung, options.transcode);
            } catch (err) {
              report.errors.push(`transcode ${rung}k failed: ${(err as Error)?.message?.slice(0, 120)}`);
              continue;
            }
            const { sha256: dsha, sizeBytes: dsize } = await sha256OfSource({ filePath: outPath });
            const dkey = audioKey(dsha, 'mp3');
            const dObject = await ensureMediaObject({
              sha256: dsha, sizeBytes: dsize, mimeType: 'audio/mpeg', kind: 'audio', ext: 'mp3',
              bitrate: rung, sourceObjectId: shared.objectId,
            });
            const replica = await ensureReplica({ objectId: dObject.id, backend: hotDriver.name, key: dkey });
            if (replica.status !== 'READY') {
              const res = await syncReplicaRow(replica.id, { backends: { [hotDriver.name]: hotDriver }, sourcePath: outPath });
              if (res.status === 'failed') report.errors.push(`derivative ${rung}k upload: ${res.reason ?? ''}`);
            }
            const url = `${hotBase.replace(/\/+$/, '')}/${dkey}`;
            const existing = await prisma.trackVariant.findFirst({
              where: { trackId: p.trackId, bitrate: rung, format: 'mp3' },
              select: { id: true, url: true },
            });
            if (existing) {
              if (existing.url !== url) {
                // url is part of @@unique([trackId,url]) — update only when free.
                const clash = await prisma.trackVariant.findFirst({ where: { trackId: p.trackId, url } , select: { id: true } });
                if (!clash) await prisma.trackVariant.update({ where: { id: existing.id }, data: { url, mediaObjectId: dObject.id } });
                else await prisma.trackVariant.update({ where: { id: existing.id }, data: { mediaObjectId: dObject.id } });
              } else {
                await prisma.trackVariant.update({ where: { id: existing.id }, data: { mediaObjectId: dObject.id } });
              }
            } else {
              await prisma.trackVariant.create({
                data: { trackId: p.trackId, url, bitrate: rung, format: 'mp3', source: 'LOCAL_FILE', mediaObjectId: dObject.id },
              });
            }
            report.derivativesBuilt += 1;
          }
        } finally {
          await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    }

    if (manifest && manifestFile) {
      const entry = manifest.entries[p.trackId];
      const reps = shared.replicas;
      const statuses = reps.length > 0 && reps.every((r) => r.status === 'READY') ? 'ready'
        : reps.some((r) => r.status === 'READY') ? 'partial' : 'failed';
      manifest.entries[p.trackId] = {
        ...entry, sha256: p.sha256, sizeBytes: p.sizeBytes, key: p.key, ext: p.ext,
        title: p.title, slug: p.slug, status: statuses,
        replicas: Object.fromEntries(reps.map((r) => [r.backend, { id: r.id, status: r.status }])),
      };
    }
  };

  // Phase B: process in batches, flushing the manifest and AdminOperation progress.
  let processed = 0;
  for (let offset = 0; offset < prepared.length; offset += batchSize) {
    const chunk = prepared.slice(offset, offset + batchSize);
    await mapLimit(chunk, concurrency, async (p) => {
      try {
        await processOne(p);
      } catch (err) {
        report.uploadFailed += 1;
        report.errors.push(`${p.slug}: ${(err as Error)?.message?.slice(0, 200)}`);
      }
      processed += 1;
    });
    if (manifest && manifestFile) await writeManifest(manifestFile, manifest);
    if (operationId) {
      await prisma.adminOperation.update({
        where: { id: operationId },
        data: { progress: processed, total: prepared.length, message: `${processed}/${prepared.length} processed` },
      }).catch(() => undefined);
    }
  }

  if (operationId) {
    await prisma.adminOperation.update({
      where: { id: operationId },
      data: {
        status: report.uploadFailed > 0 || report.verifyFailed > 0 ? 'FAILED' : 'SUCCEEDED',
        progress: prepared.length,
        result: {
          scanned: report.scanned, planned: report.planned, uploaded: report.uploaded,
          alreadyReady: report.alreadyReady, verifyOk: report.verifyOk, verifyFailed: report.verifyFailed,
          uploadFailed: report.uploadFailed, duplicates: report.duplicates, derivativesBuilt: report.derivativesBuilt,
          missingFiles: report.missingFiles,
        },
      },
    }).catch(() => undefined);
  }

  report.errors = report.errors.slice(0, 20);
  report.durationMs = Date.now() - started;
  return report;
}

