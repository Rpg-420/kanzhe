'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useResource } from '../../../use-resource';
import { ResourceMessage } from '../../../resource-state';
interface V { id: string; title: string; baseTitle: string; versionKind: string; featured: string[]; album: string | null; duration: number; bitrate: number; year: number | null; isCurrent: boolean }
interface Res { trackId: string; baseTitle: string; currentKind: string; versions: V[] }
const labels: Record<string, string> = { original: 'اصلی', remix: 'ریمیکس', live: 'اجرای زنده', acoustic: 'آکوستیک', demo: 'دمو', cover: 'کاور', instrumental: 'بی‌کلام', extended: 'نسخهٔ بلند' };
export default function VersionsPage() {
  const params = useParams<{ id: string }>(); const id = params?.id;
  const { data, status, error, retry } = useResource<Res>(id ? `/tracks/${encodeURIComponent(id)}/versions` : null);
  if (!data) return <main id="main" className="jm-page"><Link href={`/track/${id}`} className="jm-ctl">بازگشت به آهنگ</Link><ResourceMessage status={status} error={error} retry={retry} /></main>;
  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">همهٔ نسخه‌ها</h1>
        <Link href={`/track/${id}`} className="jm-ctl">بازگشت به آهنگ</Link>
      </div>
      <p style={{ color: 'var(--muted)' }}>پایه: {data.baseTitle} · {data.versions.length} نسخه</p>
      <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 10 }}>
        {data.versions.map((v) => (
          <li key={v.id} style={{ padding: 14, borderRadius: 12, border: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div><Link href={`/track/${v.id}`} style={{ color: 'inherit' }}>{v.title}</Link> {v.isCurrent ? '· (همین ترک)' : ''}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{v.album ?? '—'}{v.year ? ` · ${v.year}` : ''}{v.featured.length ? ` · همراه: ${v.featured.join('، ')}` : ''}</div></div>
            <span>{labels[v.versionKind] ?? v.versionKind} · {v.bitrate} kbps</span>
          </li>
        ))}
      </ul>
    </main>
  );
}
