import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const SECRET = process.env.EU_RELAY_SECRET || '';
const PORT = Number(process.env.PORT || 4002);

const ALLOWED_SUFFIXES = [
  // Catalogue APIs the API host cannot reach from Iran (Cloudflare 403 / no route).
  'api.audius.co',
  'audius.co',
  '.audius.co',
  '.audiuscontent.com',
  'discoveryprovider.audius.co',
  'saavn.dev',
  'api.deezer.com',
  'itunes.apple.com',
  'musicbrainz.org',
  'lrclib.net',
  'theaudiodb.com',
  '.googlevideo.com',
  'googlevideo.com',
  '.sndcdn.com',
  '.soundcloud.com',
  '.ytimg.com',
  '.ggpht.com',
  '.scdn.co',
  '.spotifycdn.com',
  '.mzstatic.com',
  '.dzcdn.net',
  '.jiosaavn.com',
  '.saavncdn.com',
];

const ytCache = new Map(); // key -> { url, headers, exp }

/**
 * The resolved-URL cache used to live only in memory, so every relay restart
 * (deploy, reboot) sent the API back to a 7–15 s yt-dlp resolve for every track.
 * Persist it next to the service and reload at boot: a warm entry answers in
 * well under a second.
 */
const CACHE_FILE = process.env.CACHE_FILE || '/var/lib/jamio-eu-relay/yt-cache.json';
let saveTimer = null;
function loadCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    const now = Date.now();
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v.url === 'string' && Number(v.exp) > now) ytCache.set(k, v);
    }
    console.log(`yt-cache: loaded ${ytCache.size} live entries`);
  } catch { /* first boot, or no cache yet */ }
}
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
      const now = Date.now();
      const out = {};
      for (const [k, v] of ytCache) if (v && v.exp > now) out[k] = v;
      fs.writeFileSync(CACHE_FILE, JSON.stringify(out));
    } catch { /* cache is best-effort */ }
  }, 1500);
  saveTimer.unref?.();
}
loadCache();

function cachePut(key, value) {
  if (ytCache.size >= 500) {
    const oldest = ytCache.keys().next().value;
    if (oldest !== undefined) ytCache.delete(oldest);
  }
  ytCache.set(key, value);
  scheduleSave();
}

function isAllowedHost(hostname) {
  const h = hostname.toLowerCase();
  return ALLOWED_SUFFIXES.some((s) => (s.startsWith('.') ? h.endsWith(s) : h === s));
}

/**
 * YouTube answers bursts with its bot-check, and one resolve is a ~7s yt-dlp
 * run. Running every request at once is what turned a warm cache into a stream
 * of 502s, so resolutions queue behind at most RESOLVE_CONCURRENCY workers and
 * retry once before failing.
 */
const RESOLVE_CONCURRENCY = Number(process.env.RESOLVE_CONCURRENCY || 2);
let resolveActive = 0;
const resolveWaiters = [];
async function withResolveSlot(fn) {
  if (resolveActive >= RESOLVE_CONCURRENCY) {
    await new Promise((resolve) => resolveWaiters.push(resolve));
  }
  resolveActive += 1;
  try {
    return await fn();
  } finally {
    resolveActive -= 1;
    const next = resolveWaiters.shift();
    if (next) next();
  }
}

async function runYtdlp(target) {
  const { stdout } = await execFileAsync(
    '/usr/local/bin/yt-dlp',
    ['--dump-json', '--no-playlist', '--no-warnings', '--js-runtimes', 'node', '-f', 'bestaudio[ext=m4a]/bestaudio', target],
    { timeout: 45_000, maxBuffer: 4 * 1024 * 1024 },
  );
  const firstLine = stdout.trim().split(/\r?\n/)[0];
  return JSON.parse(firstLine);
}

async function resolveYt(target) {
  const cached = ytCache.get(target);
  if (cached && cached.exp > Date.now()) return cached;
  let d = null;
  for (let attempt = 0; attempt < 2 && !d; attempt += 1) {
    try {
      d = await withResolveSlot(() => runYtdlp(target));
    } catch {
      if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
    }
  }
  if (!d) throw new Error('resolve failed');
  if (!d?.url) throw new Error('no url');
  const entry = {
    url: d.url,
    headers: d.http_headers && typeof d.http_headers === 'object' ? d.http_headers : {},
    exp: Date.now() + 3 * 3600 * 1000,
  };
  cachePut(target, entry);
  return entry;
}

