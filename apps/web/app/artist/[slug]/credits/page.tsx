'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useResource } from '../../../use-resource';
import { ResourceMessage } from '../../../resource-state';
const LABELS: Record<string, string> = { lyricist: 'ترانه‌سرا', composer: 'آهنگساز', arranger: 'تنظیم‌کننده', producer: 'تهیه‌کننده', publisher: 'ناشر', writer: 'نویسنده' };
interface Res { artist: { name: string; slug: string }; credits: Record<string, Array<{ name: string; trackCount: number }>> }
export default function ArtistCreditsPage() {
  const params = useParams<{ slug: string }>();
  const slug = params?.slug;
  const { data, status, error, retry } = useResource<Res>(slug ? `/artists/${encodeURIComponent(slug)}/credits` : null);
  if (!data) return <main id="main" className="jm-page"><Link href={`/artist/${slug}`} className="jm-ctl">بازگشت به هنرمند</Link><ResourceMessage status={status} error={error} retry={retry} /></main>;
  const entries = Object.entries(data.credits);
  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">اعتبارهای {data.artist.name}</h1>
        <Link href={`/artist/${data.artist.slug}`} className="jm-ctl">بازگشت به هنرمند</Link>
      </div>
      {entries.length === 0 ? <p style={{ color: 'var(--muted)' }}>اعتبار غیرهنرمندی ثبت نشده است.</p> : entries.map(([role, list]) => (
        <section key={role} style={{ padding: 14, borderRadius: 12, border: '1px solid var(--border)', marginTop: 12 }}>
          <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>{LABELS[role] ?? role}</h2>
          <ul style={{ margin: 0, paddingRight: 18 }}>{list.map((c) => (
            <li key={c.name}><Link href={`/credits/${encodeURIComponent(role)}?name=${encodeURIComponent(c.name)}`} style={{ color: 'inherit' }}>{c.name}</Link> <span style={{ color: 'var(--muted)' }}>({c.trackCount} ترک)</span></li>
          ))}</ul>
        </section>
      ))}
    </main>
  );
}
