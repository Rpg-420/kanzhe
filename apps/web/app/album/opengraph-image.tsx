import { ImageResponse } from 'next/og';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const alt = 'Radio Kanzhe Album';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

let fontPromise: Promise<ArrayBuffer | null> | null = null;

async function readFont(): Promise<ArrayBuffer | null> {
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
      /* try next */
    }
  }
  return null;
}

export default async function Image() {
  fontPromise ??= readFont();
  const font = await fontPromise;

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          background: 'linear-gradient(135deg, #0b0d10 0%, #14171c 60%, #0d2b26 100%)',
          color: '#f2f4f8',
          padding: 48,
        }}
      >
        <div style={{ fontSize: 28, color: '#1db9a3', fontWeight: 700, marginBottom: 16 }}>
          KANZHE
        </div>
        <div style={{ fontSize: 54, fontWeight: 800, textAlign: 'center' }}>
          Album Archive
        </div>
        <div style={{ fontSize: 24, color: '#9aa3ad', marginTop: 14 }}>
          Listen in full quality on Radio Kanzhe
        </div>
      </div>
    ),
    {
      ...size,
      ...(font ? { fonts: [{ name: 'IRANSans', data: font, weight: 700, style: 'normal' as const }] } : {}),
    },
  );
}
