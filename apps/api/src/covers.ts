import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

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

export const COVER_DIR = process.env.JAMIO_COVER_DIR?.trim() || path.join(process.cwd(), '.media', 'covers');
const MAX_COVER_BYTES = 4 * 1024 * 1024;
const COVER_PATH_RE = /^\/api\/v1\/covers\/([a-z0-9-]+\.(?:jpg|png|webp|gif|svg))$/i;

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  // Generated tiles for rows whose artwork host is gone (fill-missing-covers.ts).
  '.svg': 'image/svg+xml',
};

export interface MirroredCover {
  url: string;
  bytes: number;
}

const extFor = (contentType: string, url: string): string => {
  if (/png/i.test(contentType)) return '.png';
  if (/webp/i.test(contentType)) return '.webp';
  if (/gif/i.test(contentType)) return '.gif';
  if (/jpe?g/i.test(contentType)) return '.jpg';
  const ext = path.extname(new URL(url).pathname).toLowerCase();
  return ext === '.png' || ext === '.webp' || ext === '.gif' ? ext : '.jpg';
};

/** True when the URL already points at this server's cover store. */
export const isLocalCover = (url: string | null | undefined): boolean => Boolean(url && COVER_PATH_RE.test(url));

/**
 * Download one remote cover into the store. Returns the local path to store in
 * the row, or null when the host does not serve an image (that row keeps its
 * remote URL so a later run can retry it).
 */
export async function mirrorCover(remoteUrl: string, timeoutMs = 20_000): Promise<MirroredCover | null> {
  const res = await fetch(remoteUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) JamioCoverMirror/1.0' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  const contentType = res.headers.get('content-type') ?? '';
  if (!/^image\//i.test(contentType)) return null;
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_COVER_BYTES) return null;
  const ext = extFor(contentType, remoteUrl);
  const name = `${createHash('sha1').update(buffer).digest('hex').slice(0, 32)}${ext}`;
  await mkdir(COVER_DIR, { recursive: true });
  const file = path.join(COVER_DIR, name);
  if (!existsSync(file)) await writeFile(file, buffer);
  return { url: `/api/v1/covers/${name}`, bytes: buffer.byteLength };
}

/** How many covers are on disk, and how much they weigh. */
export function coverStoreStats(): { files: number; bytes: number } {
  try {
    const files = readdirSync(COVER_DIR).filter((f) => /\.(jpg|png|webp|gif)$/i.test(f));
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

/**
 * `GET /api/v1/covers/:file` — immutable, so it is cached hard.
 *
 * Only a hash-shaped name is accepted: the route serves from one directory and a
 * traversal attempt must not be able to reach the database or a media file.
 */
export async function registerCoverRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/covers/:file', async (req, reply) => {
    const { file } = req.params as { file: string };
    const match = COVER_PATH_RE.exec(`/api/v1/covers/${file}`);
    if (!match || !match[1]) return reply.code(404).send({ error: 'not found' });
    const name = match[1];
    const full = path.join(COVER_DIR, name);
    if (!full.startsWith(COVER_DIR)) return reply.code(404).send({ error: 'not found' });
    try {
      const stat = statSync(full);
      const etag = `"${name.slice(0, 32)}"`;
      if (req.headers['if-none-match'] === etag) return reply.code(304).send();
      return reply
        .code(200)
        .header('Content-Type', MIME_BY_EXT[path.extname(name).toLowerCase()] ?? 'image/jpeg')
        .header('Content-Length', stat.size)
        .header('ETag', etag)
        .header('Cache-Control', 'public, max-age=31536000, immutable')
        .send(createReadStream(full));
    } catch {
      return reply.code(404).send({ error: 'not found' });
    }
  });
}
