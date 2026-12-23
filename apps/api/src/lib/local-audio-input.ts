import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { safeFetch } from './safe-fetch';
import { assertPublicRedirect } from './url-guard';

/** Materialize a remote progressive/HLS graph before ffmpeg sees it.
 * No network protocol is enabled in ffmpeg, including nested playlists and keys.
 */
export async function localizeAudioInput(url: string, fetcher = safeFetch): Promise<{ input: string; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kanzhe-audio-'));
  let files = 0, bytes = 0;
  const seen = new Map<string, Promise<string>>();
  const ancestors = new Set<string>();
  async function get(raw: string, depth: number): Promise<string> {
    if (depth > 5) throw new Error('HLS nesting limit');
    if (ancestors.has(raw)) throw new Error('cyclic HLS manifest');
    const existing = seen.get(raw);
    if (existing) return existing;
    if (++files > 600) throw new Error('HLS asset count limit');
    const task = (async () => {
      let current = new URL(raw);
      let res: Response | undefined;
      for (let hop = 0; hop <= 4; hop += 1) {
        res = await fetcher(current, { signal: AbortSignal.timeout(30_000), maxResponseBytes: 128 * 1024 * 1024 });
        if (res.status < 300 || res.status >= 400) break;
        const location = res.headers.get('location');
        await res.body?.cancel();
        if (!location || hop === 4) throw new Error('invalid audio redirect');
        current = await assertPublicRedirect(current, location);
      }
      if (!res?.ok) throw new Error('audio download failed');
      const content = Buffer.from(await res.arrayBuffer());
      bytes += content.byteLength;
      if (bytes > 256 * 1024 * 1024 || content.byteLength === 0) throw new Error('audio graph byte limit');
      const manifest = content.subarray(0, 100).toString().trimStart().startsWith('#EXTM3U');
      const filename = path.join(dir, `asset-${files}-${seen.size}${manifest ? '.m3u8' : '.bin'}`);
      // Reserve path before recursively downloading children.
      const unique = path.join(dir, `${path.basename(filename)}-${randomUUID()}`);
      if (!manifest) { await fs.writeFile(unique, content, { mode: 0o600 }); return unique; }
      ancestors.add(raw);
      const lines = content.toString('utf8').split(/\r?\n/);
      const rewritten: string[] = [];
      for (const line of lines) {
        if (line.trim() && !line.startsWith('#')) {
          rewritten.push(await get(new URL(line.trim(), current).toString(), depth + 1));
        } else if (line.includes('URI=')) {
          let next = line;
          const matches = [...line.matchAll(/URI="([^"]+)"/g)];
          if (matches.length === 0) throw new Error('unsupported HLS URI');
          for (const match of matches) {
            const local = await get(new URL(match[1], current).toString(), depth + 1);
            next = next.replace(match[0], `URI="${local}"`);
          }
          rewritten.push(next);
        } else rewritten.push(line);
      }
      ancestors.delete(raw);
      await fs.writeFile(unique, rewritten.join('\n'), { mode: 0o600 });
      return unique;
    })();
    seen.set(raw, task);
    return task;
  }
  try {
    return { input: await get(url, 0), cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
  } catch (err) { await fs.rm(dir, { recursive: true, force: true }); throw err; }
}
