import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import type { FastifyReply } from 'fastify';
import { realPathInImportRoot } from './media-input';

/**
 * Local media serving — the byte-range maths shared by the direct media route
 * and the stream proxy, so a seek behaves identically whichever one the client
 * used.
 */

/** One satisfiable range, or the reason there isn't one. */
export type RangePlan =
  | { mode: 'full' }
  | { mode: 'partial'; start: number; end: number }
  | { mode: 'unsatisfiable' };

/**
 * A response without a `Content-Length` would force the client to download the
 * rest of the file before it can answer a seek, and one malformed `Range` header
 * would then pull a whole album into the socket. Chunks are capped instead.
 */
const MAX_CHUNK_BYTES = 1_000_000;

/**
 * The container a local import actually is. Hard-coding `audio/mpeg` mislabelled
 * every `.flac`/`.ogg`/`.m4a` on disk — browsers sniff for playback, but the
 * header should still tell the truth (and a `Content-Type` is what a downloader
 * saves the extension from).
 */
const MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.weba': 'audio/webm',
};

function mimeFor(file: string): string {
  return MIME_BY_EXT[extname(file).toLowerCase()] ?? 'audio/mpeg';
}

export function planByteRange(header: string | undefined, size: number): RangePlan {
  const first = (header ?? '').split(',')[0]?.trim();
  const match = first ? /^bytes=(\d*)-(\d*)$/.exec(first) : null;
  // No (or unparsable) Range means the whole entity — including a 0-byte file,
  // which used to answer 416 even though nothing was asked for.
  if (!match) return { mode: 'full' };
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return { mode: 'full' };
  if (size <= 0) return { mode: 'unsatisfiable' };
  // `bytes=-N` asks for the last N bytes (what a player does to read an ID3 tag).
  if (!rawStart) {
    const suffix = Math.min(Number(rawEnd), size);
    return suffix > 0 ? { mode: 'partial', start: size - suffix, end: size - 1 } : { mode: 'unsatisfiable' };
  }
  const start = Number(rawStart);
  if (!Number.isFinite(start) || start >= size) return { mode: 'unsatisfiable' };
  const end = rawEnd ? Math.min(Number(rawEnd), size - 1) : Math.min(start + MAX_CHUNK_BYTES - 1, size - 1);
  // RFC 9110: a range whose last-byte-pos is smaller than its first-byte-pos is
  // invalid. Answering with the rest of the file would let a one-line header
  // request gigabytes; 416 is the honest reply.
  if (!Number.isFinite(end) || end < start) return { mode: 'unsatisfiable' };
  return { mode: 'partial', start, end };
}

/**
 * Stream a file on disk with Range support; 404 when it is gone, 416 when the
 * range is not. Passing `downloadAs` adds `Content-Disposition: attachment` so a
 * cross-origin link (where browsers ignore the `download` attribute) still saves.
 */
export function streamLocalFile(reply: FastifyReply, file: string, rangeHeader?: string, downloadAs?: string) {
  if (!file) return reply.code(404).send({ error: 'file missing' });
  const safeFile = realPathInImportRoot(file);
  if (!safeFile || !existsSync(safeFile)) return reply.code(404).send({ error: 'file missing' });
  const size = statSync(safeFile).size;
  const contentType = mimeFor(safeFile);
  const plan = planByteRange(rangeHeader, size);
  const safeName = downloadAs ? downloadAs.replace(/["\\\r\n]/g, '_') : undefined;
  const disposition = safeName
    ? { 'Content-Disposition': `attachment; filename="${safeName}${extname(safeFile)}"; filename*=UTF-8''${encodeURIComponent(`${safeName}${extname(safeFile)}`)}` }
    : {};
  if (plan.mode === 'unsatisfiable') return reply.code(416).headers({ 'Content-Range': `bytes */${size}`, ...disposition }).send();
  if (plan.mode === 'full') {
    return reply
      .headers({ 'Accept-Ranges': 'bytes', 'Content-Length': String(size), 'Content-Type': contentType, ...disposition })
      .send(size ? createReadStream(safeFile) : undefined);
  }
  const { start, end } = plan;
  return reply
    .code(206)
    .headers({
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
      'Content-Type': contentType,
      ...disposition,
    })
    .send(createReadStream(safeFile, { start, end }));
}
