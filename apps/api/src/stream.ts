import { Readable, Transform, pipeline } from 'node:stream';
import { createHash } from 'node:crypto';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from './db';
import { hotUrlForObject } from './storage/serve';
import { archiveCachedAudioForTrack } from './storage/archive';
import { assertPublicRedirect, assertPublicUrl, UnsafeUrlError } from './lib/url-guard';
import { safeFetch } from './lib/safe-fetch';
import { streamLocalFile } from './lib/media-file';
import {
  audioCachePath,
  cachedAudioContentType,
  serveCachedAudio,
  warmDirectAudioCache,
} from './audio-cache';

const streamPlayCounts = new Map<string, number>();

/** Format a clean, brand-tagged download filename without crawler prefixes like `rj-`. */
function formatDownloadBasename(artistName: string | null | undefined, title: string | null | undefined, slug: string): string {
  const clean = (s: string) => s.replace(/[/\\:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  const artist = clean(artistName ?? '');
  const trackTitle = clean(title ?? '');
  const base = artist && trackTitle
    ? `${artist} - ${trackTitle}`
    : (trackTitle || clean(slug.replace(/^(rj|nex1|mifa|tehran|mytehran|irmusic)-/i, '')));
  return `${base || 'track'} (Kanzhe.ir)`;
}

function asciiFilenameFallback(name: string): string {
  const ascii = name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]+/g, '_').replace(/_+/g, '_').trim();
  return ascii && ascii !== '_' ? ascii : 'track-Kanzhe.ir';
}

function extFromAudioUrl(rawUrl: string): string {
  try {
    const p = new URL(rawUrl).pathname.toLowerCase();
    if (p.endsWith('.m4a')) return 'm4a';
    if (p.endsWith('.flac')) return 'flac';
    if (p.endsWith('.ogg') || p.endsWith('.oga') || p.endsWith('.opus')) return 'ogg';
    if (p.endsWith('.wav')) return 'wav';
    if (p.endsWith('.aac')) return 'aac';
  } catch { /* ignore */ }
  return 'mp3';
}
function bumpStreamPlayCount(key: string): number {
  const next = (streamPlayCounts.get(key) ?? 0) + 1;
  if (streamPlayCounts.size >= 1000) {
    const oldest = streamPlayCounts.keys().next().value;
    if (oldest !== undefined) streamPlayCounts.delete(oldest);
  }
  streamPlayCounts.set(key, next);
  return next;
}

/**
 * stream — one same-origin URL per track (`/api/v1/stream/:trackId`).
 *
 * Why the server relays the bytes instead of handing the client an upstream URL:
 *   • Web Audio: a cross-origin media element without CORS headers is a tainted
 *     source, and a tainted source routed through an AudioNode outputs silence.
 *     Gapless, crossfade and the equaliser all need an untainted source.
 *   • Offline pinning: the service worker needs one cache key per track. Upstream
 *     hosts rotate their URLs; the proxy path does not.
 *   • SSRF: the stored URL is operator- or source-supplied, so every hop is
 *     re-checked by `assertPublicUrl` before the server connects to it.
 *
 * Local imports are read straight off disk; remote sources are fetched with the
 * client's `Range` forwarded and piped through untouched.
 */

const LOCAL_MEDIA_PREFIX = '/api/v1/media/';
const MAX_REDIRECTS = 3;
/** Applied to the request for headers only — a body may legitimately stream for minutes. */
const CONNECT_TIMEOUT_MS = 15_000;
const UPSTREAM_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };

