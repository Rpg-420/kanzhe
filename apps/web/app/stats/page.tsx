'use client';

import Link from 'next/link';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';

interface ArchiveStats {
  updatedAt: string; tracks: number; archivedTracks: number; artists: number; albums: number; genres: number;
  totalHours: number; coverage: { archived: number; cover: number; lyrics: number; year: number; genre: number };
  policy: { archiveFirst: boolean; probeBeforeStore: boolean; cdnPlayback: boolean; hotStorage: string };
}

const card: React.CSSProperties = { padding: 16, borderRadius: 16, border: '1px solid var(--border)', background: 'var(--surface, var(--card))' };
const label: React.CSSProperties = { color: 'var(--muted)', fontSize: 13, margin: 0 };
const value: React.CSSProperties = { fontSize: 28, fontWeight: 700, margin: '6px 0 0' };

export default function StatsPage() {
  const { data, status, error, retry } = useResource<ArchiveStats>('/archive/stats');
  if (!data) return <main id="main" className="jm-page"><h1>آمار آرشیو</h1><ResourceMessage status={status} error={error} retry={retry} /></main>;
  const s = data;
  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">آمار آرشیو کانژه</h1>
        <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><Link href="/games/lyric" className="jm-ctl">بازی حدس ترانه</Link><Link href="/rails" className="jm-ctl">ریل‌های کشف</Link><Link href="/dj" className="jm-ctl">حالت دی‌جی</Link><Link href="/offline" className="jm-ctl">کتابخانهٔ آفلاین</Link><Link href="/requests" className="jm-ctl">درخواست آهنگ</Link><Link href="/" className="jm-ctl">بازگشت به پلیر</Link></span>
      </div>
      <p style={{ color: 'var(--muted)' }}>یک کتابخانهٔ موسیقی فارسی‌محور؛ آرشیو-اول، پروب‌محور و مستقل از سرور پخش.</p>
      <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginTop: 16 }}>
        <div style={card}><p style={label}>ترک‌ها</p><p style={value}>{s.tracks.toLocaleString('fa-IR')}</p></div>
        <div style={card}><p style={label}>آرشیوشده</p><p style={value}>{s.archivedTracks.toLocaleString('fa-IR')}</p></div>
        <div style={card}><p style={label}>هنرمندان</p><p style={value}>{s.artists.toLocaleString('fa-IR')}</p></div>
        <div style={card}><p style={label}>آلبوم‌ها</p><p style={value}>{s.albums.toLocaleString('fa-IR')}</p></div>
        <div style={card}><p style={label}>ساعت موسیقی</p><p style={value}>{s.totalHours.toLocaleString('fa-IR')}</p></div>
        <div style={card}><p style={label}>ژانرها</p><p style={value}>{s.genres.toLocaleString('fa-IR')}</p></div>
      </section>
      <section style={{ ...card, marginTop: 16 }}>
        <h2 style={{ marginTop: 0 }}>پوشش داده‌ها</h2>
        <p style={{ display: 'flex', flexWrap: 'wrap', gap: 16, color: 'var(--muted)' }}>
          <span>آرشیو صوت: {s.coverage.archived}٪</span>
          <span>کاور: {s.coverage.cover}٪</span>
          <span>لیریکس: {s.coverage.lyrics}٪</span>
          <span>سال انتشار: {s.coverage.year}٪</span>
          <span>ژانر: {s.coverage.genre}٪</span>
        </p>
      </section>
      <section style={{ ...card, marginTop: 16 }}>
        <h2 style={{ marginTop: 0 }}>این آرشیو چطور کار می‌کند؟</h2>
        <ul style={{ lineHeight: 2, paddingRight: 18, margin: 0 }}>
          <li><strong>آرشیو اول:</strong> هیچ ترک تازه‌ای مستقیم از لینک بیرونی پخش نمی‌شود؛ تا فایل روی هاست دانلود آرشیو نشود، پخش اصلی از CDN ساخته نمی‌شود.</li>
          <li><strong>پروب قبل از ذخیره:</strong> استریم‌ها قبل از ثبت در کاتالوگ با درخواست واقعی بررسی می‌شوند؛ لینک مرده هرگز به آرشیو تبدیل نمی‌شود.</li>
          <li><strong>پخش از CDN:</strong> فایل‌های آرشیوی به‌صورت محتوا-محور با sha256 ذخیره و مستقیم از CDN سرو می‌شوند؛ بایت صوت از سرور ایران عبور نمی‌کند.</li>
          <li><strong>هویت و شفافیت:</strong> برای هر ترک منبع، وضعیت probe و نسخه‌های آرشیوی قابل مشاهده است (صفحهٔ شفافیت منبع در صفحهٔ هر آهنگ).</li>
        </ul>
      </section>
    </main>
  );
}
