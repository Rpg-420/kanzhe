import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { safeFetch, withByteBudget } from './lib/safe-fetch';
import { prisma } from './db';
import { assertPublicRedirect, assertPublicUrl } from './lib/url-guard';
import { fallbackCoverPng } from './lib/cover-placeholder';

/**
 * Cover mirroring.
 *
 * Cover art is the one thing a self-hosted library cannot afford to outsource:
 * Audius serves artwork from whichever content node accepted the upload, and those
 * nodes disappear (one of the eight largest hosts in this catalogue answers 503).
 * A stored absolute URL therefore rots into a broken image with no way to notice.
 *
 * So every cover is fetched once, stored under `.media/covers`, and the track
 * points at `/api/v1/covers/<hash>.<ext>` on this server. The hash is content
 * based, which means re-mirroring a cover is a no-op and two tracks that share
 * artwork share the file.
 */

export const COVER_DIR = process.env.KANZHE_COVER_DIR?.trim() || path.join(process.cwd(), '.media', 'covers');
const MAX_COVER_BYTES = 4 * 1024 * 1024;
const COVER_PATH_RE = /^\/api\/v1\/covers\/([a-z0-9-]+\.(?:jpg|png|webp|gif|avif|svg))$/i;
const COVER_FILE_RE = /\.(?:jpg|png|webp|gif|avif|svg)$/i;

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  // Generated tiles for rows whose artwork host is gone (fill-missing-covers.ts).
  '.svg': 'image/svg+xml',
};

export interface MirroredCover {
  url: string;
  bytes: number;
}

/** Extensions we accept from upstream; anything else is rejected before buffering. */
const ALLOWED_COVER_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

export function coverExtensionFor(contentType: string): string | null {
  const type = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (type === 'image/png') return '.png';
  if (type === 'image/webp') return '.webp';
  if (type === 'image/gif') return '.gif';
  if (type === 'image/avif') return '.avif';
  if (type === 'image/jpeg' || type === 'image/jpg') return '.jpg';
  return null;
}

/** True when the URL already points at this server's cover store. */
export const isLocalCover = (url: string | null | undefined): boolean => Boolean(url && COVER_PATH_RE.test(url));

// Hosts this deployment cannot reach directly (blocked or no route from Iran) but
// the EU relay can: their covers go straight to the relay instead of waiting out
// a doomed direct attempt first. rjassets.com is Radio Javan's artwork CDN.
const COVER_PROXY_HOSTS = [
  '.ytimg.com', '.ggpht.com', '.scdn.co', '.spotifycdn.com', '.rjassets.com',
  // Audius content nodes and album-art CDNs are frequently unreachable from
  // Iranian egress even when the metadata API answers. The EU relay validates
  // every public destination and byte budget, so use it as a safe fallback.
  '.figment.io', '.audiusindex.org', '.staked.cloud', '.monophonic.digital',
  '.dzcdn.net', '.mzstatic.com',
];
const coverProxyCache = new Map<string, string>();

function needsCoverRelay(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return COVER_PROXY_HOSTS.some((s) => h.endsWith(s) || h === s.slice(1));
}

/**
 * Public image proxy used when the EU relay is absent or unreachable. The
 * service runs outside Iran so it can reach CDNs blocked from our egress, and
 * our own mirror still validates content-type/size and stores a local copy.
 */
