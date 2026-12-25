/**
 * Cover migration: upload mirrored cover files from the API's local cover store to
 * the storage backends (Hot first; Master when configured), verify them, and link
 * every Track that references the file via `coverMediaObjectId`.
 *
 * Content-addressed keys (`covers/v1/<sha256>.<ext>`) make re-runs idempotent:
 * a READY replica is never re-uploaded unless `verify` finds a mismatch. The
 * serializer only rewrites `coverUrl` to the Hot base for tracks whose cover
 * replica is READY, so a partial run leaves the rest on the API origin.
 */
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '../db';
import { coverKey } from './keys';
import { defaultIngestBackends, ingestCoverFile, type IngestBackends } from './ingest';
import { sha256OfSource } from './source';
import { markReplicaFailed } from './replicas';
import { syncReplicaRow, runtimeBackendMap, type BackendMap } from './worker';

const COVER_URL_RE = /^\/api\/v1\/covers\/([a-z0-9-]+\.(jpg|jpeg|png|webp|gif|avif))$/i;

export interface CoversMigrateOptions {
  dryRun?: boolean;
  verify?: boolean;
  /** Only retry FAILED cover replicas (no full rescan); uses the track's local cover file. */
  failedOnly?: boolean;
  /** Maximum number of cover files to process. */
  limit?: number;
  coverDir?: string;
  backends?: IngestBackends;
  manifestPath?: string;
  trackIds?: string[];
}

export interface CoversMigrateReport {
  dryRun: boolean;
  coverDir: string;
  filesScanned: number;
  planned: number;
  missing: number;
  unsupported: number;
  skipped: number;
  tracksLinked: number;
  uploaded: number;
  alreadyReady: number;
  verifyOk: number;
  verifyFailed: number;
  uploadFailed: number;
  manifestPath: string | null;
  durationMs: number;
  errors: string[];
}

interface CoverManifest {
  version: 1;
  generatedAt: string;
  entries: Record<string, { sha256?: string; sizeBytes?: number; key?: string; status?: string; tracks?: number }>;
}

function defaultCoverDir(): string {
  const env = process.env.KANZHE_COVER_DIR?.trim();
  if (env) return env;
  const cwd = process.cwd();
  // The API process runs with cwd=apps/api (cover store at .media/covers); the
  // CLI launcher runs from the repo root, where the same store lives one level
  // down. Pick whichever exists so `npm run storage:covers -- --dry-run` sees
  // real covers instead of reporting every file as missing.
  // Repo-root CLI first looks under apps/api (the API's real store), then cwd.
  for (const candidate of [path.join(cwd, 'apps', 'api', '.media', 'covers'), path.join(cwd, '.media', 'covers')]) {
    if (existsSync(candidate)) return candidate;
  }
  return path.join(cwd, '.media', 'covers');
}

async function readManifest(file: string): Promise<CoverManifest> {
  try {
    const parsed = JSON.parse(await fsp.readFile(file, 'utf8')) as Partial<CoverManifest>;
    if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
      return { version: 1, generatedAt: String(parsed.generatedAt ?? ''), entries: parsed.entries as CoverManifest['entries'] };
    }
  } catch { /* new manifest */ }
  return { version: 1, generatedAt: new Date().toISOString(), entries: {} };
}

