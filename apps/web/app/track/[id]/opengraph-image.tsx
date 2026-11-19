import { ImageResponse } from 'next/og';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadTrackForShare } from './track-data';

/**
 * Dynamic OpenGraph card for a track: real cover, real title, the app's accent
 * palette. The Persian font is bundled because satori's default font has no
 * Arabic glyphs — without it every shared link would render tofu.
 */
export const alt = 'Jamio Music track';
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
    path.join(process.cwd(), 'public', 'fonts', 'Vazirmatn-Bold.ttf'),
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

/** Inline the cover so generation never depends on satori fetching it. */
async function coverDataUri(url: string | null): Promise<string | null> {
  if (!url || !/^https?:\/\//.test(url)) return null;
  try {
    const res = await fetch(url, { next: { revalidate: 3600 } });
    if (!res.ok) return null;
    const type = res.headers.get('content-type') ?? 'image/jpeg';
    if (!type.startsWith('image/')) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.byteLength > 4_000_000) return null;
    return `data:${type};base64,${bytes.toString('base64')}`;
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
          fontFamily: 'Vazirmatn',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, paddingInlineStart: 48, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
            <span style={{ width: 44, height: 44, borderRadius: 12, background: '#19c6a6', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26, color: '#04211d', fontWeight: 700 }}>♪</span>
            <span style={{ fontSize: 24, color: '#8fe3d0', letterSpacing: 1 }}>جامیو موزیک</span>
          </div>
          <div style={{ fontSize: track && track.title.length > 26 ? 54 : 66, fontWeight: 700, lineHeight: 1.25, marginBottom: 18 }}>
            {track?.title ?? 'Jamio Music'}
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
          <div style={{ width: 340, height: 340, borderRadius: 26, background: 'linear-gradient(160deg, #19c6a6 0%, #0e6b58 100%)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 120, color: '#04211d' }}>♪</div>
        )}
      </div>
    ),
    {
      ...size,
      fonts: font ? [{ name: 'Vazirmatn', data: font, weight: 700, style: 'normal' }] : undefined,
      headers: { 'Cache-Control': CACHE },
    },
  );
}
