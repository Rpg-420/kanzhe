import { USER_AGENT } from '@kanzhe/sourcer';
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
/**
 * `cf_clearance` is bound to the exact User-Agent (and the client IP) that earned
 * it, so a cleared session is useless with our default crawler UA. An operator who
 * supplies cookies from their own browser must supply that browser's UA too —
 * `KANZHE_IMPORT_USER_AGENT` exists only for that pairing.
 */
const crawlerUserAgent = (): string => process.env.KANZHE_IMPORT_USER_AGENT?.trim() || USER_AGENT;

const HEADERS = {
  Accept: 'text/html,application/xhtml+xml,application/rss+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'fa-IR,fa;q=0.9,en-US;q=0.8,en;q=0.7',
};

/**
 * Operator-supplied session cookie.
 *
 * A source behind a browser challenge answers `Cf-Mitigated: challenge` to any
 * plain HTTP client — no user agent, header order or language hint changes that,
 * and nothing here tries to solve or forge a challenge. The honest way through is
 * the operator's own browser session: they pass the challenge once as a human,
 * export the cookies, and set `KANZHE_IMPORT_COOKIE`. Used only by the crawler.
 */
function cookieHeaders(): Record<string, string> {
  const raw = process.env.KANZHE_IMPORT_COOKIE?.trim();
  return raw ? { Cookie: raw } : {};
}
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 20000;
/** 5 MB is comfortably above any real listing/post page and well below a memory hazard. */
export const MAX_HTML_BYTES = 5 * 1024 * 1024;
/** Markup and RSS/XML feeds are useful to the parsers; binary bodies are refused. */
const HTML_MIME_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'application/rss+xml',
  'application/xml',
  'text/xml',
]);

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

export type FetchHtmlResult =
  | { html: string }
  | { html: null; reason: string; status?: number };

/** Fetch a page as bounded HTML/XML text with a diagnostic reason on failure. */
export async function fetchHtmlDetailed(
  url: string,
  fetcher: FetchLike = (u, init) => safeFetch(u, init),
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<FetchHtmlResult> {
  try {
    let current = url;
    let initialOrigin: string | null = null;
    try { initialOrigin = new URL(url).origin; } catch { /* invalid URL handled by the fetcher */ }
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      let sameOrigin = false;
      try { sameOrigin = Boolean(initialOrigin) && new URL(current).origin === initialOrigin; } catch { /* not same-origin */ }
      const res = await fetcher(current, {
        // The operator session cookie is bound to the origin it was issued for;
        // never forward it to another host on a redirect hop.
        headers: { ...HEADERS, 'User-Agent': crawlerUserAgent(), ...(sameOrigin ? cookieHeaders() : {}) },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!location) return { html: null, reason: `ریدایرکت بدون آدرس مقصد (${res.status})`, status: res.status };
        current = new URL(location, current).toString();
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        const hint = res.status === 403 ? ' (مسدودشده توسط ضدربات/Cloudflare)' : '';
        return { html: null, reason: `خطای HTTP ${res.status}${hint}`, status: res.status };
      }
      const contentType = res.headers.get('content-type');
      if (!isHtmlContentType(contentType)) {
        await res.body?.cancel().catch(() => undefined);
        return { html: null, reason: `نوع محتوای نامعتبر (${contentType ?? 'unknown'})` };
      }
      const text = await readBoundedText(res, contentType);
      if (text === null) return { html: null, reason: 'حجم صفحه بیش از حد مجاز است' };
      return { html: text };
    }
    return { html: null, reason: 'تعداد ریدایرکت بیش از حد مجاز' };
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    console.warn(`[sourcer] GET ${url} failed:`, msg);
    const reason = /timeout|abort/i.test(msg) ? 'اتمام زمان انتظار (Timeout)' : msg;
    return { html: null, reason };
  }
}

/** Fetch a page as bounded HTML text, following redirects manually and re-guarding each hop; null on any failure. */
export async function fetchHtml(url: string, fetcher: FetchLike = (u, init) => safeFetch(u, init)): Promise<string | null> {
  const res = await fetchHtmlDetailed(url, fetcher);
  return res.html;
}
