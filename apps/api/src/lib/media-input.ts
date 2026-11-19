/**
 * "Which audio may this track be measured from?" — one answer, shared by every
 * ffmpeg-backed route (loudness, waveform).
 *
 * A measurement reads bytes off the filesystem or the network, so the input must
 * be something the server already trusts: a file inside the operator-configured
 * import root (the same containment rule local import uses), or a public http(s)
 * URL that passes the SSRF guard. Everything else is refused rather than handing
 * ffmpeg an arbitrary path or an internal address.
 */
import fs from 'node:fs';
import path from 'node:path';
import { assertPublicUrl } from './url-guard';

/** The only directory local files are ever read from (JAMIO_IMPORT_DIR). */
export const IMPORT_ROOT = path.resolve(process.env.JAMIO_IMPORT_DIR ?? path.join(process.cwd(), 'imports'));

export type MeasurableInput =
  | { input: string }
  /** `not-public`: a streamUrl exists but is not a public http(s) address. */
  | { error: 'no-source' | 'not-public' };

/** True when `resolved` is the import root itself or lies inside it, after symlinks. */
export function insideImportRoot(resolved: string): boolean {
  return realPathInImportRoot(resolved) !== null;
}

/**
 * Resolve symlinks for both the root and the candidate, returning the real path
 * only when it stays under the root. A lexical prefix check alone lets a symlink
 * inside the import root point at any file on the host.
 */
export function realPathInImportRoot(resolved: string): string | null {
  try {
    const root = fs.realpathSync(IMPORT_ROOT);
    const real = fs.realpathSync(resolved);
    return real === root || real.startsWith(root + path.sep) ? real : null;
  } catch {
    return null;
  }
}

export async function resolveMeasurableInput(track: {
  sourceUrl?: string | null;
  streamUrl?: string | null;
}): Promise<MeasurableInput> {
  const sourcePath = track.sourceUrl ?? '';
  if (path.isAbsolute(sourcePath)) {
    const real = realPathInImportRoot(path.resolve(sourcePath));
    if (real && fs.existsSync(real)) return { input: real };
  }
  const streamUrl = track.streamUrl ?? '';
  if (/^https?:\/\//i.test(streamUrl)) {
    try {
      return { input: (await assertPublicUrl(streamUrl)).toString() };
    } catch {
      return { error: 'not-public' };
    }
  }
  // `/api/v1/...` stream paths resolve to this server; ffmpeg would have to call
  // back into us, so skip them instead of guessing a hostname.
  return { error: 'no-source' };
}
