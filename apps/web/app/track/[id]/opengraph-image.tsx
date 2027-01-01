import { ImageResponse } from 'next/og';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadTrackForShare } from './track-data';
import { serverApiBase } from '../../server-api-base';

/**
 * Dynamic OpenGraph card for a track: real cover, real title, the app's accent
 * palette. The Persian font is bundled because satori's default font has no
 * Arabic glyphs — without it every shared link would render tofu.
 */
export const alt = 'Radio Kanzhe track';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/** Keep the brand card fresh for crawlers, but let the CDN serve it cheaply. */
const CACHE = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

/**
 * The Persian font is read once per server process. OG generation is hot on
 * social crawlers, and re-reading the file per card was pure waste.
 */
let fontPromise: Promise<ArrayBuffer | null> | null = null;

async function loadFontUncached(): Promise<ArrayBuffer | null> {
  const candidates = [
    path.join(process.cwd(), 'public', 'fonts', 'IRANSans-Bold.ttf'),
    path.join(process.cwd(), 'public', 'fonts', 'Vazirmatn-Bold.ttf'),
    path.join(process.cwd(), 'apps', 'web', 'public', 'fonts', 'IRANSans-Bold.ttf'),
    path.join(process.cwd(), 'apps', 'web', 'public', 'fonts', 'Vazirmatn-Bold.ttf'),
  ];
  for (const candidate of candidates) {
    try {
      const buffer = await readFile(candidate);
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
    } catch {
      /* try the next layout */
    }
  }
  return null;
}

function loadFont(): Promise<ArrayBuffer | null> {
  fontPromise ??= loadFontUncached();
  return fontPromise;
}

const MAX_IMAGE_BYTES = 4_000_000;
const FETCH_TIMEOUT_MS = 12_000;
const apiBase = () => serverApiBase();

/** Only public http(s) hosts; never localhost, link-local or RFC1918 ranges. */
function isPublicHttpUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (host === '::1' || host === '::' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return false;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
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

/** Read an image response with a hard byte cap, checking Content-Length first. */
async function readCappedImage(res: Response): Promise<string | null> {
  if (!res.ok) return null;
  const type = (res.headers.get('content-type') ?? 'image/jpeg').split(';')[0].trim().toLowerCase();
  // Satori's image decoder only handles JPEG/PNG data URIs; WebP/AVIF data URIs
  // throw "is not iterable" and turn the whole OG response into a 502. Skip
  // those formats so the card falls back to its branded placeholder instead.
  if (type !== 'image/jpeg' && type !== 'image/jpg' && type !== 'image/png') return null;
  const lengthHeader = res.headers.get('content-length');
  if (lengthHeader !== null) {
    const length = Number(lengthHeader);
    if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) return null;
  }
  const body = res.body;
  if (!body) return null;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_IMAGE_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  if (total === 0) return null;
  const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  return `data:${type};base64,${bytes.toString('base64')}`;
}

/** Inline the image so generation never depends on satori fetching it. */
async function coverDataUri(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  try {
    let res: Response;
    if (url.startsWith('/api/')) {
      // A stored local cover already points at this server's own API.
      res = await fetch(`${apiBase()}${url}`, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        next: { revalidate: 3600 },
      });
    } else {
      if (!isPublicHttpUrl(url)) return null;
      // Remote covers go through the API's guarded, cached cover proxy instead
      // of letting this route fetch arbitrary database URLs directly.
      const proxied = `${apiBase()}/api/v1/covers/proxy?url=${encodeURIComponent(url)}`;
      res = await fetch(proxied, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        next: { revalidate: 3600 },
      });
    }
    return await readCappedImage(res);
  } catch {
    return null;
  }
}

export default async function TrackOpengraphImage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [track, font] = await Promise.all([loadTrackForShare(id), loadFont()]);
  const cover = await coverDataUri(track?.coverUrl ?? null);

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: 64,
          background: 'linear-gradient(135deg, #07130f 0%, #0e2a22 55%, #123a2e 100%)',
          color: '#f2fbf7',
          direction: 'rtl',
          fontFamily: 'IRANSans',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, paddingInlineStart: 48, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
            <span style={{ width: 44, height: 44, borderRadius: 12, background: '#19c6a6', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26, color: '#04211d', fontWeight: 700 }}>ک</span>
            <span style={{ fontSize: 24, color: '#8fe3d0' }}>رادیو کانژه</span>
          </div>
          <div style={{ fontSize: track && track.title.length > 26 ? 54 : 66, fontWeight: 700, lineHeight: 1.25, marginBottom: 18 }}>
            {track?.title ?? 'Radio Kanzhe'}
          </div>
          <div style={{ fontSize: 32, color: '#a9d8cb', marginBottom: 26 }}>
            {track?.artistName ?? ''}
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            {track?.albumTitle ? (
              <span style={{ display: 'flex', padding: '8px 16px', borderRadius: 999, background: 'rgba(255,255,255,0.08)', fontSize: 20, color: '#d7efe7' }}>
                {track.albumTitle}
              </span>
            ) : null}
            {track?.source ? (
              <span style={{ display: 'flex', padding: '8px 16px', borderRadius: 999, background: 'rgba(25,198,166,0.16)', fontSize: 20, color: '#8fe3d0' }}>
                {track.source}
              </span>
            ) : null}
          </div>
        </div>

        {cover ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover} width={340} height={340} alt="" style={{ borderRadius: 26, objectFit: 'cover', boxShadow: '0 24px 60px rgba(0,0,0,0.45)' }} />
        ) : (
          <div style={{ width: 340, height: 340, borderRadius: 26, background: 'linear-gradient(160deg, #19c6a6 0%, #0e6b58 100%)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 120, color: '#04211d' }}>ک</div>
        )}
      </div>
    ),
    {
      ...size,
      fonts: font ? [{ name: 'IRANSans', data: font, weight: 700, style: 'normal' }] : undefined,
      headers: { 'Cache-Control': CACHE },
    },
  );
}
