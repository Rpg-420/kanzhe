'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useResource } from '../../../use-resource';
import { ResourceMessage } from '../../../resource-state';
const ROLE_LABELS: Record<string, string> = { lyricist: 'ترانه‌سرا', composer: 'آهنگساز', arranger: 'تنظیم‌کننده', producer: 'تهیه‌کننده', publisher: 'ناشر', writer: 'نویسنده' };
interface Res { track: { id: string; title: string; artistName: string }; roles: string[]; credits: Record<string, Array<{ id: string; name: string; source: string | null }>> }
export default function CreditsPage() {
  const params = useParams<{ id: string }>(); const id = params?.id;
  const { data, status, error, retry } = useResource<Res>(id ? `/tracks/${encodeURIComponent(id)}/credits` : null);
  if (!data) return <main id="main" className="jm-page"><Link href={`/track/${id}`} className="jm-ctl">بازگشت به آهنگ</Link><ResourceMessage status={status} error={error} retry={retry} /></main>;
  const entries = Object.entries(data.credits);
  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">اعتبارها</h1>
        <Link href={`/track/${id}`} className="jm-ctl">بازگشت به آهنگ</Link>
      </div>
      <p style={{ color: 'var(--muted)' }}>{data.track.title} — {data.track.artistName}</p>
      {entries.length === 0 ? <p style={{ color: 'var(--muted)' }}>اعتبار غیرهنرمندی ثبت نشده است.</p> : (
        <div style={{ display: 'grid', gap: 12 }}>
          {entries.map(([role, list]) => (
            <section key={role} style={{ padding: 14, borderRadius: 12, border: '1px solid var(--border)' }}>
              <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>{ROLE_LABELS[role] ?? role}</h2>
              <ul style={{ margin: 0, paddingRight: 18 }}>{list.map((c) => <li key={c.id}><Link href={`/credits/${encodeURIComponent(role)}?name=${encodeURIComponent(c.name)}`} style={{ color: 'inherit' }}>{c.name}</Link></li>)}</ul>
            </section>
          ))}
        </div>
      )}
    </main>
  );
}
