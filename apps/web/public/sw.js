/* Jamio Music service worker.
 *
 * Three caches with different lifecycles:
 *   jm-shell  — the app shell + hashed build assets (replaced on every deploy)
 *   jm-media  — pinned audio, keyed by the absolute stream URL (kept across deploys)
 *   jm-api-vN — anonymous public catalogue snapshots, so the library still
 *               renders offline (replaced on every deploy: personalised rails
 *               must never outlive the session that produced them)
 *
 * Audio requests arrive with `Range: bytes=...`; they are answered here from the
 * pinned full file so playback and seeking work with no network at all.
 */
const VERSION = 'v5';
const SHELL_CACHE = `jm-shell-${VERSION}`;
const MEDIA_CACHE = 'jm-media';
const API_CACHE = `jm-api-${VERSION}`;
const SHELL = ['/', '/icon.svg'];
/** Keep the offline library bounded; a cache with no ceiling fills the disk. */
const MAX_MEDIA_ENTRIES = 200;
/** Same ceiling for the anonymous API snapshots (search URLs pile up fast). */
const MAX_API_ENTRIES = 60;
/**
 * Anonymous snapshots go stale: a track added five minutes ago must not stay
 * missing from the offline list for a whole deploy's worth of sessions.
 */
const API_CACHE_TTL_MS = 5 * 60 * 1000;
/** Public GET endpoints whose JSON is safe and useful to keep offline — but
 * only for anonymous requests; see networkFirstApi. `/rails` is deliberately
 * NOT here: its dailyMix is personalised even for a request without an
 * Authorization header (profile cookies/device hints), so it is network-only.
 */
const CACHEABLE_API = new Set(['/api/v1/tracks', '/api/v1/playlists/discover']);

/** Store the cache time beside the response so age can be checked on a hit. */
function stamp(res) {
  const headers = new Headers(res.headers);
  headers.set('x-jm-cached-at', String(Date.now()));
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function expired(res) {
  const at = Number(res?.headers.get('x-jm-cached-at') ?? 0);
  return !at || Date.now() - at > API_CACHE_TTL_MS;
}

/** Drop expired API entries on every successful fetch, not just on a miss. */
async function sweepExpiredApi(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.map(async (key) => {
    const hit = await cache.match(key);
    if (!hit || expired(hit)) await cache.delete(key);
  }));
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(SHELL_CACHE)
      // One failed asset must not block the whole install. The worker stays
      // waiting (no automatic skipWaiting): the page asks it to take over only
      // when audio is not playing, so an update never cuts playback.
      .then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      // Pinned audio survives deploys; stale shells and API snapshots do not.
      .then((keys) => Promise.all(keys
        .filter((k) => k !== SHELL_CACHE && k !== MEDIA_CACHE && k !== API_CACHE)
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (e) => {
  const { type, url } = e.data ?? {};
  // The page asks a waiting worker to take over as soon as an update lands.
  // Cache lifecycles are untouched: this only changes which worker is active.
  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (!url) return;
  if (type === 'jm-pin') {
    e.waitUntil(pin(url));
  } else if (type === 'jm-unpin') {
    e.waitUntil(caches.open(MEDIA_CACHE).then((c) => c.delete(url)));
  }
});

/** Download the whole file once (no Range) so later range requests can slice it. */
async function trimMediaCache(cache) {
  await trimCache(cache, MAX_MEDIA_ENTRIES);
}

/** Keep a cache bounded, oldest inserted entries first (the Cache API has no LRU). */
async function trimCache(cache, max) {
  try {
    const keys = await cache.keys();
    if (keys.length <= max) return;
    for (const key of keys.slice(0, keys.length - max)) await cache.delete(key);
  } catch {
    // A failed trim must never fail the request that triggered it.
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
    if (opaque.type === 'opaque') {
      await cache.put(url, opaque);
      // Trim here too, or the 200-entry ceiling is only enforced for CORS hosts.
      await trimMediaCache(cache);
    }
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

  const m = /^bytes=(\d*)(?:-(\d*))$/.exec(range);
  if (!m || (m[1] === '' && !m[2])) return hit;
  // An opaque legacy entry has no readable body. Offline it still plays from the
  // start; online prefer the real network response.
  if (!hit.body) {
    if (navigator.onLine === false) return hit;
    return fetch(request);
  }
  const size = Number(hit.headers.get('Content-Length')) || 0;
  // A suffix range (`bytes=-N`, the last N bytes) has an empty start. Without a
  // known size we cannot resolve it, so serve the whole file instead of guessing.
  const suffix = m[1] === '';
  if (suffix && !size) return hit;
  // A suffix longer than the entity selects the whole representation (RFC 9110),
  // so clamp to 0 rather than failing the range that the old code simply served.
  const start = suffix ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const end = !suffix && m[2] ? Number(m[2]) : (size ? size - 1 : Number.MAX_SAFE_INTEGER);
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
  // `/rails` answers a personalised dailyMix for signed-in users. A shared
  // URL-keyed cache would hand one account's mix to the next, so anything
  // carrying credentials stays network-only — read and write.
  if (request.headers.get('authorization')) return fetch(request);
  const cache = await caches.open(API_CACHE);
  try {
    const res = await fetch(request);
    // Defence in depth: a response that sets a cookie carries session state
    // even with no `Authorization` header (the browser attaches cookies to a
    // same-origin fetch on its own), so it is network-only as well. The API
    // sets no cookies today; this keeps a future one from leaking into the
    // shared snapshot cache. The `Set-Cookie` header is unobservable from a
    // Response in a service worker, so the guarantee is written on the
    // request's credentials mode instead — `include` means the caller asked
    // for credentials and must not get a cached copy.
    if (res.ok && request.credentials !== 'include') {
      await cache.put(request, stamp(res.clone()));
      // The API cache is keyed by the full URL (search terms included) and had
      // no ceiling: weeks of use left hundreds of stale JSON entries on disk.
      void trimCache(cache, MAX_API_ENTRIES);
      void sweepExpiredApi(cache);
    }
    return res;
  } catch (err) {
    const hit = await cache.match(request);
    if (hit && !expired(hit)) return hit;
    // An expired snapshot is worse than no snapshot: drop it and fail through.
    if (hit) await cache.delete(request);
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