/** A positive finite number from the environment, or the fallback. */
function envNumber(name: string, fallback: number): number {
  const raw = Number(process.env[name] ?? '');
  // `KANZHE_MAX_STREAMS=abc` used to make the ceiling `NaN`, and `active >= NaN`
  // is always false — the bandwidth cap silently disappeared.
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

/** A proxy without a ceiling is a bandwidth amplifier; keep every one of them bounded. */
const MAX_CONCURRENT_STREAMS = Math.max(1, Math.floor(envNumber('KANZHE_MAX_STREAMS', 64)));
const MAX_STREAMS_PER_IP = Math.max(1, Math.floor(envNumber('KANZHE_MAX_STREAMS_PER_IP', 8)));
const MAX_STREAM_BYTES = Math.floor(envNumber('KANZHE_MAX_STREAM_BYTES', 500 * 1024 * 1024));
/** Destroy a stalled upstream instead of holding a socket open forever. */
const IDLE_TIMEOUT_MS = 30_000;
let activeStreams = 0;
const perIp = new Map<string, number>();

const streamMetrics = {
  totalRequests: 0,
  cacheHits: 0,
  relayFallbacks: 0,
  errors: 0,
  ttfbSumMs: 0,
  ttfbSamples: 0,
};

function recordTtfb(startedAtMs: number): void {
  const elapsed = Math.max(0, Date.now() - startedAtMs);
  streamMetrics.ttfbSumMs += elapsed;
  streamMetrics.ttfbSamples += 1;
}

/** Live relay load and startup metrics, for the health endpoint and capacity alarms. */
export function streamStats(): {
  active: number;
  max: number;
  ips: number;
  totalRequests: number;
  cacheHits: number;
  relayFallbacks: number;
  errors: number;
  avgTtfbMs: number;
} {
  return {
    active: activeStreams,
    max: MAX_CONCURRENT_STREAMS,
    ips: perIp.size,
    totalRequests: streamMetrics.totalRequests,
    cacheHits: streamMetrics.cacheHits,
    relayFallbacks: streamMetrics.relayFallbacks,
    errors: streamMetrics.errors,
    avgTtfbMs: streamMetrics.ttfbSamples > 0
      ? Math.round(streamMetrics.ttfbSumMs / streamMetrics.ttfbSamples)
      : 0,
  };
}

/** The file behind an `/api/v1/media/<slug>` URL, or null when the URL is remote. */
async function localFileFor(url: string, ownerSlug: string, ownerSourceUrl: string | null): Promise<string | null> {
  if (!url.startsWith(LOCAL_MEDIA_PREFIX)) return null;
  let slug: string;
  try {
    slug = decodeURIComponent(url.slice(LOCAL_MEDIA_PREFIX.length));
  } catch {
    // A stored URL with a stray '%' (or a bad percent escape) threw URIError
    // outside every try/catch and answered 500 with a stack.
    return null;
  }
  if (slug === ownerSlug) return ownerSourceUrl;
  const owner = await prisma.track.findUnique({ where: { slug }, select: { sourceUrl: true } });
  return owner?.sourceUrl ?? null;
}

/**
 * Only relay a content type a media element can consume. Following the upstream
 * header verbatim meant an audio-gated ingest could still hand a browser
 * `text/html` from our own origin (an XSS/phishing surface).
 */
function safeContentType(upstream: Response): string | null {
  const raw = (upstream.headers.get('content-type') ?? '').toLowerCase();
  const type = raw.split(';')[0]?.trim() ?? '';
  if (type === '') return 'application/octet-stream';
  if (type.startsWith('audio/')) return type;
  if (type === 'application/ogg' || type === 'application/octet-stream' || type === 'binary/octet-stream') return type;
  return null; // text/html, application/json, … — not a stream
}

function relayHeaders(upstream: Response, contentType: string): Record<string, string> {
  const upstreamCc = (upstream.headers.get('cache-control') ?? '').trim();
  const unsafeCc = !upstreamCc || /\b(no-store|private|max-age=0)\b/i.test(upstreamCc);
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    // Upstreams that send no cache policy or no-store/private make every seek a fresh origin fetch.
    'Cache-Control': unsafeCc ? 'public, max-age=3600' : upstreamCc,
  };
  // `content-length` matters for progressive audio: ExoPlayer needs the segment
  // length to compute a position, and without it a podcast reported position 0
  // forever while the duration came from our own track row. The guard can still cut
  // the body on idle/error, so the promise is best-effort — but a client that never
  // learns the length never advances the timeline.
  const length = upstream.headers.get('content-length');
  if (length) headers['Content-Length'] = length;
  const range = upstream.headers.get('content-range');
  if (range) headers['content-range'] = range;
  return headers;
}

