/* Jamio Music service worker.
 *
 * Three caches with different lifecycles:
 *   jm-shell  — the app shell + hashed build assets (replaced on every deploy)
 *   jm-media  — pinned audio, keyed by the absolute stream URL (kept across deploys)
 *   jm-api    — public catalogue snapshots, so the library still renders offline
 *
 * Audio requests arrive with `Range: bytes=...`; they are answered here from the
 * pinned full file so playback and seeking work with no network at all.
 */
const VERSION = 'v3';
const SHELL_CACHE = `jm-shell-${VERSION}`;
const MEDIA_CACHE = 'jm-media';
const API_CACHE = 'jm-api';
const SHELL = ['/', '/icon.svg'];
/** Keep the offline library bounded; a cache with no ceiling fills the disk. */
const MAX_MEDIA_ENTRIES = 200;
/** Public GET endpoints whose JSON is safe and useful to keep offline. */
const CACHEABLE_API = new Set(['/api/v1/tracks', '/api/v1/rails', '/api/v1/playlists/discover']);

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(SHELL_CACHE)
      // One failed asset must not block the whole install.
      .then((c) => Promise.allSettled(SHELL.map((u) => c.add(u))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      // Pinned audio and API snapshots survive deploys; stale shells do not.
      .then((keys) => Promise.all(keys
        .filter((k) => k !== SHELL_CACHE && k !== MEDIA_CACHE && k !== API_CACHE)
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (e) => {
  const { type, url } = e.data ?? {};
  if (!url) return;
  if (type === 'jm-pin') {
    e.waitUntil(pin(url));
  } else if (type === 'jm-unpin') {
    e.waitUntil(caches.open(MEDIA_CACHE).then((c) => c.delete(url)));
  }
});

/** Download the whole file once (no Range) so later range requests can slice it. */
async function trimMediaCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_MEDIA_ENTRIES) return;
  // Cache API has no LRU; drop the oldest inserted entries first.
  for (const key of keys.slice(0, keys.length - MAX_MEDIA_ENTRIES)) {
    await cache.delete(key);
  }
}

async function pin(url) {
  const cache = await caches.open(MEDIA_CACHE);
  if (await cache.match(url)) return;
  try {
    const res = await fetch(url, { cache: 'reload' });
    if (res.ok && res.status === 200) {
      await cache.put(url, res.clone());
      await trimMediaCache(cache);
      return;
    }
  } catch {
    // Hosts without CORS still deserve an offline copy — fall through to no-cors.
  }
  try {
    // Opaque response: playable offline from the start, but not seekable (no
    // headers or body access), so only used when the host forbids CORS.
    const opaque = await fetch(url, { mode: 'no-cors', cache: 'reload' });
    if (opaque.type === 'opaque') await cache.put(url, opaque);
  } catch {
    // Offline or unreachable — the button can be pressed again later.
  }
}

/** Answer a possibly-ranged media request from the pinned full copy. */
async function fromPinnedAudio(request, url) {
  let hit;
  try {
    hit = await caches.open(MEDIA_CACHE).then((c) => c.match(url.href));
  } catch {
    hit = undefined;
  }
  if (!hit) return fetch(request);
  const range = request.headers.get('range');
  if (!range) return hit;

  const m = /bytes=(\d+)-(\d*)/.exec(range);
  if (!m) return hit;
  // An opaque legacy entry has no readable body. Offline it still plays from the
  // start; online prefer the real network response.
  if (!hit.body) {
    if (navigator.onLine === false) return hit;
    return fetch(request);
  }
  const size = Number(hit.headers.get('Content-Length')) || 0;
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : (size ? size - 1 : Number.MAX_SAFE_INTEGER);
  if (!Number.isFinite(start) || start < 0 || (size && start >= size) || end < start) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  // Slice the stream instead of buffering the whole track in memory: a pinned
  // 100 MB file used to be copied into an ArrayBuffer for every seek.
  const reader = hit.body.getReader();
  let offset = 0;
  const body = new ReadableStream({
    async start(controller) {
      try {
        while (offset <= end) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.length === 0) continue;
          const chunkStart = offset;
          offset += value.length;
          if (offset - 1 < start) continue;
          const from = Math.max(0, start - chunkStart);
          const to = Math.min(value.length, end - chunkStart + 1);
          if (to > from) controller.enqueue(value.slice(from, to));
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      } finally {
        reader.cancel().catch(() => {});
      }
    },
    cancel() { reader.cancel().catch(() => {}); },
  });
  return new Response(body, {
    status: 206,
    headers: {
      'Content-Type': hit.headers.get('Content-Type') || 'audio/mpeg',
      'Content-Range': `bytes ${start}-${end === Number.MAX_SAFE_INTEGER ? '*' : end}/${size || '*'}`,
      'Accept-Ranges': 'bytes',
      ...(end !== Number.MAX_SAFE_INTEGER && size ? { 'Content-Length': String(end - start + 1) } : {}),
    },
  });
}

async function networkFirstApi(request) {
  const cache = await caches.open(API_CACHE);
  try {
    const res = await fetch(request);
    if (res.ok) await cache.put(request, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(request);
    if (hit) return hit;
    throw err;
  }
}

async function networkFirstNavigation(request) {
  try {
    return await fetch(request);
  } catch {
    const shell = await caches.open(SHELL_CACHE).then((c) => c.match('/'));
    return shell ?? Response.error();
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) await cache.put(request, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.pathname.startsWith('/api/v1/media/') || url.pathname.startsWith('/api/v1/stream/')) {
    e.respondWith(fromPinnedAudio(request, url));
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    // Everything else stays network-only: real data, no stale auth or profiles.
    if (CACHEABLE_API.has(url.pathname)) e.respondWith(networkFirstApi(request));
    return;
  }

  if (request.mode === 'navigate') {
    e.respondWith(networkFirstNavigation(request));
    return;
  }

  if (url.pathname.startsWith('/_next/static/') || url.pathname === '/icon.svg') {
    e.respondWith(cacheFirst(request));
  }
});
