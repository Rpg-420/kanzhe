import { Readable, Transform } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { prisma } from './db';
import { assertPublicUrl, UnsafeUrlError } from './lib/url-guard';
import { streamLocalFile } from './lib/media-file';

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
/** A proxy without a ceiling is a bandwidth amplifier; keep both bounded. */
const MAX_CONCURRENT_STREAMS = Math.max(1, Number(process.env.JAMIO_MAX_STREAMS ?? 64));
const MAX_STREAM_BYTES = Math.max(1, Number(process.env.JAMIO_MAX_STREAM_BYTES ?? 500 * 1024 * 1024));
/** Destroy a stalled upstream instead of holding a socket open forever. */
const IDLE_TIMEOUT_MS = 30_000;
let activeStreams = 0;

/** The file behind an `/api/v1/media/<slug>` URL, or null when the URL is remote. */
async function localFileFor(url: string, ownerSlug: string, ownerSourceUrl: string | null): Promise<string | null> {
  if (!url.startsWith(LOCAL_MEDIA_PREFIX)) return null;
  const slug = decodeURIComponent(url.slice(LOCAL_MEDIA_PREFIX.length));
  if (slug === ownerSlug) return ownerSourceUrl;
  const owner = await prisma.track.findUnique({ where: { slug }, select: { sourceUrl: true } });
  return owner?.sourceUrl ?? null;
}

function relayHeaders(upstream: Response): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': upstream.headers.get('content-type') ?? 'audio/mpeg',
    'Accept-Ranges': 'bytes',
    // Upstreams that send no cache policy make every seek a fresh origin fetch.
    'Cache-Control': upstream.headers.get('cache-control') ?? 'public, max-age=3600',
  };
  for (const name of ['content-length', 'content-range'] as const) {
    const value = upstream.headers.get(name);
    if (value) headers[name] = value;
  }
  return headers;
}

/** Count bytes and enforce an idle deadline; both errors destroy the pipeline. */
function guarded(source: Readable): { stream: Transform; stop: () => void } {
  let bytes = 0;
  let timer: NodeJS.Timeout;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => source.destroy(new Error('upstream idle timeout')), IDLE_TIMEOUT_MS);
    timer.unref?.();
  };
  const stream = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytes += chunk.length;
      if (bytes > MAX_STREAM_BYTES) {
        cb(new Error('upstream stream exceeds the size limit'));
        return;
      }
      reset();
      cb(null, chunk);
    },
  });
  reset();
  return { stream, stop: () => clearTimeout(timer) };
}

async function streamRemote(reply: FastifyReply, rawUrl: string, rangeHeader?: string) {
  if (activeStreams >= MAX_CONCURRENT_STREAMS) {
    return reply.code(503).header('retry-after', '5').send({ error: 'too many concurrent streams' });
  }
  activeStreams += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeStreams -= 1;
  };

  try {
    let current = await assertPublicUrl(rawUrl);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);
      let upstream: Response;
      try {
        upstream = await fetch(current, {
          redirect: 'manual',
          headers: rangeHeader ? { ...UPSTREAM_HEADERS, Range: rangeHeader } : UPSTREAM_HEADERS,
          signal: controller.signal,
        });
      } finally {
        // Headers are in: stop guarding, or the timeout would kill the body mid-track.
        clearTimeout(timer);
      }

      if (upstream.status >= 300 && upstream.status < 400) {
        const location = upstream.headers.get('location');
        await upstream.body?.cancel().catch(() => undefined);
        if (!location) {
          release();
          return reply.code(502).send({ error: 'redirect without a target' });
        }
        // The next hop has not been checked yet — re-guard it, never trust it.
        current = await assertPublicUrl(new URL(location, current).toString());
        continue;
      }

      const declared = Number(upstream.headers.get('content-length') ?? 0);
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
      const guard = guarded(source);
      const cleanup = () => { guard.stop(); source.destroy(); release(); };
      source.on('end', release);
      source.on('error', release);
      reply.raw.on('close', cleanup);
      return reply.code(upstream.status).headers(relayHeaders(upstream)).send(source.pipe(guard.stream));
    }
    release();
    return reply.code(502).send({ error: 'too many redirects' });
  } catch (err) {
    release();
    throw err;
  }
}

export function registerStreamRoutes(app: FastifyInstance) {
  app.get('/api/v1/stream/:trackId', async (req, reply) => {
    const { trackId } = req.params as { trackId: string };
    const { variant } = req.query as { variant?: string };
    const track = await prisma.track.findUnique({
      where: { id: trackId },
      select: { slug: true, streamUrl: true, sourceUrl: true },
    });
    if (!track) return reply.code(404).send({ error: 'not found' });

    let url = track.streamUrl;
    if (variant) {
      const row = await prisma.trackVariant.findFirst({ where: { trackId, id: variant }, select: { url: true } });
      if (!row) return reply.code(404).send({ error: 'variant not found' });
      url = row.url;
    }
    if (!url) return reply.code(404).send({ error: 'no stream' });

    if (url.startsWith(LOCAL_MEDIA_PREFIX)) {
      const file = await localFileFor(url, track.slug, track.sourceUrl);
      if (!file) return reply.code(404).send({ error: 'file missing' });
      return streamLocalFile(reply, file, req.headers.range);
    }

    try {
      return await streamRemote(reply, url, req.headers.range);
    } catch (err) {
      if (err instanceof UnsafeUrlError) return reply.code(403).send({ error: 'untrusted stream target' });
      return reply.code(502).send({ error: 'stream unavailable' });
    }
  });
}
