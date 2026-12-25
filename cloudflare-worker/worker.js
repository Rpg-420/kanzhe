/* global Response, Headers, URL, URLSearchParams, fetch, AbortController, setTimeout, clearTimeout */
/**
 * Kanzhe edge proxy (Cloudflare Worker) — replaces the EU relay server.
 *
 * Same protocol as deploy/eu-relay/server.mjs:
 *   GET /health
 *   GET /relay?url=<allowlisted upstream>   (Range + stream passthrough)
 *   GET /yt-stream?id=<videoId>            (YouTube audio via Piped)
 *   GET /yt-search-stream?q=<query>        (YouTube search+stream via Piped)
 *
 * All non-health endpoints require `x-relay-secret: <RELAY_SECRET>`.
 * The server sets EU_RELAY_URL=https://<worker>/relay and EU_RELAY_SECRET to
 * the same secret, so existing callers keep working with no code change.
 */

const ALLOWED_SUFFIXES = [
  'api.audius.co',
  'audius.co',
  '.audius.co',
  '.audiuscontent.com',
  '.figment.io',
  '.audiusindex.org',
  '.staked.cloud',
  '.monophonic.digital',
  '.open-audio-validator.com',
  '.theblueprint.xyz',
  'discoveryprovider.audius.co',
  'saavn.dev',
  'api.deezer.com',
  'play.radiojavan.com',
  'api.radiojavan.com',
  'itunes.apple.com',
  'musicbrainz.org',
  'lrclib.net',
  'open.spotify.com',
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

const PIPED_INSTANCES = [
  'https://api.piped.private.coffee',
  'https://pipedapi.ducks.party',
];

const HEADER_TIMEOUT_MS = 25_000;
const PIPED_TIMEOUT_MS = 12_000;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) KanzheEdgeProxy/1.0';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function isAllowedRelayHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return ALLOWED_SUFFIXES.some((s) => (s.startsWith('.') ? h.endsWith(s) : h === s));
}

/** Piped media URLs live on third-party CDNs; only block obvious local targets. */
function isSafePublicHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false;
  if (h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return false;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }
  return true;
}

function parseUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  return u;
}

/** Fetch with a headers-only timeout and redirects re-validated at every hop. */
async function fetchGuarded(rawUrl, init, allowedHost, redirectAllowedHost = allowedHost) {
  let current = parseUrl(rawUrl);
  if (!current || !allowedHost(current.hostname)) return null;
  for (let hop = 0; hop <= 4; hop += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), HEADER_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(current.toString(), { ...init, redirect: 'manual', signal: ctrl.signal });
    } catch {
      clearTimeout(timer);
      return null;
    }
    clearTimeout(timer);
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) await res.body?.cancel().catch(() => undefined);
      const next = loc ? parseUrl(new URL(loc, current).toString()) : null;
      if (!next || !redirectAllowedHost(next.hostname)) return null;
      current = next;
      continue;
    }
    return res;
  }
  return null;
}

function buildProxyResponse(upstream, overrideContentType) {
  const headers = new Headers();
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-encoding', 'cache-control']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (overrideContentType) headers.set('content-type', overrideContentType);
  headers.set('x-kanzhe-edge', 'proxy');
  return new Response(upstream.body, { status: upstream.status, headers });
}

