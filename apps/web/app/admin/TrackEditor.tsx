'use client';

import { useState } from 'react';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';

interface T { id: string; title: string; artistName: string; coverUrl: string | null; isFeatured: boolean; }

export default function TrackEditor({ t, token, H }: { t: T; token: string; H: () => Record<string, string> }) {
  const [title, setTitle] = useState(t.title);
  const [cover, setCover] = useState(t.coverUrl ?? '');
  const [featured, setFeatured] = useState(t.isFeatured);
  const [saved, setSaved] = useState('');

  return (
    <div style={{ display: 'grid', gap: 6, borderBottom: '1px solid var(--border)', paddingBottom: 8 }}>
      <b>{t.title} — {t.artistName}</b>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} style={input} />
        <input value={cover} onChange={(e) => setCover(e.target.value)} placeholder="cover url" style={{ ...input, flex: 2 }} />
        <button style={btn} onClick={async () => {
          const res = await fetch(`${API}/api/v1/admin/tracks/${t.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ title, coverUrl: cover, isFeatured: featured }) });
          setSaved(res.ok ? 'ذخیره ✓' : 'خطا');
        }}>ذخیره</button>
        <button style={btnGhost} onClick={async () => {
          const res = await fetch(`${API}/api/v1/admin/tracks/${t.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ isFeatured: !featured }) });
          if (res.ok) { setFeatured(!featured); setSaved(featured ? 'از ویژه خارج شد' : 'ویژه شد'); }
        }}>{featured ? 'خروج از ویژه' : 'ویژه'}</button>
        <button style={{ ...btnGhost, color: '#e05565' }} onClick={async () => {
          if (!confirm(`«${t.title}» به قرنطینه برود؟ (قابل بازیابی)`)) return;
          const res = await fetch(`${API}/api/v1/admin/tracks/${t.id}/delete`, { method: 'POST', headers: H() });
          setSaved(res.ok ? 'به قرنطینه رفت' : 'خطا');
        }}>حذف</button>
        {saved && <span style={{ color: 'var(--accent)', alignSelf: 'center' }}>{saved}</span>}
      </div>
    </div>
  );
}

const input: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 8, padding: '6px 10px', flex: 1, fontFamily: 'inherit' };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '6px 14px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '5px 10px', cursor: 'pointer', fontFamily: 'inherit' };
