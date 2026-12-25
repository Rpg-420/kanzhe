/**
 * Background warmer for resolver-backed rows.
 *
 * A Spotify/YouTube/Deezer/iTunes import stores a *resolver* URL, not a file:
 * the audio only exists after yt-dlp answers (~7–15 s cold). Warming that while
 * the listener is still browsing means the tap lands on a ready file instead of
 * a spinner, which is the difference between "it works" and "this track is
 * broken" from the user's side.
 *
 * The queue is deliberately tiny and sequential: YouTube bot-checks a burst of
 * resolves, and this work is invisible, so there is no reason to be in a hurry.
 *
 * It warms the RESOLUTION (a 64 KB ranged request persists the resolved URL in
 * StreamResolution). It does not download whole files: the relay link runs at
 * ~32 KB/s, so a full track would occupy a worker for minutes.
 */
import { audioCachePath } from './audio-cache';
import fs from 'node:fs';

const MAX_ACTIVE = Number(process.env.KANZHE_WARM_CONCURRENCY ?? '') > 0
  ? Math.min(Number(process.env.KANZHE_WARM_CONCURRENCY), 4)
  : 2;
/** Give up on a warm after this long; the route has its own 75 s ceiling. */
const WARM_TIMEOUT_MS = 120_000;
/** Queue ceiling: a flood of distinct resolver URLs must not grow memory forever. */
export const MAX_WARM_QUEUE = 500;
/** Gap between two resolves, so a page of 3 rows does not look like a burst. */
const GAP_MS = 700;

/** Normalised dedupe key for a resolver path. */
export function warmKey(path: string): string {
  return path.trim().toLowerCase();
}

const queue: Array<{ path: string; key: string }> = [];
const pending = new Set<string>();
/** Keys already warmed in this process (the disk cache is the durable record). */
const done = new Set<string>();
let active = 0;

export function warmStats(): { queued: number; active: number; done: number } {
  return { queued: queue.length, active, done: done.size };
}

/** True when the cache file for this resolver path already exists. */
function looksWarm(path: string): boolean {
  const queryMatch = /[?&]q=([^&]+)/.exec(path);
  const pathMatch = /^\/api\/v1\/discover\/yt-search\/([^/?#]+)/.exec(path);
  const raw = queryMatch?.[1] ?? pathMatch?.[1];
  if (!raw) return false;
  try {
    const key = decodeURIComponent(raw).trim().toLowerCase();
    return fs.existsSync(audioCachePath(`ytq:${key}`, 'm4a'))
      || fs.existsSync(audioCachePath(`ytq:${key}`, 'mp3'));
  } catch {
    return false;
  }
}

/**
 * Ask the resolver to fetch one path soon. Safe to call repeatedly: duplicates
 * are dropped, finished paths are not retried in this process, and anything that
 * is not a resolver URL is ignored.
 */
export function enqueueWarm(path: string | null | undefined): void {
  if (!path || !path.startsWith('/api/v1/discover/')) return;
  const key = warmKey(path);
  if (pending.has(key) || done.has(key)) return;
  if (looksWarm(path)) {
    done.add(key);
    return;
  }
  if (queue.length >= MAX_WARM_QUEUE) return;
  pending.add(key);
  queue.push({ path, key });
  void pump();
}

async function pump(): Promise<void> {
  while (active < MAX_ACTIVE && queue.length > 0) {
    const item = queue.shift();
    if (!item) return;
    const { path, key } = item;
    active += 1;
    void (async () => {
      let ok = false;
      try {
        const res = await fetch(`http://127.0.0.1:${process.env.PORT ?? '4001'}${path}`, {
          // A small Range is enough: the route persists the resolution and
          // starts its own full-file warm before piping to us, so the client side
          // stays cheap and a big response never has to be read here.
          headers: { Range: 'bytes=0-65535' },
          signal: AbortSignal.timeout(WARM_TIMEOUT_MS),
        });
        await res.body?.cancel().catch(() => undefined);
        // A 429/502/503 answer is not a warm: the route resolved nothing and
        // marking it done would blacklist the path from ever being retried.
        ok = res.ok;
      } catch {
        /* a failed warm is a cache miss, nothing more */
      } finally {
        pending.delete(key);
        // Only remember successes: adding failures to `done` meant a transient network
        // blip permanently disqualified that path from ever being warmed again.
        if (ok) {
          done.add(key);
          if (done.size > 5000) {
            const first = done.values().next();
            if (!first.done) done.delete(first.value);
          }
        }
        active -= 1;
        setTimeout(() => void pump(), GAP_MS);
      }
    })();
  }
}
