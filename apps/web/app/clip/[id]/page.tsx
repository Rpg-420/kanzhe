import Link from 'next/link';
import type { Metadata } from 'next';
import { serverApiBase } from '../../server-api-base';

interface ClipData {
  track: { id: string; title: string; artistName: string; albumTitle: string | null; coverUrl: string | null; duration: number };
  clip: { startSeconds: number; durationSeconds: number; lyricLine: string | null };
}

async function loadClip(id: string): Promise<ClipData | null> {
  try {
    const res = await fetch(`${serverApiBase()}/api/v1/share/clip/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json() as ClipData;
  } catch { return null; }
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const data = await loadClip(id);
  const title = data ? `${data.track.artistName} - ${data.track.title}` : 'کلیپ کانژه';
  const description = data?.clip.lyricLine ? `${data.clip.lyricLine} — کلیپ ۱۵ثانیه‌ای از کانژه رادیو` : 'کلیپ ۱۵ثانیه‌ای از کانژه رادیو';
  return {
    title, description,
    openGraph: { title, description, images: [`/track/${encodeURIComponent(id)}/opengraph-image`] },
    twitter: { card: 'summary_large_image', title, description, images: [`/track/${encodeURIComponent(id)}/opengraph-image`] },
  };
}

export default async function ClipPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await loadClip(id);
  if (!data) {
    return <main id="main" className="jm-page"><Link href="/" className="jm-ctl">بازگشت</Link><p style={{ marginTop: 14 }}>کلیپ پیدا نشد.</p></main>;
  }
  const { track, clip } = data;
  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">کلیپ ۱۵ثانیه‌ای</h1>
        <Link href={`/track/${track.id}`} className="jm-ctl">صفحهٔ کامل آهنگ</Link>
      </div>
      <section style={{ padding: 20, borderRadius: 16, border: '1px solid var(--border)', marginTop: 14 }}>
        <h2 style={{ margin: '0 0 6px' }}>{track.title} — {track.artistName}</h2>
        {track.albumTitle && <p style={{ color: 'var(--muted)', marginTop: 0 }}>{track.albumTitle}</p>}
        {clip.lyricLine && <blockquote style={{ borderInlineStart: '3px solid var(--accent)', paddingInlineStart: 12, margin: '12px 0', color: 'var(--muted)' }}>{clip.lyricLine}</blockquote>}
        <audio controls preload="metadata" src={`/api/v1/stream/${encodeURIComponent(track.id)}#t=${clip.startSeconds},${clip.startSeconds + clip.durationSeconds}`} style={{ width: '100%', marginTop: 12 }} />
        <p style={{ fontSize: 12, color: 'var(--muted)' }}>پیش‌نمایش از ثانیهٔ {clip.startSeconds} به مدت {clip.durationSeconds} ثانیه</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <a className="jm-ctl" href={`/api/v1/stream/${encodeURIComponent(track.id)}?download=1`}>دانلود کامل</a>
          <Link className="jm-ctl" href={`/track/${track.id}/provenance`}>شفافیت منبع</Link>
        </div>
      </section>
      <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 12 }}>لینک مستقیم کلیپ: <span dir="ltr">https://kanzhe.ir/clip/{track.id}</span></p>
    </main>
  );
}
