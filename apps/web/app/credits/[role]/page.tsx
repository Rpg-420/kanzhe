'use client';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
const LABELS: Record<string, string> = { lyricist: 'ترانه‌سرا', composer: 'آهنگساز', arranger: 'تنظیم‌کننده', producer: 'تهیه‌کننده', publisher: 'ناشر', writer: 'نویسنده' };
interface Res { role: string; count: number; tracks: Array<{ id: string; title: string; artistName: string; duration: number; creditName: string }> }
export default function CreditRolePage() {
  const params = useParams<{ role: string }>();
  const search = useSearchParams();
  const role = params?.role ?? ''; const name = search?.get('name') ?? '';
  const { data, status, error, retry } = useResource<Res>(role && name ? `/credits/${encodeURIComponent(role)}?name=${encodeURIComponent(name)}&limit=200` : null);
  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">{LABELS[role] ?? role}: {name}</h1>
        <Link href="/" className="jm-ctl">بازگشت</Link>
      </div>
      {!data ? <ResourceMessage status={status} error={error} retry={retry} /> : (
        <>
          <p style={{ color: 'var(--muted)' }}>{data.count} ترک</p>
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
            {data.tracks.map((t) => (
              <li key={t.id} style={{ padding: 12, borderRadius: 10, border: '1px solid var(--border)' }}>
                <Link href={`/track/${t.id}`} style={{ color: 'inherit' }}>{t.title}</Link>
                <span style={{ color: 'var(--muted)' }}> — {t.artistName}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