function pickPipedStream(data) {
  const audio = (data?.audioStreams ?? []).filter((s) =>
    typeof s?.url === 'string' && s.url && /^audio\//i.test(s.mimeType || '') && !/mpegurl/i.test(s.mimeType || ''));
  if (audio.length > 0) {
    const rank = (s) => (s.mimeType === 'audio/mp4' ? 2 : 1) * 10000 + (Number(s.bitrate) || 0);
    return audio.sort((a, b) => rank(b) - rank(a))[0];
  }
  const videos = (data?.videoStreams ?? []).filter((s) =>
    typeof s?.url === 'string' && s.url
    && /^video\/mp4$/i.test(s.mimeType || '')
    && s.videoOnly === false
    && s.quality !== 'LBRY');
  const qualityRank = (q) => {
    const order = ['360p', '480p', '240p', '144p', '720p', '1080p'];
    const i = order.indexOf(String(q));
    return i === -1 ? order.length : i;
  };
  videos.sort((a, b) => qualityRank(a.quality) - qualityRank(b.quality));
  return videos[0] ?? null;
}

async function pipedStreamForId(id, range, headers, preferredBase) {
  const bases = preferredBase
    ? [preferredBase, ...PIPED_INSTANCES.filter((b) => b !== preferredBase)]
    : PIPED_INSTANCES;
  for (const base of bases) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), PIPED_TIMEOUT_MS);
      const metaRes = await fetch(`${base}/streams/${encodeURIComponent(id)}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!metaRes.ok) continue;
      const data = await metaRes.json();
      const pick = pickPipedStream(data);
      if (!pick?.url) continue;
      const target = parseUrl(pick.url);
      if (!target || !isSafePublicHost(target.hostname)) continue;
      const upstream = await fetchGuarded(pick.url, {
        method: 'GET',
        headers: { ...headers, 'User-Agent': USER_AGENT },
      }, isSafePublicHost);
      if (!upstream) continue;
      if (upstream.status === 200 || upstream.status === 206 || upstream.status === 416) {
        const mime = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        const override = mime === 'video/mp4' ? 'audio/mp4' : (mime.startsWith('audio/') ? null : 'audio/mp4');
        return buildProxyResponse(upstream, override);
      }
      await upstream.body?.cancel().catch(() => undefined);
    } catch {
      /* try the next Piped instance */
    }
  }
  return null;
}

async function ytSearchStream(query, range, headers) {
  for (const base of PIPED_INSTANCES) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), PIPED_TIMEOUT_MS);
      const res = await fetch(`${base}/search?q=${encodeURIComponent(`${query} official audio`)}&filter=music_songs`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = await res.json();
      const items = Array.isArray(data?.items) ? data.items : [];
      const ids = [];
      for (const item of items) {
        const m = /[?&]v=([A-Za-z0-9_-]{6,})/.exec(String(item?.url || ''));
        if (m && item?.type === 'stream' && !ids.includes(m[1])) ids.push(m[1]);
        if (ids.length >= 3) break;
      }
      for (const id of ids) {
        const stream = await pipedStreamForId(id, range, headers, base);
        if (stream) return stream;
      }
    } catch {
      /* next instance */
    }
  }
  return null;
}

function isAudiusHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h.includes('audius');
}

/** Durable Object pinned to a US PoP so Audius (which blocks FRA worker egress) is reachable. */
export class RelayDo {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  /**
   * Alarm invocations run without a visitor request, so the subrequest leaves
   * Cloudflare with location US/DFW instead of the visitor's IR country.
   * Audius and other Cloudflare-fronted providers that geo-block Iran therefore
   * answer normally here. Results are stored in DO storage for the requesting
   * Worker invocation to pick up.
   */
  async alarm() {
    const pending = (await this.state.storage.get('pending')) || [];
    const batch = pending.slice(0, 6);
    const rest = pending.slice(6);
    for (const task of batch) {
      try {
        if (task.kind === 'stream') {
          let url = null;
          let status = 0;
          let head = '';
          const r = await fetch(`https://api.audius.co/v1/tracks/${encodeURIComponent(task.id)}/stream?no_redirect=true&app_name=KanzheRadio`, {
            headers: { 'User-Agent': USER_AGENT },
          });
          status = r.status;
          const txt = await r.text();
          head = txt.slice(0, 120);
          if (r.ok) {
            try {
              const j = JSON.parse(txt);
              url = j?.data?.url || j?.data?.stream?.url || (typeof j?.data === 'string' ? j.data : null) || null;
            } catch { /* try metadata fallback */ }
          }
          if (!url) {
            const r2 = await fetch(`https://api.audius.co/v1/tracks/${encodeURIComponent(task.id)}?app_name=KanzheRadio`, {
              headers: { 'User-Agent': USER_AGENT },
            });
            status = r2.status;
            const t2 = await r2.text();
            head = t2.slice(0, 120);
            if (r2.ok) {
              try { url = JSON.parse(t2)?.data?.stream?.url || null; } catch { /* ignore */ }
            }
          }
          if (url) {
            const u = new URL(url);
            // Signature is host-independent; v.monophonic.digital is reachable
            // both from Iran and from Cloudflare and redirects to signed R2.
            u.hostname = 'v.monophonic.digital';
            await this.state.storage.put(`audius:sig:${task.id}`, { url: u.toString(), at: Date.now() });
          } else {
            await this.state.storage.put(`audius:err:${task.id}`, { at: Date.now(), status, head });
          }
        } else if (task.kind === 'json') {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 15_000);
          const headers = { 'User-Agent': USER_AGENT };
          if (task.accept) headers.Accept = task.accept;
          const r = await fetch(task.url, { headers, signal: ctrl.signal });
          clearTimeout(timer);
          const text = await r.text();
          const ct = r.headers.get('content-type') || 'application/json';
          const body = text.length > 1_400_000 ? text.slice(0, 1_400_000) : text;
          await this.state.storage.put(`audius:json:${task.url}`, { at: Date.now(), status: r.status, ct, text: body });
        }
      } catch (err) {
        if (task.kind === 'stream') {
          await this.state.storage.put(`audius:err:${task.id}`, { at: Date.now(), error: String(err?.name || err) }).catch(() => undefined);
        } else {
          await this.state.storage.put(`audius:json:${task.url}`, { at: Date.now(), status: 599, ct: 'text/plain', text: `alarm error: ${String(err?.name || err)}` }).catch(() => undefined);
        }
      }
    }
    if (rest.length > 0) {
      await this.state.storage.put('pending', rest);
      await this.state.storage.setAlarm(Date.now() + 50);
    } else {
      await this.state.storage.delete('pending');
    }
  }

  async fetch(request) {
    const u = new URL(request.url);
    if (u.pathname === '/request' && request.method === 'POST') {
      const task = await request.json();
      const pending = (await this.state.storage.get('pending')) || [];
      const dup = pending.some((t) => t.kind === task.kind
        && t.id === task.id && t.url === task.url);
      if (!dup) {
        pending.push(task);
        await this.state.storage.put('pending', pending);
      }
      await this.state.storage.setAlarm(Date.now() + 25);
      return json({ ok: true });
    }
    if (u.pathname === '/get') {
      const kind = u.searchParams.get('kind');
      const id = u.searchParams.get('id') || '';
      const target = u.searchParams.get('url') || '';
      if (kind === 'stream') {
        const sig = await this.state.storage.get(`audius:sig:${id}`);
        if (sig) return json({ found: true, ...sig });
        const err = await this.state.storage.get(`audius:err:${id}`);
        if (err && Date.now() - (err.at || 0) < 8000) return json({ found: false, error: err });
        return json({ found: false });
      }
      const val = await this.state.storage.get(`audius:json:${target}`);
      return json(val ?? null);
    }
    return new Response('not found', { status: 404 });
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function doGet(stub, params) {
  const r = await stub.fetch(`https://relay-do/get?${new URLSearchParams(params).toString()}`);
  try { return await r.json(); } catch { return null; }
}

async function doRequest(stub, task) {
  await stub.fetch('https://relay-do/request', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(task),
  });
}

