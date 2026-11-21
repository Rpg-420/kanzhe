import { USER_AGENT } from '@jamiomusic/sourcer';
import { safeFetch } from '../lib/safe-fetch';

/**
 * SSRF-safe HTML fetch for the ingest scraper.
 *
 * Post links come from third-party listing HTML (`extractPostLinks`), so the URL
 * is attacker-influenced. Redirects are followed by hand and re-guarded every
 * hop through `safeFetch` (which runs `assertPublicUrl` and pins the connect-time
 * IP), so neither a private literal nor a DNS rebinding can turn the scraper into
 * a proxy into the internal network. Kept in its own module (no DB import) so the
 * redirect logic is unit-testable with an injected fetcher.
 *
 * The body is *never* read unbounded: a hostile (or merely broken) page must not
 * let one listing post allocate arbitrary memory. Content-Length is checked
 * first, then the body is consumed through a reader with a hard byte budget, and
 * only HTML media types are accepted.
 */
const HEADERS = { 'User-Agent': USER_AGENT };
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 20000;
/** 5 MB is comfortably above any real listing/post page and well below a memory hazard. */
export const MAX_HTML_BYTES = 5 * 1024 * 1024;
/** Only markup is useful to the parsers; JSON/binary bodies are refused. */
const HTML_MIME_TYPES = new Set(['text/html', 'application/xhtml+xml']);

export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; redirect: 'manual'; signal: AbortSignal },
) => Promise<Response>;

/** A missing Content-Type is tolerated (many small sites omit it); a present one must be markup. */
function isHtmlContentType(value: string | null): boolean {
  if (value === null) return true;
  return HTML_MIME_TYPES.has(value.split(';', 1)[0]!.trim().toLowerCase());
}

function decoderFor(contentType: string | null): TextDecoder {
  const charset = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType ?? '')?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8');
  } catch {
    return new TextDecoder('utf-8');
  }
}

/**
 * Read at most MAX_HTML_BYTES from a response. Returns null when the declared
 * size or the actual streamed bytes exceed the budget. A Response without a
 * readable body (test doubles, or an empty response) falls back to text() with
 * an explicit byte check so the budget still holds.
 */
async function readBoundedText(res: Response, contentType: string | null): Promise<string | null> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_HTML_BYTES) return null;

  const decoder = decoderFor(contentType);
  const reader = (res.body as ReadableStream<Uint8Array> | null)?.getReader?.();
  if (!reader) {
    const text = await res.text();
    return Buffer.byteLength(text, 'utf8') <= MAX_HTML_BYTES ? text : null;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk: Uint8Array = value instanceof Uint8Array ? value : new Uint8Array(value as ArrayBuffer);
      total += chunk.byteLength;
      if (total > MAX_HTML_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(chunk);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released by cancel */ }
  }

  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return decoder.decode(buffer);
}

/** Fetch a page as bounded HTML text, following redirects manually and re-guarding each hop; null on any failure. */
export async function fetchHtml(url: string, fetcher: FetchLike = (u, init) => safeFetch(u, init)): Promise<string | null> {
  try {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const res = await fetcher(current, {
        headers: HEADERS,
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!location) return null;
        current = new URL(location, current).toString();
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      const contentType = res.headers.get('content-type');
      if (!isHtmlContentType(contentType)) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      return await readBoundedText(res, contentType);
    }
    return null; // redirect loop / too many hops
  } catch (err) {
    console.warn(`[sourcer] GET ${url} failed:`, (err as Error)?.message ?? err);
    return null;
  }
}
