import http from 'node:http';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const SECRET = process.env.EU_RELAY_SECRET || '';
const PORT = Number(process.env.PORT || 4002);

const ALLOWED_SUFFIXES = [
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

function cachePut(key, value) {
  if (ytCache.size >= 500) {
    const oldest = ytCache.keys().next().value;
    if (oldest !== undefined) ytCache.delete(oldest);
  }
  ytCache.set(key, value);
}

function isAllowedHost(hostname) {
  const h = hostname.toLowerCase();
  return ALLOWED_SUFFIXES.some((s) => (s.startsWith('.') ? h.endsWith(s) : h === s));
}

async function resolveYt(target) {
  const cached = ytCache.get(target);
  if (cached && cached.exp > Date.now()) return cached;
  const { stdout } = await execFileAsync(
    '/usr/local/bin/yt-dlp',
    ['--dump-json', '--no-playlist', '--no-warnings', '--js-runtimes', 'node', '-f', 'bestaudio[ext=m4a]/bestaudio', target],
    { timeout: 25_000, maxBuffer: 4 * 1024 * 1024 },
  );
  const firstLine = stdout.trim().split(/\r?\n/)[0];
  const d = JSON.parse(firstLine);
  if (!d?.url) throw new Error('no url');
  const entry = {
    url: d.url,
    headers: d.http_headers && typeof d.http_headers === 'object' ? d.http_headers : {},
    exp: Date.now() + 3 * 3600 * 1000,
  };
  cachePut(target, entry);
  return entry;
}

async function pipeTarget(targetUrl, extraHeaders, req, res) {
  const fwdHeaders = { ...extraHeaders };
  if (typeof req.headers.range === 'string') fwdHeaders.Range = req.headers.range;
  const upstream = await fetch(targetUrl, {
    headers: fwdHeaders,
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
  });
  const outHeaders = {};
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const val = upstream.headers.get(h);
    if (val) outHeaders[h] = val;
  }
  res.writeHead(upstream.status, outHeaders);
  if (!upstream.body) {
    res.end();
    return;
  }
  const nodeStream = Readable.fromWeb(upstream.body);
  nodeStream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.on('close', () => {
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