async function relayAudiusStream(env, request, id, range) {
  if (!id) return null;
  const stub = env.RELAY_DO.get(env.RELAY_DO.idFromName('audius-v1'), { locationHint: 'wnam' });
  let sig = await doGet(stub, { kind: 'stream', id });
  if (sig && sig.found && Date.now() - (sig.at || 0) > 25 * 60 * 1000) sig = null;
  if (!sig || !sig.found) {
    const err = await doGet(stub, { kind: 'stream', id });
    if (err && err.error && Date.now() - (err.error.at || 0) < 5000) { /* recent failure */ }
    await doRequest(stub, { kind: 'stream', id });
    const deadline = Date.now() + 5500;
    for (let i = 0; i < 22 && Date.now() < deadline; i += 1) {
      await sleep(250);
      const got = await doGet(stub, { kind: 'stream', id });
      if (got && got.found) { sig = got; break; }
    }
  }
  if (!sig || !sig.found || !sig.url) return null;
  const headers = { 'User-Agent': USER_AGENT };
  if (range) headers.Range = range;
  const up = await fetchGuarded(sig.url, {
    method: request.method,
    headers,
  }, isSafePublicHost, isSafePublicHost);
  if (!up) return null;
  if (!(up.status === 200 || up.status === 206 || up.status === 416)) {
    await up.body?.cancel().catch(() => undefined);
    return null;
  }
  return buildProxyResponse(up, undefined);
}