export function weservCoverUrl(remoteUrl: string): string {
  const stripped = remoteUrl.replace(/^https?:\/\//i, '');
  return `https://images.weserv.nl/?url=${encodeURIComponent(stripped)}`;
}

async function fetchCoverViaWeserv(remoteUrl: string, timeoutMs: number): Promise<Response | null> {
  try {
    const res = await safeFetch(weservCoverUrl(remoteUrl), {
      maxResponseBytes: MAX_COVER_BYTES,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) KanzheCoverMirror/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return withByteBudget(res, MAX_COVER_BYTES);
  } catch {
    return null;
  }
}

async function fetchCoverViaRelay(remoteUrl: string, timeoutMs: number): Promise<Response | null> {
  const relay = process.env.EU_RELAY_URL?.trim();
  const secret = process.env.EU_RELAY_SECRET?.trim();
  if (!relay || !secret) return null;
  try {
    const res = await safeFetch(`${relay}?url=${encodeURIComponent(remoteUrl)}`, {
      maxResponseBytes: MAX_COVER_BYTES,
      headers: {
        'x-relay-secret': secret,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) KanzheCoverMirror/1.0',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return withByteBudget(res, MAX_COVER_BYTES);
  } catch {
    return null;
  }
}

/**
 * Download one remote cover into the store. Returns the local path to store in
 * the row, or null when the host does not serve an image (that row keeps its
 * remote URL so a later run can retry it).
 */
export async function mirrorCover(remoteUrl: string, timeoutMs = 20_000): Promise<MirroredCover | null> {
  let parsedInitial: URL | null = null;
  try {
    parsedInitial = new URL(remoteUrl);
  } catch {
    return null;
  }
  if (parsedInitial.protocol !== 'https:' && parsedInitial.protocol !== 'http:') return null;

  let res: Response | null = null;
  let finalUrl = parsedInitial.toString();
  const relayConfigured = Boolean(process.env.EU_RELAY_URL?.trim() && process.env.EU_RELAY_SECRET?.trim());
  if (needsCoverRelay(parsedInitial.hostname)) {
    // These hosts have no usable route from the API VPS. Prefer the EU relay
    // when configured, then fall back to the public weserv image proxy so
    // covers keep working with no EU server at all.
    if (relayConfigured) {
      res = await fetchCoverViaRelay(finalUrl, timeoutMs);
      if (!res || !res.ok) {
        await res?.body?.cancel().catch(() => undefined);
        res = null;
      }
    }
    if (!res) res = await fetchCoverViaWeserv(finalUrl, timeoutMs);
  } else {
    let current = await assertPublicUrl(remoteUrl).catch(() => null);
    if (!current) return null;
    for (let hop = 0; hop <= 3; hop += 1) {
      try {
        res = await safeFetch(current, {
          redirect: 'manual',
          maxResponseBytes: MAX_COVER_BYTES,
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) KanzheCoverMirror/1.0' },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        res = null;
        break;
      }
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!location) { res = null; break; }
        current = await assertPublicRedirect(current, location).catch(() => null);
        if (!current) { res = null; break; }
        continue;
      }
      break;
    }
    if (current) finalUrl = current.toString();
    if (!res || !res.ok) {
      await res?.body?.cancel().catch(() => undefined);
      res = relayConfigured ? await fetchCoverViaRelay(finalUrl, timeoutMs) : null;
      if (!res || !res.ok) {
        await res?.body?.cancel().catch(() => undefined);
        res = await fetchCoverViaWeserv(finalUrl, timeoutMs);
      }
    }
  }
  if (!res || !res.ok) {
    await res?.body?.cancel().catch(() => undefined);
    return null;
  }
  const contentType = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_COVER_TYPES.has(contentType)) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > MAX_COVER_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  let buffer: Buffer;
  try {
    buffer = Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_COVER_BYTES) return null;
  const ext = coverExtensionFor(contentType);
  if (!ext) return null;
  const name = `${createHash('sha1').update(buffer).digest('hex').slice(0, 32)}${ext}`;
  await mkdir(COVER_DIR, { recursive: true });
  const file = path.join(COVER_DIR, name);
  if (!existsSync(file)) {
    await writeFile(file, buffer);
    void pruneCoverStore().catch(() => undefined);
  }
  return { url: `/api/v1/covers/${name}`, bytes: buffer.byteLength };
}

/**
 * Resolve and mirror a cover image for a track/album:
 * 1. Try mirroring `rawCoverUrl` if provided.
 * 2. Otherwise (or if mirroring failed) look up artwork on Deezer and iTunes,
 *    then mirror it locally so broken/blocked external URLs never enter the DB.
 */
export async function resolveAndMirrorCover(
  rawCoverUrl: string | null | undefined,
  artist: string,
  title: string,
  timeoutMs = 6000,
): Promise<string | null> {
  if (rawCoverUrl && isLocalCover(rawCoverUrl) && existsSync(path.join(COVER_DIR, path.basename(rawCoverUrl)))) return rawCoverUrl;
  if (rawCoverUrl && /^https?:\/\//i.test(rawCoverUrl.trim())) {
    const direct = await mirrorCover(rawCoverUrl.trim(), timeoutMs).catch(() => null);
    if (direct) return direct.url;
  }
  const cleanArtist = artist.replace(/\u00A0/g, ' ').trim();
  const cleanTitle = title.replace(/\u00A0/g, ' ').replace(/\s*[-–—([]\s*(?:128|192|256|320)\s*(?:kbps)?\s*[)\]]?\s*$/i, '').trim();
  if (!cleanTitle) return null;
  const q = encodeURIComponent(`${cleanArtist} ${cleanTitle}`.trim());
  // 1. Deezer
  try {
    const res = await fetch(`https://api.deezer.com/search?q=${q}&limit=1`, { signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const json = (await res.json()) as { data?: Array<{ album?: { cover_big?: string; cover_medium?: string } }> };
      const img = json.data?.[0]?.album?.cover_big || json.data?.[0]?.album?.cover_medium;
      if (img) {
        const m = await mirrorCover(img, timeoutMs).catch(() => null);
        if (m) return m.url;
      }
    }
  } catch { /* ignore */ }
  // 2. iTunes
  try {
    const res = await fetch(`https://itunes.apple.com/search?term=${q}&entity=song&limit=1`, { signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const json = (await res.json()) as { results?: Array<{ artworkUrl100?: string }> };
      const img = json.results?.[0]?.artworkUrl100?.replace('100x100bb', '600x600bb');
      if (img) {
        const m = await mirrorCover(img, timeoutMs).catch(() => null);
        if (m) return m.url;
      }
    }
  } catch { /* ignore */ }
  return null;
}

/** How many covers are on disk, and how much they weigh. */
export function coverStoreStats(): { files: number; bytes: number } {
  try {
    const files = readdirSync(COVER_DIR).filter((f) => /\.(jpg|png|webp|gif|avif)$/i.test(f));
    let bytes = 0;
    for (const f of files) {
      try {
        bytes += statSync(path.join(COVER_DIR, f)).size;
      } catch {
        /* a file removed mid-scan */
      }
    }
    return { files: files.length, bytes };
  } catch {
    return { files: 0, bytes: 0 };
  }
}

/** Cap for the cover store; oldest files go first once it is crossed. */
function coverStoreBudgetBytes(): number {
  const raw = Number(process.env.KANZHE_COVER_STORE_MAX_MB ?? '');
  return (Number.isFinite(raw) && raw > 0 ? raw : 512) * 1024 * 1024;
}

/** Delete the oldest mirrored covers until the store is inside its byte budget. */
export async function pruneCoverStore(maxBytes = coverStoreBudgetBytes()): Promise<number> {
  try {
    const names = (await readdir(COVER_DIR)).filter((n) => COVER_FILE_RE.test(n));
    const entries = await Promise.all(
      names.map(async (name) => {
        const full = path.join(COVER_DIR, name);
        const info = await stat(full).catch(() => null);
        return info?.isFile() ? { path: full, size: info.size, at: info.mtimeMs } : null;
      }),
    );
    let total = entries.reduce((sum, e) => sum + (e?.size ?? 0), 0);
    if (total <= maxBytes) return 0;
    // Fail closed on DB failure: a disk budget never authorizes deleting durable art.
    const refs = await Promise.all([
      prisma.track.findMany({ where: { coverUrl: { startsWith: '/api/v1/covers/' } }, select: { coverUrl: true } }),
      prisma.artist.findMany({ select: { avatarUrl: true, bannerUrl: true } }),
      prisma.podcastShow.findMany({ where: { coverUrl: { startsWith: '/api/v1/covers/' } }, select: { coverUrl: true } }),
      prisma.podcastEpisode.findMany({ where: { coverUrl: { startsWith: '/api/v1/covers/' } }, select: { coverUrl: true } }),
      prisma.playlist.findMany({ where: { coverUrl: { startsWith: '/api/v1/covers/' } }, select: { coverUrl: true } }),
    ]);
    const referenced = new Set(refs.flat().flatMap((row) => Object.values(row).filter((v): v is string => typeof v === 'string')).map((url) => path.basename(url)));
    let removed = 0;
    const sorted = entries
      .filter((e): e is { path: string; size: number; at: number } => e !== null)
      .sort((a, b) => a.at - b.at);
    for (const entry of sorted) {
      if (total <= maxBytes) break;
      // A fresh mirror can be committed to the DB just after this reference snapshot.
      if (referenced.has(path.basename(entry.path)) || Date.now() - entry.at < 24 * 3600_000) continue;
      await unlink(entry.path).catch(() => undefined);
      total -= entry.size;
      removed += 1;
    }
    return removed;
  } catch {
    return 0;
  }
}

/** True when an If-None-Match header (comma-list, weak tags, `*`) matches our ETag. */
export function ifNoneMatchMatches(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const raw = Array.isArray(header) ? header.join(',') : header;
  const normalize = (tag: string) => tag.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  if (!target) return false;
  return raw.split(',').some((part) => {
    const tag = normalize(part);
    return tag === '*' || tag === target;
  });
}

/**
 * `GET /api/v1/covers/:file` — immutable, so it is cached hard.
 *
 * Only a hash-shaped name is accepted: the route serves from one directory and a
 * traversal attempt must not be able to reach the database or a media file.
 */
export async function registerCoverRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/covers/proxy', async (req, reply) => {
    const { url } = (req.query ?? {}) as { url?: string };
    const raw = typeof url === 'string' ? url.trim() : '';
    if (!raw) return reply.code(400).send({ error: 'missing url' });
    if (raw.length > 2048) return reply.code(400).send({ error: 'url too long' });
    let localPath = coverProxyCache.get(raw);
    if (!localPath) {
      const mirrored = await mirrorCover(raw, 10_000);
      if (!mirrored) return reply.code(404).send({ error: 'cover unavailable' });
      localPath = mirrored.url;
      if (coverProxyCache.size >= 1000) {
        const oldest = coverProxyCache.keys().next().value;
        if (oldest !== undefined) coverProxyCache.delete(oldest);
      }
      coverProxyCache.set(raw, localPath);
    }
    const file = localPath.split('/').pop() ?? '';
    const full = path.resolve(path.resolve(COVER_DIR), file);
    try {
      const stat = statSync(full);
      return reply
        .code(200)
        .header('Content-Type', MIME_BY_EXT[path.extname(file).toLowerCase()] ?? 'image/jpeg')
        .header('Content-Length', stat.size)
        .header('Cache-Control', 'public, max-age=31536000, immutable')
        .send(createReadStream(full));
    } catch {
      return reply.code(404).send({ error: 'not found' });
    }
  });

  app.get('/api/v1/covers/:file', async (req, reply) => {
    const { file } = req.params as { file: string };
    const match = COVER_PATH_RE.exec(`/api/v1/covers/${file}`);
    if (!match || !match[1]) return reply.code(404).send({ error: 'not found' });
    const name = match[1];
    const root = path.resolve(COVER_DIR);
    const full = path.resolve(root, name);
    if (!full.startsWith(root + path.sep)) return reply.code(404).send({ error: 'not found' });
    try {
      const stat = statSync(full);
      const etag = `"${name.slice(0, 32)}"`;
      const cacheControl = 'public, max-age=31536000, immutable';
      if (ifNoneMatchMatches(req.headers['if-none-match'], etag)) {
        return reply.code(304).header('ETag', etag).header('Cache-Control', cacheControl).send();
      }
      return reply
        .code(200)
        .header('Content-Type', MIME_BY_EXT[path.extname(name).toLowerCase()] ?? 'image/jpeg')
        .header('Content-Length', stat.size)
        .header('ETag', etag)
        .header('Cache-Control', cacheControl)
        .send(createReadStream(full));
    } catch {
      // A lost mirror file must not turn every catalogue card into a broken
      // image. Serve a valid, short-lived tile; if an operator restores or
      // re-mirrors the real file, the next refresh picks up the actual image.
      const png = fallbackCoverPng(name);
      const etag = `"fallback-${name.slice(0, 24)}"`;
      const cacheControl = 'public, max-age=300';
      if (ifNoneMatchMatches(req.headers['if-none-match'], etag)) {
        return reply.code(304).header('ETag', etag).header('Cache-Control', cacheControl).send();
      }
      return reply
        .code(200)
        .header('Content-Type', 'image/png')
        .header('Content-Length', png.length)
        .header('ETag', etag)
        .header('Cache-Control', cacheControl)
        .send(png);
    }
  });
}