/** Count bytes and enforce an idle deadline; either condition kills the response too. */
function guarded(source: Readable, onFatal: () => void): { stream: Transform; stop: () => void } {
  let bytes = 0;
  let timer: NodeJS.Timeout;
  /** Stop our own clock first, then let the caller tear the pipeline down. */
  const fatal = () => {
    clearTimeout(timer);
    onFatal();
  };
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { fatal(); source.destroy(new Error('upstream idle timeout')); }, IDLE_TIMEOUT_MS);
    timer.unref?.();
  };
  const stream = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytes += chunk.length;
      if (bytes > MAX_STREAM_BYTES) {
        cb(new Error('upstream stream exceeds the size limit'));
        fatal();
        return;
      }
      reset();
      cb(null, chunk);
    },
  });
  reset();
  return { stream, stop: () => clearTimeout(timer) };
}

/** Parses `bytes=start-end` (either side optional) into a closed window.
 *  `total` may be unknown (a chunked upstream): then an open-ended range cannot
 *  be sliced, but a bounded one still can, and Content-Range reports `*`. */
function parseRangeWindow(header: string | undefined, total: number | null): { start: number; end: number | null } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec((header ?? '').trim());
  if (!m) return null;
  const [, a, b] = m;
  if (!a && !b) return null;
  if (!a && b) {
    if (!total) return null; // a suffix range needs the size
    const start = Math.max(0, total - Number(b));
    return { start, end: total - 1 };
  }
  const start = Number(a);
  if (!Number.isFinite(start)) return null;
  const end = b ? Number(b) : total ? total - 1 : null;
  if (end !== null && (start > end || (total !== null && start >= total))) return null;
  return { start, end: end !== null && total ? Math.min(end, total - 1) : end };
}

export interface RangeWindow {
  start: number;
  end: number | null;
}

/**
 * Slice a full-object 200 upstream into the requested Range window. The source
 * is still the upstream stream, so whatever consumes this body must also watch
 * the source for errors (see `pipeline` in `streamRemote`): destroying the
 * source makes the async generator below reject, and an unhandled `error` on
 * the derived Readable used to crash the whole process.
 */
export function sliceRangeBody(source: Readable, window: RangeWindow): Readable {
  return Readable.from((async function* () {
    const last = window.end;
    let pos = 0;
    for await (const chunk of source as AsyncIterable<Buffer>) {
      const chunkStart = pos;
      pos += chunk.length;
      const from = Math.max(0, window.start - chunkStart);
      const to = last === null ? chunk.length : Math.min(chunk.length, last - chunkStart + 1);
      if (from < to) yield chunk.subarray(from, to);
      if (last !== null && pos > last) return;
    }
  })());
}

/** Response headers for a 206 slice; Content-Range is omitted when the total is unknown. */
export function rangeSliceHeaders(window: RangeWindow, total: number | null, contentType: string): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': contentType,
    'accept-ranges': 'bytes',
  };
  if (total !== null && total > 0 && window.end !== null) {
    headers['content-range'] = `bytes ${window.start}-${window.end}/${total}`;
  }
  if (window.end !== null) headers['content-length'] = String(window.end - window.start + 1);
  return headers;
}

/** Cache key includes the resolved URL so promote/repair starts a fresh entry. */
export function streamCacheKey(trackId: string, selector: string | undefined, url: string): string {
  const urlHash = createHash('sha1').update(url).digest('hex').slice(0, 12);
  return `stream:${trackId}:${selector || 'default'}:${urlHash}`;
}

