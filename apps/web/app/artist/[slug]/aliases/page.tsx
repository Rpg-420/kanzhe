'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useResource } from '../../../use-resource';
import { ResourceMessage } from '../../../resource-state';
interface Res { artist: { id: string; name: string; slug: string }; aliases: Array<{ id: string; alias: string; normalized: string }> }
export default function ArtistAliasesPage() {
  const params = useParams<{ slug: string }>(); const slug = params?.slug;
  const { data, status, error, retry } = useResource<Res>(slug ? `/artists/${encodeURIComponent(slug)}/aliases` : null);
  if (!data) return <main id="main" className="jm-page"><ResourceMessage status={status} error={error} retry={retry} /></main>;
  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">نام‌های دیگر {data.artist.name}</h1>
        <Link href={`/artist/${data.artist.slug}`} className="jm-ctl">بازگشت به هنرمند</Link>
      </div>
      {data.aliases.length === 0 ? <p style={{ color: 'var(--muted)' }}>نام جایگزینی ثبت نشده است.</p> : (
        <ul>{data.aliases.map((a) => <li key={a.id}>{a.alias} <span style={{ color: 'var(--muted)' }}>({a.normalized})</span></li>)}</ul>
      )}
    </main>
  );
}
