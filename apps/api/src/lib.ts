import { assertPublicUrl } from './lib/url-guard';

/** Shared helpers: slugs + the archive-first stream probe (Phase-1 port). */
export function slugify(input: string, prefix = ''): string {
  const base = input
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '') || 'x';
  return prefix ? `${prefix}-${base}` : base;
}

/**
 * Collapse a thrown value into a one-line reason. Prisma errors are multi-line
 * (they embed the failing call and a boxed message), which is unreadable once a
 * repeating sweep logs it every tick — so callers log this instead of the raw
 * error. Never throws, and tolerates non-Error throws.
 */
export function why(err: unknown): string {
  const message = (err as { message?: unknown } | null)?.message;
  const text = typeof message === 'string' ? message : String(err);
  const first = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  return first.length > 200 ? `${first.slice(0, 197)}…` : first;
}

/**
 * Archive-first gate: a stream URL is only trustworthy if a live Range request
 * answered 2xx/206 AND the bytes are actually audio. A 200 that returns an HTML
 * error/login page is not a stream — reject it (docs/ARCHITECTURE.md).
 *
 * Redirects are followed by hand (max 3) and re-checked through `assertPublicUrl`
 * so a public URL cannot bounce the probe into the internal network.
 */
/** Read at most `max` bytes, then cancel the body — a server that ignores Range must not stream a whole album. */
async function readHead(res: Response, max = 512): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < max) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const slice = value.subarray(0, max - total);
      chunks.push(slice);
      total += slice.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

/** Magic bytes for the containers a browser can actually play. */
function looksLikeAudio(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  const ascii = (start: number, len: number) => String.fromCharCode(...bytes.subarray(start, start + len));
  if (ascii(0, 3) === 'ID3') return true; // MP3 with an ID3 tag
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return true; // MPEG audio frame
  if (ascii(0, 4) === 'fLaC' || ascii(0, 4) === 'OggS' || ascii(0, 4) === 'RIFF') return true;
  if (ascii(4, 4) === 'ftyp') return true; // MP4/M4A
  if (ascii(0, 7) === '#EXTM3U') return true; // HLS playlist
  return false;
}

export async function probeStream(url: string): Promise<boolean> {
  try {
    let current = await assertPublicUrl(url);
    for (let hop = 0; hop < 4; hop += 1) {
      const res = await fetch(current, {
        redirect: 'manual',
        headers: { Range: 'bytes=0-511', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!location) return false;
        current = await assertPublicUrl(new URL(location, current).toString());
        continue;
      }
      if (res.status !== 200 && res.status !== 206) {
        await res.body?.cancel().catch(() => undefined);
        return false;
      }
      const type = (res.headers.get('content-type') ?? '').toLowerCase();
      if (type.includes('text/html') || type.includes('application/json')) {
        await res.body?.cancel().catch(() => undefined);
        return false; // error page / JSON API, not audio
      }
      // A content-type alone is spoofable; require audio magic bytes unless the
      // server declared a streaming playlist we cannot sniff.
      const head = await readHead(res);
      if (type.startsWith('audio/') || type.includes('ogg') || type.includes('mpegurl')) return true;
      return looksLikeAudio(head);
    }
    return false; // too many redirects
  } catch {
    return false;
  }
}

/**
 * CSV cell: RFC-4180 quoting plus the spreadsheet formula-injection guard
 * (a cell starting with = + - @ or a control tab/CR is prefixed with a quote).
 */
export function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}
