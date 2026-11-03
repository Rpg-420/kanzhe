import { createReadStream, existsSync, statSync } from 'node:fs';
import type { FastifyReply } from 'fastify';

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

export function planByteRange(header: string | undefined, size: number): RangePlan {
  if (size <= 0) return { mode: 'unsatisfiable' };
  const first = (header ?? '').split(',')[0]?.trim();
  const match = first ? /^bytes=(\d*)-(\d*)$/.exec(first) : null;
  if (!match) return { mode: 'full' };
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return { mode: 'full' };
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

/** Stream a file on disk with Range support; 404 when it is gone, 416 when the range is not. */
export function streamLocalFile(reply: FastifyReply, file: string, rangeHeader?: string) {
  if (!file || !existsSync(file)) return reply.code(404).send({ error: 'file missing' });
  const size = statSync(file).size;
  const plan = planByteRange(rangeHeader, size);
  if (plan.mode === 'unsatisfiable') return reply.code(416).headers({ 'Content-Range': `bytes */${size}` }).send();
  if (plan.mode === 'full') {
    return reply
      .headers({ 'Accept-Ranges': 'bytes', 'Content-Length': String(size), 'Content-Type': 'audio/mpeg' })
      .send(size ? createReadStream(file) : undefined);
  }
  const { start, end } = plan;
  return reply
    .code(206)
    .headers({
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
      'Content-Type': 'audio/mpeg',
    })
    .send(createReadStream(file, { start, end }));
}