async function writeManifest(file: string, manifest: CoverManifest): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.part-${process.pid}`;
  await fsp.writeFile(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
  await fsp.rename(tmp, file);
}

export async function migrateCovers(options: CoversMigrateOptions = {}): Promise<CoversMigrateReport> {
  const started = Date.now();
  const dryRun = options.dryRun === true;
  const coverDir = path.resolve(options.coverDir ?? defaultCoverDir());
  const report: CoversMigrateReport = {
    dryRun, coverDir, filesScanned: 0, planned: 0, missing: 0, unsupported: 0, skipped: 0,
    tracksLinked: 0, uploaded: 0, alreadyReady: 0, verifyOk: 0, verifyFailed: 0, uploadFailed: 0,
    manifestPath: null, durationMs: 0, errors: [],
  };
  const targets = options.backends ?? defaultIngestBackends();
  if (!dryRun && !targets.hot && !targets.master) {
    throw new Error('no configured hot/master backend for cover migration (set MEDIA_HOT_* / MEDIA_MASTER_S3_*)');
  }
  const map: BackendMap = {
    ...runtimeBackendMap(),
    ...(targets.hot ? { [targets.hot.name]: targets.hot } : {}),
    ...(targets.master ? { [targets.master.name]: targets.master } : {}),
  };

  if (options.failedOnly) {
    const failed = await prisma.mediaReplica.findMany({
      where: {
        status: 'FAILED',
        object: {
          kind: 'cover',
          ...(options.trackIds && options.trackIds.length > 0
            ? { coverTracks: { some: { id: { in: options.trackIds } } } }
            : {}),
        },
      },
      include: { object: { include: { coverTracks: { select: { coverUrl: true }, take: 1 } } } },
      orderBy: { updatedAt: 'asc' },
      take: options.limit && options.limit > 0 ? options.limit : 2000,
    });
    report.filesScanned = failed.length;
    report.planned = failed.length;
    for (const replica of failed) {
      const coverUrl = replica.object.coverTracks[0]?.coverUrl ?? '';
      const m = COVER_URL_RE.exec(coverUrl);
      const filePath = m ? path.join(coverDir, m[1]) : null;
      const exists = filePath ? await fsp.stat(filePath).then((st) => st.isFile()).catch(() => false) : false;
      if (!dryRun && !exists) {
        report.skipped += 1;
        continue;
      }
      if (dryRun) continue;
      try {
        // Replica retries are claimable immediately; don't wait out the old backoff.
        await prisma.mediaReplica.updateMany({
          where: { id: replica.id, status: 'FAILED' },
          data: { nextAttemptAt: new Date(0) },
        });
        report.uploaded += 1;
        const res = await syncReplicaRow(replica.id, { backends: map, sourcePath: filePath! });
        if (res.status !== 'ready') {
          report.uploadFailed += 1;
          if (res.status === 'failed' && report.errors.length < 20) {
            report.errors.push(`${m?.[1] ?? replica.key} ${replica.backend}: ${(res.reason ?? 'upload failed').slice(0, 160)}`);
          }
        }
      } catch (err) {
        report.uploadFailed += 1;
        if (report.errors.length < 20) report.errors.push(`${m?.[1] ?? replica.key}: ${(err as Error)?.message?.slice(0, 160) ?? 'failed'}`);
      }
    }
    report.durationMs = Date.now() - started;
    return report;
  }

  const tracks = await prisma.track.findMany({
    where: {
      coverUrl: { startsWith: '/api/v1/covers/' },
      ...(options.trackIds && options.trackIds.length > 0 ? { id: { in: options.trackIds } } : {}),
    },
    select: { id: true, coverUrl: true },
  });

  const groups = new Map<string, string[]>();
  for (const track of tracks) {
    const match = COVER_URL_RE.exec(track.coverUrl ?? '');
    if (!match) {
      report.unsupported += 1;
      continue;
    }
    const file = match[1];
    const list = groups.get(file);
    if (list) list.push(track.id);
    else groups.set(file, [track.id]);
  }
  let files = [...groups.entries()];
  report.filesScanned = files.length;
  if (options.limit && options.limit > 0) files = files.slice(0, options.limit);
  report.planned = files.length;

  type Prepared = { file: string; filePath: string; trackIds: string[]; sha256: string; sizeBytes: number; key: string };
  const prepared: Prepared[] = [];
  for (const [file, trackIds] of files) {
    const filePath = path.join(coverDir, file);
    const st = await fsp.stat(filePath).catch(() => null);
    if (!st?.isFile()) {
      report.missing += 1;
      continue;
    }
    const ext = path.extname(file).replace(/^\./, '').toLowerCase();
    const { sha256, sizeBytes } = await sha256OfSource({ filePath });
    prepared.push({ file, filePath, trackIds, sha256, sizeBytes, key: coverKey(sha256, ext) });
  }
  if (dryRun) {
    report.durationMs = Date.now() - started;
    return report;
  }

  let manifest: CoverManifest | null = null;
  let manifestFile: string | null = null;
  if (options.manifestPath) {
    manifestFile = path.resolve(options.manifestPath);
    report.manifestPath = manifestFile;
    manifest = await readManifest(manifestFile);
    manifest.generatedAt = new Date().toISOString();
  }
  // Manifest BEFORE the first upload: a crash mid-run leaves an auditable plan.
  if (manifest && manifestFile) {
    for (const p of prepared) {
      manifest.entries[p.file] = { sha256: p.sha256, sizeBytes: p.sizeBytes, key: p.key, status: 'planned', tracks: p.trackIds.length };
    }
    await writeManifest(manifestFile, manifest);
  }

  for (const p of prepared) {
    try {
      const ingested = await ingestCoverFile({ filePath: p.filePath, backends: targets });
      let allReady = true;
      for (const replicaRow of ingested.replicas) {
        const replica = await prisma.mediaReplica.findUniqueOrThrow({ where: { id: replicaRow.id } });
        if (replica.status !== 'READY') {
          report.uploaded += 1;
          const res = await syncReplicaRow(replica.id, { backends: map, sourcePath: p.filePath });
          if (res.status !== 'ready') {
            allReady = false;
            if (res.status === 'failed') {
              report.uploadFailed += 1;
              report.errors.push(`${p.file} ${replica.backend}: ${(res.reason ?? 'upload failed').slice(0, 160)}`);
            }
            continue;
          }
        } else {
          report.alreadyReady += 1;
        }
        if (options.verify) {
          const driver = map[replica.backend] ?? null;
          if (!driver) { allReady = false; report.verifyFailed += 1; continue; }
          const v = await driver.verify(replica.key, { sizeBytes: ingested.sizeBytes, sha256: ingested.sha256 });
          if (v.ok) report.verifyOk += 1;
          else {
            allReady = false;
            report.verifyFailed += 1;
            report.errors.push(`${p.file} verify ${replica.backend}: ${(v.reason ?? 'mismatch').slice(0, 160)}`);
            await markReplicaFailed(replica.id, `verify mismatch: ${v.reason ?? 'unknown'}`, new Date());
          }
        }
      }
      const linked = await prisma.track.updateMany({
        where: { id: { in: p.trackIds } },
        data: { coverMediaObjectId: ingested.objectId },
      });
      report.tracksLinked += linked.count;
      if (manifest) {
        manifest.entries[p.file] = {
          sha256: ingested.sha256, sizeBytes: ingested.sizeBytes, key: ingested.key,
          status: allReady ? 'ready' : 'partial', tracks: p.trackIds.length,
        };
        if (manifestFile) await writeManifest(manifestFile, manifest);
      }
    } catch (err) {
      report.uploadFailed += 1;
      if (report.errors.length < 20) report.errors.push(`${p.file}: ${(err as Error)?.message?.slice(0, 160) ?? 'failed'}`);
    }
  }
  report.durationMs = Date.now() - started;
  return report;
}
