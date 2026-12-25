/**
 * Disk hygiene for the storage pipeline:
 *   - remove stale staging temp files (`.part`, `.measure-*`) older than a TTL
 *   - report free disk so an operator/admin can warn before the disk fills
 *
 * The audio cache keeps its own size cap (`KANZHE_AUDIO_CACHE_MAX_MB`, pruned on
 * each warm-up in audio-cache.ts); this module covers the leftover temp files the
 * cache and media-input layers never clean when a process dies mid-transfer.
 */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';

const STALE_RE = /\.(part|tmp)(-[\w.-]+)?$|^\.measure-/;

export interface PruneReport {
  scannedDirs: number;
  removed: number;
  bytes: number;
}

/** Remove stale temp files directly inside each dir (no recursion). */
export async function pruneStaging(opts: { dirs: string[]; olderThanMs?: number; now?: number }): Promise<PruneReport> {
  const cutoff = (opts.now ?? Date.now()) - (opts.olderThanMs ?? 24 * 60 * 60 * 1000);
  const report: PruneReport = { scannedDirs: 0, removed: 0, bytes: 0 };
  for (const dir of opts.dirs) {
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch {
      continue;
    }
    report.scannedDirs += 1;
    for (const name of names) {
      if (!STALE_RE.test(name)) continue;
      const full = path.join(dir, name);
      const st = await fsp.stat(full).catch(() => null);
      if (!st || !st.isFile()) continue;
      if (st.mtimeMs > cutoff) continue;
      const ok = await fsp.unlink(full).then(() => true).catch(() => false);
      if (ok) {
        report.removed += 1;
        report.bytes += st.size;
      }
    }
  }
  return report;
}

export interface DiskStatus {
  dir: string;
  totalBytes: number;
  freeBytes: number;
  usedPct: number;
  low: boolean;
}

/** Free/total space for the filesystem holding `dir`; null when statfs is unavailable. */
export function diskStatus(dir: string, thresholdPct = 90): DiskStatus | null {
  try {
    const st = fs.statfsSync(dir);
    const totalBytes = Number(st.blocks) * Number(st.bsize);
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
    const usedPct = Number((((totalBytes - freeBytes) / totalBytes) * 100).toFixed(1));
    return { dir, totalBytes, freeBytes, usedPct, low: usedPct >= thresholdPct };
  } catch {
    return null;
  }
}

/** Default staging dirs: the import root (measure-* temps) and the audio cache. */
export function defaultStagingDirs(env: NodeJS.ProcessEnv = process.env, importRoot: string, tmpDir: string): string[] {
  const cache = env.KANZHE_AUDIO_CACHE?.trim() || path.join(tmpDir, 'kanzhe-audio-cache');
  return [importRoot, cache];
}
