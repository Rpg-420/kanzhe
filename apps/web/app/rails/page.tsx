'use client';
import Link from 'next/link';
import { useResource } from '../use-resource';
import { ResourceMessage } from '../resource-state';
interface T { id: string; title: string; artistName: string; albumTitle?: string | null; duration: number }
interface Rail { count: number; tracks: T[] }
const card: React.CSSProperties = { padding: 16, borderRadius: 16, border: '1px solid var(--border)', marginTop: 16 };
function List({ title, rail, status, error, retry }: { title: string; rail: Rail | null; status: string; error: string | null; retry: () => void }) {
  return (
    <section style={card}>
      <h2 style={{ marginTop: 0 }}>{title}</h2>
      {!rail ? <ResourceMessage status={status as never} error={error} retry={retry} /> : rail.tracks.length === 0 ? <p style={{ color: 'var(--muted)' }}>فعلاً موردی برای این ریل پیدا نشد.</p> : (
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
          {rail.tracks.map((t) => <li key={t.id}><Link href={`/track/${t.id}`} style={{ color: 'inherit' }}>{t.title}</Link> <span style={{ color: 'var(--muted)' }}>— {t.artistName}</span></li>)}
        </ul>
      )}
    </section>
  );
}
export default function RailsPage() {
  const a = useResource<Rail>('/rails/on-this-day');
  const b = useResource<Rail>('/rails/forgotten-gems');
  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">ریل‌های کشف</h1>
        <Link href="/" className="jm-ctl">بازگشت به پلیر</Link>
      </div>
      <List title="یک سال پیش امروز" rail={a.data} status={a.status} error={a.error} retry={a.retry} />
      <List title="جواهرات فراموش‌شده" rail={b.data} status={b.status} error={b.error} retry={b.retry} />
    </main>
  );
}
