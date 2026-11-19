import { ImageResponse } from 'next/og';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadArtistForShare, type ArtistShareData } from './artist-data';

/**
 * Dynamic OpenGraph card for an artist: name, track count and the avatar when
 * the source hosts one on an absolute URL. Same conventions as
 * `track/[id]/opengraph-image.tsx`; an unknown slug renders the generic card
 * rather than throwing a 500 into a crawler.
 */
export const alt = 'Jamio Music artist';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/** Keep the brand card fresh for crawlers, but let the CDN serve it cheaply. */
const CACHE = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

/** Read once per server process — OG cards are hot with crawlers. */
let fontPromise: Promise<ArrayBuffer | null> | null = null;

async function readFont(): Promise<ArrayBuffer | null> {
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
  fontPromise ??= readFont();
  return fontPromise;
}

/** Inline the avatar so generation never depends on satori fetching it. */
async function avatarDataUri(url: string | null | undefined): Promise<string | null> {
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

const shell: React.CSSProperties = {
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
};

function Brand() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
      <span style={{ width: 44, height: 44, borderRadius: 12, background: '#19c6a6', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26, color: '#04211d', fontWeight: 700 }}>♪</span>
      <span style={{ fontSize: 24, color: '#8fe3d0', letterSpacing: 1 }}>جامیو موزیک</span>
    </div>
  );
}

/** Placeholder for an unknown slug — a card, never an exception. */
function GenericCard() {
  return (
    <div style={{ ...shell, justifyContent: 'center' }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 18 }}>
        <span style={{ width: 120, height: 120, borderRadius: 60, background: 'linear-gradient(160deg, #19c6a6 0%, #0e6b58 100%)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 60, color: '#04211d' }}>♪</span>
        <div style={{ fontSize: 56, fontWeight: 700 }}>جامیو موزیک</div>
        <div style={{ fontSize: 28, color: '#a9d8cb' }}>هنرمند پیدا نشد</div>
      </div>
    </div>
  );
}

function ArtistCard({ data, avatar }: { data: ArtistShareData; avatar: string | null }) {
  const count = data.tracks.length;
  const name = data.artist.name.slice(0, 70);
  return (
    <div style={shell}>
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, paddingInlineStart: 48, minWidth: 0 }}>
        <Brand />
        <div style={{ fontSize: name.length > 26 ? 54 : 68, fontWeight: 700, lineHeight: 1.25, marginBottom: 18 }}>
          {name}
        </div>
        <div style={{ fontSize: 30, color: '#a9d8cb', marginBottom: 26 }}>هنرمند</div>
        <div style={{ display: 'flex', gap: 10 }}>
          <span style={{ display: 'flex', padding: '8px 16px', borderRadius: 999, background: 'rgba(25,198,166,0.16)', fontSize: 22, color: '#8fe3d0' }}>
            {count} {count === 1 ? 'track' : 'tracks'}
          </span>
        </div>
      </div>

      {avatar ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={avatar} width={340} height={340} alt="" style={{ borderRadius: 170, objectFit: 'cover', boxShadow: '0 24px 60px rgba(0,0,0,0.45)' }} />
      ) : (
        <div style={{ width: 340, height: 340, borderRadius: 170, background: 'linear-gradient(160deg, #19c6a6 0%, #0e6b58 100%)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 120, color: '#04211d' }}>♪</div>
      )}
    </div>
  );
}

export default async function ArtistOpengraphImage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [data, font] = await Promise.all([loadArtistForShare(slug), loadFont()]);
  const avatar = await avatarDataUri(data?.artist.avatarUrl ?? null);

  return new ImageResponse(
    data ? <ArtistCard data={data} avatar={avatar} /> : <GenericCard />,
    {
      ...size,
      fonts: font ? [{ name: 'Vazirmatn', data: font, weight: 700, style: 'normal' }] : undefined,
      headers: { 'Cache-Control': CACHE },
    },
  );
}