async function relayAudiusJson(env, target) {
  const stub = env.RELAY_DO.get(env.RELAY_DO.idFromName('audius-v1'), { locationHint: 'wnam' });
  const urlKey = target.toString();
  let val = await doGet(stub, { kind: 'json', url: urlKey });
  if (!val || val.status === 599 || Date.now() - (val.at || 0) > 60_000) {
    await doRequest(stub, { kind: 'json', url: urlKey });
    const deadline = Date.now() + 7000;
    val = null;
    for (let i = 0; i < 26 && Date.now() < deadline; i += 1) {
      await sleep(250);
      const got = await doGet(stub, { kind: 'json', url: urlKey });
      if (got && got.status !== undefined) { val = got; break; }
    }
  }
  if (!val || val.status === undefined) return null;
  const headers = { 'content-type': val.ct || 'application/json' };
  return new Response(val.text, { status: val.status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health' || url.pathname === '/relay/health') {
      return json({ ok: true, node: 'kanzhe-edge-proxy' });
    }
    const secret = env?.RELAY_SECRET || '';
    if (!secret || request.headers.get('x-relay-secret') !== secret) {
      return new Response('forbidden', { status: 403 });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('method not allowed', { status: 405 });
    }
    const range = request.headers.get('range') || undefined;
    const forwardHeaders = {};
    if (range) forwardHeaders.Range = range;
    const ua = request.headers.get('user-agent');
    if (ua) forwardHeaders['User-Agent'] = ua;

    if (url.pathname === '/relay') {
      const target = parseUrl(url.searchParams.get('url') || '');
      if (!target) return new Response('invalid url', { status: 400 });
      if (!isAllowedRelayHost(target.hostname)) return new Response('disallowed host', { status: 403 });
      if (env?.RELAY_DO && (isAudiusHost(target.hostname) || target.hostname === 'play.radiojavan.com' || target.hostname === 'api.radiojavan.com')) {
        if (/\/tracks\/[A-Za-z0-9_-]+\/stream\/?$/.test(target.pathname)) {
          const m = /\/tracks\/([A-Za-z0-9_-]+)\/stream\/?$/.exec(target.pathname);
          const id = m ? m[1] : '';
          const doRes = await relayAudiusStream(env, request, id, range);
          if (!doRes) return new Response('audius resolve failed', { status: 503 });
          return doRes;
        }
        const doRes = await relayAudiusJson(env, target);
        if (!doRes) return new Response('audius metadata failed', { status: 502 });
        return doRes;
      }
      const upstream = await fetchGuarded(target.toString(), {
        method: request.method,
        headers: { ...forwardHeaders, 'User-Agent': forwardHeaders['User-Agent'] || USER_AGENT },
      }, isAllowedRelayHost, isSafePublicHost);
      if (!upstream) return new Response('upstream failed', { status: 502 });
      return buildProxyResponse(upstream, undefined);
    }

    if (url.pathname === '/yt-stream') {
      const id = (url.searchParams.get('id') || '').replace(/[^A-Za-z0-9_-]/g, '');
      if (!id) return new Response('missing id', { status: 400 });
      const proxied = await pipedStreamForId(id, range, forwardHeaders, null);
      return proxied || new Response('yt resolve failed', { status: 502 });
    }

    if (url.pathname === '/yt-search-stream') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return new Response('missing q', { status: 400 });
      const proxied = await ytSearchStream(q, range, forwardHeaders);
      return proxied || new Response('yt search failed', { status: 502 });
    }

    return new Response('not found', { status: 404 });
  },
};
