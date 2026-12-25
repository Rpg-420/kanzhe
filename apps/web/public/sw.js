/* Radio Kanzhe service worker.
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
const VERSION = 'v9';
const pinTransfers = new Map();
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
      // Shell pages are fetched anonymously on purpose (WEB-06): a worker
      // installed while signed in must never cache account-specific markup.
      .then((c) => Promise.allSettled(SHELL.map((u) => c.add(new Request(u, { credentials: 'omit' }))))),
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
  if (type === 'jm-clear-private') {
    // Logout / account switch: drop snapshots that may carry account-specific
    // data. The shell is anonymous by construction and pinned audio stays until
    // explicitly unpinned.
    e.waitUntil(caches.delete(API_CACHE).then(() => e.ports[0]?.postMessage({ ok: true })));
    return;
  }
  if (!url) return;
  if (type === 'jm-cancel-pin') { pinTransfers.get(url)?.abort(); return; }
  if (type === 'jm-pin') {
    e.waitUntil(pin(url).then(() => e.ports[0]?.postMessage({ ok: true }), (error) => e.ports[0]?.postMessage({ ok: false, error: String(error?.message ?? 'download failed') })));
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
  const controller = new AbortController();
  pinTransfers.set(url, controller);
  try {
    const res = await fetch(url, { cache: 'reload', credentials: 'omit', signal: controller.signal });
    if (!res.ok || res.status !== 200 || !res.body) throw new Error('Incomplete audio response');
    const type = res.headers.get('content-type') || '';
    if (!/^(audio\/|video\/mp4)/i.test(type)) throw new Error('Not an audio file');
    await cache.put(url, res);
    await trimMediaCache(cache);
    if (!(await cache.match(url))) throw new Error('Audio evicted by storage limit');
  } finally { if (pinTransfers.get(url) === controller) pinTransfers.delete(url); }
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
  // Without a known entity size we cannot produce honest Content-Range /
  // Content-Length values (a suffix range, an open range, or an overshooting
  // end would all advertise bytes that do not exist). Serve the full 200 copy
  // and let the media element buffer normally.
  if (!size) return hit;
  const suffix = m[1] === '';
  // A suffix longer than the entity selects the whole representation (RFC 9110),
  // so clamp to 0 rather than failing the range that the old code simply served.
  const start = suffix ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const requestedEnd = !suffix && m[2] ? Number(m[2]) : (size ? size - 1 : Number.MAX_SAFE_INTEGER);
  const end = size ? Math.min(size - 1, requestedEnd) : requestedEnd;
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

/** Cached anonymous snapshot for a request, matched by URL (auth headers are not part of the key). */
async function cachedSnapshot(cache, request) {
  const hit = await cache.match(request);
  if (hit) return hit;
  return cache.match(new Request(request.url, { method: 'GET' }));
}

async function networkFirstApi(request) {
  const cache = await caches.open(API_CACHE);
  // `/rails` answers a personalised dailyMix for signed-in users. A shared
  // URL-keyed cache would hand one account's mix to the next, so anything
  // carrying credentials stays network-only — read and write. When the network
  // is unreachable, though, the anonymous public snapshot for the same URL is
  // still safe to read: it was stored from a credential-free response only.
  if (request.headers.get('authorization')) {
    try {
      return await fetch(request);
    } catch (err) {
      const hit = await cachedSnapshot(cache, request);
      if (hit) return hit;
      throw err;
    }
  }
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
    // Network failed (offline or API down). A stale public snapshot is better
    // than an empty screen here; the TTL still governs normal online freshness
    // and the next successful fetch sweeps old entries.
    const hit = await cachedSnapshot(cache, request);
    if (hit) return hit;
    throw err;
  }
}

/**
 * Keep the offline shell current without ever caching account-specific HTML:
 * the refresh request is anonymous (`credentials: 'omit'`) and stores only `/`.
 * Runs at most every 15 minutes per worker so a deploy's new chunks are matched
 * by a fresh shell document on the next cold offline start.
 */
let shellRefreshedAt = 0;
async function refreshShell() {
  if (Date.now() - shellRefreshedAt < 15 * 60 * 1000) return;
  shellRefreshedAt = Date.now();
  try {
    const res = await fetch(new Request('/', { credentials: 'omit' }));
    if (!res.ok) return;
    const cache = await caches.open(SHELL_CACHE);
    await cache.put('/', res);
  } catch {
    shellRefreshedAt = 0;
  }
}

async function networkFirstNavigation(request, event) {
  try {
    const res = await fetch(request);
    if (res.ok) event.waitUntil(refreshShell());
    return res;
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

  if (request.destination === 'audio') { e.respondWith(fromPinnedAudio(request, url)); return; }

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
    e.respondWith(networkFirstNavigation(request, e));
    return;
  }

  if (url.pathname.startsWith('/_next/static/') || url.pathname === '/icon.svg') {
    e.respondWith(cacheFirst(request));
  }
});
