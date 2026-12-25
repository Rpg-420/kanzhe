'use client';
import { useAdmin } from '../admin-context';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { AdminGate, AdminLoading, AdminSection, muted } from '../admin-ui';

interface Gaps { totalTracks: number; archivedTracks: number; coverage: Record<string, number>; missing: Record<string, number>; incompleteAlbums: { count: number; totalMissingTracks: number; albums: Array<{ artist: string; album: string; missing: number[] }> }; requests: { pending: number; done: number; failed: number }; artistCoverage: Array<{ artist: string; tracks: number; coverage: number }> }
const card: React.CSSProperties = { padding: 14, borderRadius: 14, border: '1px solid var(--border)' };
const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 };

export default function AdminArchivePage() {
  const { canRead } = useAdmin();
  const allowed = canRead('config');
  const res = useResource<Gaps>(allowed ? '/admin/archive/gaps' : null);
  const d = res.data;
  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {d && (
        <div style={{ maxWidth: 1040, padding: '8px 0 40px' }}>
          <AdminSection title="شکاف‌های آرشیو">
            <p style={muted}>پوشش و کمبودهای کاتالوگ؛ درخواست‌های در انتظار در صف دانلود هستند.</p>
            <div style={grid}>
              <div style={card}>کل ترک‌ها<div style={{ fontSize: 24, fontWeight: 700 }}>{d.totalTracks.toLocaleString('fa-IR')}</div></div>
              <div style={card}>آرشیوشده<div style={{ fontSize: 24, fontWeight: 700 }}>{d.archivedTracks.toLocaleString('fa-IR')}</div></div>
              <div style={card}>کاور<div style={{ fontSize: 24, fontWeight: 700 }}>{d.coverage.cover}٪</div></div>
              <div style={card}>لیریکس<div style={{ fontSize: 24, fontWeight: 700 }}>{d.coverage.lyrics}٪</div></div>
              <div style={card}>سال<div style={{ fontSize: 24, fontWeight: 700 }}>{d.coverage.year}٪</div></div>
              <div style={card}>ژانر<div style={{ fontSize: 24, fontWeight: 700 }}>{d.coverage.genre}٪</div></div>
              <div style={card}>درخواست در صف<div style={{ fontSize: 24, fontWeight: 700 }}>{d.requests.pending}</div></div>
            </div>
          </AdminSection>
          <AdminSection title="کمبودها">
            <p>بدون کاور: {d.missing.cover} · بدون لیریکس: {d.missing.lyrics} · بدون سال: {d.missing.year} · بدون ژانر: {d.missing.genre} · بدون ISRC: {d.missing.isrc}</p>
            <p>آلبوم‌های ناقص: {d.incompleteAlbums.count} (کل جای خالی: {d.incompleteAlbums.totalMissingTracks})</p>
          </AdminSection>
          <AdminSection title="هنرمندان با کمترین پوشش">
            <ul>{d.artistCoverage.map((a) => <li key={a.artist}>{a.artist} · {a.coverage}٪ ({a.tracks} ترک)</li>)}</ul>
          </AdminSection>
        </div>
      )}
    </AdminGate>
  );
}