/** Pipe body through the guard so errors in either stream tear both down. */
export function guardPipeline(
  body: Readable,
  guardStream: Transform,
  onFatal: (err?: Error) => void,
): Transform {
  body.on('error', onFatal);
  // pipeline's callback can wait for the upstream source to close; tearing the
  // body down on the guard's own error guarantees the source is released too.
  guardStream.on('error', (err) => {
    body.destroy();
    onFatal(err);
  });
  return pipeline(body, guardStream, (err) => {
    if (err) onFatal(err);
  });
}

export async function streamRemote(
  reply: FastifyReply,
  rawUrl: string,
  rangeHeader: string | undefined,
  ip: string,
  /** Reports the full object size once the upstream headers arrive. */
  onMeta?: (meta: { totalBytes: number | null }) => void,
  /** Reports the target that actually served, so a warm fetch can use the same path. */
  onServed?: (info: { warmUrl: string; warmHeaders: Record<string, string> }) => void,
) {
  if (activeStreams >= MAX_CONCURRENT_STREAMS) {
    return reply.code(503).header('retry-after', '5').send({ error: 'too many concurrent streams' });
  }
  const forIp = perIp.get(ip) ?? 0;
  if (forIp >= MAX_STREAMS_PER_IP) {
    // The global cap alone let one client take all 64 slots.
    return reply.code(429).header('retry-after', '5').send({ error: 'too many concurrent streams from this address' });
  }
  activeStreams += 1;
  perIp.set(ip, forIp + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeStreams -= 1;
    const left = (perIp.get(ip) ?? 1) - 1;
    if (left <= 0) perIp.delete(ip);
    else perIp.set(ip, left);
  };

  // Some providers refuse this host by address (Audius answers 403 to Iranian
  // IPs). The EU relay can reach them, so a refused or unreachable upstream is
  // retried through it once — at the original bitrate, not downscaled.
  const relayBase = (process.env.EU_RELAY_URL ?? '').trim().replace(/\/relay\/?$/, '');
  const relaySecret = (process.env.EU_RELAY_SECRET ?? '').trim();
  const relayAvailable = Boolean(relayBase && relaySecret);
  let viaRelay = false;
  const relayUrl = (target: string) => `${relayBase}/relay?url=${encodeURIComponent(target)}`;

  try {
    let current: URL;
    try {
      current = await assertPublicUrl(rawUrl);
    } catch (err) {
      // A public hostname that this server cannot resolve (e.g. Audius behind
      // Cloudflare DNS being filtered from Iran) is exactly what the edge relay
      // exists for. assertPublicUrl already rejected non-http(s), blocked
      // localhost/.internal names and private IP literals before DNS, so only
      // the "does not resolve" case is eligible for relay. Everything else
      // stays an SSRF guard error.
      const relayable = relayAvailable
        && err instanceof UnsafeUrlError
        && err.message === 'host does not resolve';
      if (!relayable) throw err;
      current = new URL(rawUrl);
      viaRelay = true;
      streamMetrics.relayFallbacks += 1;
    }
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);
      let upstream: Response;
      try {
        const hopHeaders = rangeHeader ? { ...UPSTREAM_HEADERS, Range: rangeHeader } : UPSTREAM_HEADERS;
        upstream = await safeFetch(viaRelay ? relayUrl(current.toString()) : current, {
          redirect: 'manual',
          // Audio relay is intentionally unbounded at the shared 5 MiB HTML/API
          // budget; full tracks are streamed through here.
          maxResponseBytes: 512 * 1024 * 1024,
          headers: viaRelay ? { ...hopHeaders, 'x-relay-secret': relaySecret } : hopHeaders,
          signal: controller.signal,
        });
        if (upstream.status === 403 && !viaRelay && relayAvailable) {
          await upstream.body?.cancel().catch(() => undefined);
          viaRelay = true;
          streamMetrics.relayFallbacks += 1;
          continue;
        }
      } catch (err) {
        // An unsafe target is not a connectivity failure: retrying it through
        // the relay would still be an SSRF attempt, so surface it as 403.
        if (err instanceof UnsafeUrlError) throw err;
        if (!viaRelay && relayAvailable) {
          viaRelay = true;
          streamMetrics.relayFallbacks += 1;
          continue;
        }
        throw err;
      } finally {
        // Headers are in: stop guarding, or the timeout would kill the body mid-track.
        clearTimeout(timer);
      }

      if (upstream.status === 304) {
        await upstream.body?.cancel().catch(() => undefined);
        release();
        return reply.code(304).send();
      }

      if ([300, 301, 302, 303, 307, 308].includes(upstream.status)) {
        const location = upstream.headers.get('location');
        await upstream.body?.cancel().catch(() => undefined);
        if (!location) {
          release();
          return reply.code(502).send({ error: 'redirect without a target' });
        }
        // The next hop has not been checked yet — re-guard it, never trust it.
        current = await assertPublicRedirect(current, location);
        continue;
      }

      const contentType = safeContentType(upstream);
      if (!contentType) {
        await upstream.body?.cancel().catch(() => undefined);
        release();
        return reply.code(502).send({ error: 'upstream did not return audio' });
      }
      const declared = Number(upstream.headers.get('content-length') ?? 0);
      // The full size, not the chunk size: a Range response carries
      // `content-range: bytes 0-2047/4123456`, and only that tail is the object.
      const rangeTotal = Number((upstream.headers.get('content-range') ?? '').split('/')[1] ?? 0);
      onMeta?.({ totalBytes: rangeTotal > 0 ? rangeTotal : declared > 0 ? declared : null });
      if (declared > MAX_STREAM_BYTES) {
        await upstream.body?.cancel().catch(() => undefined);
        release();
        return reply.code(413).send({ error: 'stream exceeds the size limit' });
      }
      if (!upstream.body) {
        release();
        return reply.code(upstream.status === 200 ? 502 : upstream.status).send({ error: 'upstream sent no body' });
      }
      const source = Readable.fromWeb(upstream.body as unknown as WebReadableStream<Uint8Array>);
      // An upstream that ignores Range answers 200 with the whole object: the
      // route then streamed a 142 MB file for a 1 KB request (measured three
      // times on an Audius track, ~46 s each). Slice the window ourselves and
      // stop reading once it is served.
      const total = rangeTotal > 0 ? rangeTotal : declared > 0 ? declared : null;
      const window = rangeHeader && upstream.status === 200 ? parseRangeWindow(rangeHeader, total) : null;
      const body: Readable = window ? sliceRangeBody(source, window) : source;
      // Hand the route the target that actually served: warming the cache from
      // the stored URL alone would refetch a host that just refused us (Audius),
      // so the cache never filled for exactly the sources that need the relay.
      onServed?.({
        warmUrl: viaRelay ? relayUrl(current.toString()) : current.toString(),
        warmHeaders: viaRelay ? { ...UPSTREAM_HEADERS, 'x-relay-secret': relaySecret } : { ...UPSTREAM_HEADERS },
      });
      // Closing the HTTP response on a fatal relay error is what the guard could
      // not do before: the client (and any proxy) kept the socket open.
      let guard: { stream: Transform; stop: () => void } | null = null;
      const onFatal = () => {
        guard?.stop();
        source.destroy();
        body.destroy();
        if (!reply.raw.writableEnded) reply.raw.destroy();
        release();
      };
      guard = guarded(source, onFatal);
      source.on('end', () => { guard?.stop(); release(); });
      source.on('error', onFatal);
      guard.stream.on('error', onFatal);
      reply.raw.on('close', () => { guard?.stop(); source.destroy(); body.destroy(); release(); });
      // A derived slice body rejects when the source is destroyed; pipeline
      // forwards that error to onFatal instead of emitting an uncaught error.
      const out = guardPipeline(body, guard.stream, onFatal);
      const headers = window
        ? rangeSliceHeaders(window, total, contentType)
        : relayHeaders(upstream, contentType);
      return reply.code(window ? 206 : upstream.status).headers(headers).send(out);
    }
    release();
    return reply.code(502).send({ error: 'too many redirects' });
  } catch (err) {
    release();
    // A silent 502 made one incident undiagnosable: log the host and reason.
    let host = rawUrl;
    try { host = new URL(rawUrl).host; } catch { /* keep the raw value */ }
    console.warn(`[stream] ${host} failed${viaRelay ? ' (via relay)' : ''}:`, (err as Error)?.name, (err as Error)?.message);
    throw err;
  }
}