/**
 * Stream a resolved media URL through to the caller.
 *
 * The old version passed `AbortSignal.timeout(20_000)` to fetch, which is a
 * deadline on the WHOLE body: any track that took longer than 20 seconds to
 * transfer was cut mid-file. Every cached copy built from that stream was a
 * truncated m4a (858 KB instead of ~3 MB) and every download of it died with
 * HTTP/2 PROTOCOL_ERROR. Only the wait for RESPONSE HEADERS may time out; a
 * body is bounded by an idle watchdog instead.
 */
const HEADER_TIMEOUT_MS = 25_000;
const BODY_IDLE_TIMEOUT_MS = 90_000;

async function pipeTarget(targetUrl, extraHeaders, req, res) {
  const fwdHeaders = { ...extraHeaders };
  if (typeof req.headers.range === 'string') fwdHeaders.Range = req.headers.range;
  const controller = new AbortController();
  const headerTimer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS);
  let upstream;
  try {
    upstream = await fetch(targetUrl, {
      headers: fwdHeaders,
      redirect: 'follow',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(headerTimer);
  }
  const outHeaders = {};
  // undici decompresses the body but keeps the ORIGINAL content-length header.
  // Forwarding that pair truncates every gzip response at the compressed size
  // (Apple RSS: 13778 of 113788 bytes -> "Unterminated string in JSON").
  const encoded = (upstream.headers.get('content-encoding') ?? '').toLowerCase();
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    if (h === 'content-length' && encoded) continue;
    const val = upstream.headers.get(h);
    if (val) outHeaders[h] = val;
  }
  res.writeHead(upstream.status, outHeaders);
  if (!upstream.body) {
    res.end();
    return;
  }
  const nodeStream = Readable.fromWeb(upstream.body);
  let idle = setTimeout(onIdle, BODY_IDLE_TIMEOUT_MS);
  function onIdle() {
    controller.abort();
    nodeStream.destroy(new Error('upstream idle'));
    res.end();
  }
  nodeStream.on('data', () => {
    clearTimeout(idle);
    idle = setTimeout(onIdle, BODY_IDLE_TIMEOUT_MS);
  });
  nodeStream.on('error', () => {
    clearTimeout(idle);
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  nodeStream.on('end', () => clearTimeout(idle));
  req.on('close', () => {
    clearTimeout(idle);
    controller.abort();
    nodeStream.destroy();
  });
  nodeStream.pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, node: 'jamio-eu-relay' }));
      return;
    }
    const u = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    if (!SECRET || req.headers['x-relay-secret'] !== SECRET) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }

    if (u.pathname === '/yt-stream') {
      const id = (u.searchParams.get('id') || '').replace(/[^A-Za-z0-9_-]/g, '');
      if (!id) { res.writeHead(400); res.end('missing id'); return; }
      const target = `https://www.youtube.com/watch?v=${id}`;
      let resolved = await resolveYt(target);
      try {
        await pipeTarget(resolved.url, resolved.headers, req, res);
      } catch {
        ytCache.delete(target);
        resolved = await resolveYt(target);
        await pipeTarget(resolved.url, resolved.headers, req, res);
      }
      return;
    }

    if (u.pathname === '/yt-search-stream') {
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) { res.writeHead(400); res.end('missing q'); return; }
      const target = `ytsearch1:${q} official audio`;
      const resolved = await resolveYt(target);
      await pipeTarget(resolved.url, resolved.headers, req, res);
      return;
    }

    if (u.pathname === '/relay') {
      const targetRaw = u.searchParams.get('url') || '';
      let target;
      try { target = new URL(targetRaw); } catch { res.writeHead(400); res.end('invalid url'); return; }
      if ((target.protocol !== 'https:' && target.protocol !== 'http:') || !isAllowedHost(target.hostname)) {
        res.writeHead(403);
        res.end('disallowed host');
        return;
      }
      const hdrs = typeof req.headers['user-agent'] === 'string' ? { 'User-Agent': req.headers['user-agent'] } : {};
      await pipeTarget(target.toString(), hdrs, req, res);
      return;
    }

    res.writeHead(404);
    res.end('not found');
  } catch {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`jamio-eu-relay listening on 127.0.0.1:${PORT}`);
});
