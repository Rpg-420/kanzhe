/**
 * "Which audio may this track be measured from?" — one answer, shared by every
 * ffmpeg-backed route (loudness, waveform).
 *
 * A measurement reads bytes off the filesystem or the network, so the input must
 * be something the server already trusts: a file inside the operator-configured
 * import root (the same containment rule local import uses), or a public http(s)
 * URL that passes the SSRF guard. Everything else is refused rather than handing
 * ffmpeg an arbitrary path or an internal address.
 *
 * Remote inputs are NEVER handed to ffmpeg as a hostname. A URL that passes the
 * guard can be re-resolved by ffmpeg to a different (internal) address, and
 * ffmpeg follows redirects on its own without re-checking them. Instead we fetch
 * the bytes ourselves through `safeFetch` (connect-time pinned IP, manual
 * redirects re-guarded, shared byte budget), write them to a temp file under the
 * import root, and return that local path. ffmpeg only ever opens our file.
 */
import fs, { promises as fsp } from 'node:fs';
import path from 'node:path';
import { safeFetch } from './safe-fetch';
import { assertPublicRedirect, assertPublicUrl, UnsafeUrlError } from './url-guard';

/**
 * The only directory local files are ever read from.
 *
 * `KANZHE_IMPORT_DIR` is the canonical name; `KANZHE_IMPORT_ROOT` is accepted as
 * an alias because that is the variable the Tauri shell documents (and whose own
 * comment claims both sides share one name — they did not, so a desktop operator
 * could set one and still be rejected by the server).
 */
const configuredImportDir = process.env.KANZHE_IMPORT_DIR?.trim() || process.env.KANZHE_IMPORT_ROOT?.trim() || '';
export const IMPORT_ROOT = path.resolve(configuredImportDir.length > 0 ? configuredImportDir : path.join(process.cwd(), 'imports'));

/** Redirects are followed by hand; each hop is re-guarded before we connect. */
const MAX_MEASURE_REDIRECTS = 3;
/** Downloading a whole track needs more room than the shared JSON-oriented cap. */
const MAX_MEASURE_BYTES = 512 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30_000;
/** Hold the temp file long enough for the caller to run ffmpeg, then remove it. */
const TEMP_TTL_MS = 60 * 60 * 1000;
const TEMP_PREFIX = '.measure-';

export type MeasurableInput =
  | { input: string }
  /** `not-public`: a streamUrl exists but is not a public http(s) address. */
  | { error: 'no-source' | 'not-public' | 'download-failed' };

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

/**
 * Fetch a public URL to a private temp file under IMPORT_ROOT. The returned path
 * is the only thing ffmpeg sees, so DNS rebinding and unchecked redirects at
 * dial time cannot turn a measurement into a request to the internal network.
 */
async function downloadToTempFile(first: URL): Promise<MeasurableInput> {
  let current = first;
  for (let hop = 0; hop <= MAX_MEASURE_REDIRECTS; hop += 1) {
    let res: Response;
    try {
      res = await safeFetch(current, {
        redirect: 'manual',
        maxResponseBytes: MAX_MEASURE_BYTES,
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
    } catch (err) {
      return { error: err instanceof UnsafeUrlError ? 'not-public' : 'download-failed' };
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => undefined);
      if (!location) return { error: 'download-failed' };
      try {
        current = await assertPublicRedirect(current, location);
      } catch {
        return { error: 'not-public' };
      }
      continue;
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      return { error: 'download-failed' };
    }

    let dir: string | null = null;
    try {
      await fsp.mkdir(IMPORT_ROOT, { recursive: true });
      // Use the resolved root so the temp dir cannot be planted through a
      // symlink at IMPORT_ROOT itself.
      const root = await fsp.realpath(IMPORT_ROOT);
      dir = await fsp.mkdtemp(path.join(root, TEMP_PREFIX));
      const file = path.join(dir, 'input');
      const handle = await fsp.open(file, 'wx', 0o600);
      try {
        const reader = res.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) await handle.write(value);
          }
        } finally {
          reader.releaseLock();
        }
      } finally {
        await handle.close().catch(() => undefined);
      }
      const timer = setTimeout(() => {
        void fsp.rm(dir!, { recursive: true, force: true }).catch(() => undefined);
      }, TEMP_TTL_MS);
      timer.unref?.();
      return { input: file };
    } catch {
      await res.body.cancel().catch(() => undefined);
      if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      // A response that trips the byte budget (or any I/O failure) must not
      // leave a partial file for ffmpeg to read.
      return { error: 'download-failed' };
    }
  }
  return { error: 'download-failed' };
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
    let checked: URL;
    try {
      checked = await assertPublicUrl(streamUrl);
    } catch {
      return { error: 'not-public' };
    }
    return downloadToTempFile(checked);
  }
  // `/api/v1/...` stream paths resolve to this server; ffmpeg would have to call
  // back into us, so skip them instead of guessing a hostname.
  return { error: 'no-source' };
}