interface StreamTarget {
  trackId: string;
  variant?: string;
  download?: string;
  quality?: string;
}

/** Shared handler for the legacy query route and the path-based variant route. */
async function handleStream(req: FastifyRequest, reply: FastifyReply, target: StreamTarget) {
  const startedAt = Date.now();
  streamMetrics.totalRequests += 1;
  const { trackId, variant, download, quality } = target;
    const wantsDownload = download === '1';
    const track = await prisma.track.findUnique({
      where: { id: trackId },
      select: {
        slug: true, title: true, artistName: true, streamUrl: true, sourceUrl: true,
        duration: true, qualityBitrate: true, hiddenFromPublic: true, mediaObjectId: true,
      },
    });
    if (!track || track.hiddenFromPublic) return reply.code(404).send({ error: 'not found' });

    let url = track.streamUrl;
    let mediaObjectId: string | null = track.mediaObjectId;
    if (variant) {
      const row = await prisma.trackVariant.findFirst({
        where: { trackId, id: variant },
        select: { url: true, mediaObjectId: true },
      });
      if (!row) return reply.code(404).send({ error: 'variant not found' });
      url = row.url;
      mediaObjectId = row.mediaObjectId;
    } else if (quality === '128') {
      const low = await prisma.trackVariant.findFirst({
        where: { trackId, bitrate: { lte: 128 } },
        orderBy: { bitrate: 'desc' },
        select: { url: true, mediaObjectId: true },
      }) ?? await prisma.trackVariant.findFirst({
        where: { trackId },
        orderBy: { bitrate: 'asc' },
        select: { url: true, mediaObjectId: true },
      });
      if (low) {
        url = low.url;
        mediaObjectId = low.mediaObjectId;
      }
    }
    if (!url) return reply.code(404).send({ error: 'no stream' });

    const downloadBasename = wantsDownload ? formatDownloadBasename(track.artistName, track.title, track.slug) : undefined;

    // Hot bridge (Phase 2): when the track/variant has a verified Hot replica
    // and the operator switched `preferHot` on, answer a bodyless 302 to the
    // Hot/CDN URL. The audio bytes must never pass through this server (proxying
    // from Hot would double the transfer). `?download=1` stays on the origin so
    // the attachment header is preserved; the 302 is explicitly no-store so a
    // CDN or browser never caches the redirect itself.
    if (!wantsDownload) {
      const hotUrl = await hotUrlForObject(mediaObjectId);
      if (hotUrl) {
        reply.header('Cache-Control', 'no-store');
        reply.header('Vary', 'Origin');
        return reply.code(302).header('location', hotUrl).send();
      }
    }

    if (url.startsWith(LOCAL_MEDIA_PREFIX)) {
      const file = await localFileFor(url, track.slug, track.sourceUrl);
      if (!file) return reply.code(404).send({ error: 'file missing' });
      return streamLocalFile(reply, file, req.headers.range, downloadBasename);
    }

    // A resolver path is our own route, not an external target: redirecting the
    // client to it is what lets `/stream/:id` play a chart row whose audio is
    // resolved on demand. Only allow our known discover resolver routes.
    if (url.startsWith('/api/v1/discover/')) {
      if (activeStreams >= MAX_CONCURRENT_STREAMS) {
        streamMetrics.errors += 1;
        return reply.code(503).header('retry-after', '5').send({ error: 'too many concurrent streams' });
      }
      const forIp = perIp.get(req.ip) ?? 0;
      if (forIp >= MAX_STREAMS_PER_IP) {
        streamMetrics.errors += 1;
        return reply.code(429).header('retry-after', '5').send({ error: 'too many concurrent streams from this address' });
      }
      activeStreams += 1;
      perIp.set(req.ip, forIp + 1);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        activeStreams -= 1;
        const left = (perIp.get(req.ip) ?? 1) - 1;
        if (left <= 0) perIp.delete(req.ip);
        else perIp.set(req.ip, left);
      };

      let target = url;
      if (wantsDownload && downloadBasename) {
        const sep = url.includes('?') ? '&' : '?';
        target = `${url}${sep}download=1&filename=${encodeURIComponent(downloadBasename)}`;
      }
      // Proxy the resolver through this process instead of redirecting the
      // client to it. The CDN in front of the player drops query strings on
      // /api/v1/discover/*, so a 302 to a ?q=… resolver returned 400/429 for
      // every imported Spotify/YouTube row; keeping the hop server-side means
      // the public URL stays /api/v1/stream/:id with no query.
      const port = Number(process.env.PORT ?? 4001);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90_000);
      try {
        const headers: Record<string, string> = { accept: '*/*' };
        if (typeof req.headers.range === 'string') headers.range = req.headers.range;
        const upstream = await fetch(`http://127.0.0.1:${port}${target}`, { headers, signal: controller.signal });
        clearTimeout(timer);
        if (!upstream.ok && upstream.status !== 206) {
          await upstream.body?.cancel().catch(() => undefined);
          streamMetrics.errors += 1;
          release();
          return reply.code(upstream.status === 404 ? 404 : 502).send({ error: 'resolver unavailable' });
        }
        const contentType = safeContentType(upstream);
        if (!contentType || !upstream.body) {
          await upstream.body?.cancel().catch(() => undefined);
          streamMetrics.errors += 1;
          release();
          return reply.code(502).send({ error: 'resolver did not return audio' });
        }
        reply.code(upstream.status);
        reply.header('content-type', contentType);
        for (const h of ['content-length', 'content-range', 'accept-ranges', 'content-disposition']) {
          const value = upstream.headers.get(h);
          if (value) reply.header(h, value);
        }
        const source = Readable.fromWeb(upstream.body as unknown as WebReadableStream<Uint8Array>);
        let guard: { stream: Transform; stop: () => void } | null = null;
        const onFatal = () => {
          guard?.stop();
          source.destroy();
          if (!reply.raw.writableEnded) reply.raw.destroy();
          release();
        };
        guard = guarded(source, onFatal);
        source.on('end', () => { guard?.stop(); release(); });
        source.on('error', onFatal);
        guard.stream.on('error', onFatal);
        reply.raw.on('close', () => { guard?.stop(); source.destroy(); release(); });
        const out = guardPipeline(source, guard.stream, onFatal);
        recordTtfb(startedAt);
        return reply.send(out);
      } catch {
        clearTimeout(timer);
        streamMetrics.errors += 1;
        release();
        return reply.code(502).send({ error: 'resolver unavailable' });
      }
    }
    if (url.startsWith('/')) return reply.code(403).send({ error: 'untrusted stream target' });

    // A cross-origin `<a download>` is ignored by browsers, so a real save needs
    // `Content-Disposition` from this same origin.
    if (wantsDownload && downloadBasename) {
      const ext = extFromAudioUrl(url);
      const fullUtf8 = `${downloadBasename}.${ext}`;
      const fullAscii = `${asciiFilenameFallback(downloadBasename)}.${ext}`;
      reply.header('content-disposition', `attachment; filename="${fullAscii}"; filename*=UTF-8''${encodeURIComponent(fullUtf8)}`);
    }
    const cacheKey = streamCacheKey(trackId, quality || variant, url);
    if (!wantsDownload) {
      const cachedPath = audioCachePath(cacheKey, 'mp3');
      const cachedType = await cachedAudioContentType(cachedPath, 'audio/mpeg');
      if (await serveCachedAudio(cachedPath, req as unknown as { headers: Record<string, unknown> }, reply, cachedType)) {
        streamMetrics.cacheHits += 1;
        recordTtfb(startedAt);
        return reply;
      }
    }
    try {
      const served = await streamRemote(reply, url, req.headers.range, req.ip, ({ totalBytes }) => {
        // Honest quality badge: derive kbps from the bytes we actually serve and
        // the track's own duration, and only rewrite the row when the measured
        // value is materially different (imports guess 192, YouTube rows guess 128).
        if (!totalBytes || !track.duration || track.duration < 20) return;
        const kbps = Math.round((totalBytes * 8) / track.duration / 1000);
        if (kbps < 32 || kbps > 512) return;
        // Only ever RAISE the stored value. Measurement is honest either way, but a
        // label dropping (320 → 128) reads as «کیفیت کم شد» to a listener even
        // though the audio never changed; a label rising simply credits what we
        // really serve. Audio is never re-encoded here.
        if (kbps <= track.qualityBitrate + 15) return;
        console.info(`[stream] measured ${kbps}kbps for ${trackId} (was ${track.qualityBitrate})`);
        void prisma.track
          .update({ where: { id: trackId }, data: { qualityBitrate: kbps } })
          .catch(() => {});
      }, ({ warmUrl, warmHeaders }) => {
        if (wantsDownload || bumpStreamPlayCount(cacheKey) < 2) return;
        // Warm the same target that served: the stored URL alone 403s for a
        // host that needs the relay, so the cache never filled for those.
        void warmDirectAudioCache(cacheKey, warmUrl, warmHeaders, 'mp3')
          .then((cachedPath) => {
            if (cachedPath) {
              // Once the bytes exist locally, content-address them into the
              // archive so later plays are served from Hot/CDN (no-op unless
              // storage backends are configured and the track is not local).
              return archiveCachedAudioForTrack(trackId, cacheKey);
            }
            return undefined;
          })
          .catch(() => undefined);
      });
      // Serving the bytes is the only honest proof a stream works: a resolver row
      // stays unmeasured until this happens, and the flag is written here rather
      // than guessed by an import path.
      if (reply.statusCode < 400) {
        recordTtfb(startedAt);
        void prisma.track
          .update({ where: { id: trackId }, data: { hasMeasuredStream: true, lastProbedAt: new Date() } })
          .catch(() => {});
      }
      return served;
    } catch (err) {
      streamMetrics.errors += 1;
      if (err instanceof UnsafeUrlError) return reply.code(403).send({ error: 'untrusted stream target' });
      return reply.code(502).send({ error: 'stream unavailable' });
    }
}

export function registerStreamRoutes(app: FastifyInstance) {
  // No implicit HEAD: Fastify mirrors GET routes for HEAD, so every HEAD cost a
  // full upstream fetch — a free amplifier for crawlers.
  app.get('/api/v1/stream/:trackId', { exposeHeadRoute: false }, async (req, reply) => {
    const { trackId } = req.params as { trackId: string };
    const query = req.query as { variant?: string; download?: string; quality?: string };
    return handleStream(req, reply, { trackId, ...query });
  });
  // Path-based variant route: the free CDN drops query strings, so `?variant=`
  // served the default file from the edge. Variant ids never travel in a query
  // on a cacheable URL; the query form above stays for already-shipped clients.
  app.get('/api/v1/stream/:trackId/variant/:variantId', { exposeHeadRoute: false }, async (req, reply) => {
    const { trackId, variantId } = req.params as { trackId: string; variantId: string };
    const { download, quality } = req.query as { download?: string; quality?: string };
    return handleStream(req, reply, { trackId, variant: variantId, download, quality });
  });
}
