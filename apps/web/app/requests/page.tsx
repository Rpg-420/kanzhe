'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '../api';

interface Req { id: string; title: string; artist: string; status: string; trackId: string | null; createdAt: string }
const card: React.CSSProperties = { padding: 18, borderRadius: 16, border: '1px solid var(--border)', background: 'var(--surface, var(--card))', marginTop: 16 };
const input: React.CSSProperties = { width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent', color: 'inherit', marginTop: 6 };
const btn: React.CSSProperties = { padding: '10px 18px', borderRadius: 10, border: 'none', cursor: 'pointer', fontWeight: 600 };

export default function RequestsPage() {
  const [title, setTitle] = useState(''); const [artist, setArtist] = useState('');
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState('');
  const [req, setReq] = useState<Req | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const raw = (q.get('title') || q.get('text') || '').trim();
    if (!raw) return;
    const parts = raw.split(/\s+[-–—]\s+/);
    if (parts.length > 1) { setArtist(parts[0].trim()); setTitle(parts.slice(1).join(' - ').trim()); }
    else setTitle(raw.slice(0, 200));
  }, []);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setMsg(''); setBusy(true);
    const out = await api.post<{ request: Req; alreadyInArchive?: boolean }>('/requests', { title, artist });
    setBusy(false);
    if (!out.ok || !out.data?.request) { setMsg(out.error || 'ثبت درخواست ناموفق بود.'); return; }
    setReq(out.data.request);
    setMsg(out.data.alreadyInArchive ? 'این آهنگ از قبل در آرشیو موجود است.' : 'درخواست در صف قرار گرفت.');
  }
  async function refresh() {
    if (!req) return;
    const out = await api.get<{ request: Req }>(`/requests/${req.id}`);
    if (out.ok && out.data?.request) setReq(out.data.request);
  }
  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">درخواست آهنگ</h1>
        <Link href="/" className="jm-ctl">بازگشت به پلیر</Link>
      </div>
      <p style={{ color: 'var(--muted)' }}>آهنگی که در آرشیو نیست اینجا درخواست بده؛ وضعیت آن از صف تا افزوده‌شدن قابل پیگیری است.</p>
      <form onSubmit={(e) => void submit(e)} style={card}>
        <label>عنوان آهنگ<input required value={title} onChange={(e) => setTitle(e.target.value)} style={input} /></label>
        <label>نام هنرمند (اختیاری)<input value={artist} onChange={(e) => setArtist(e.target.value)} style={input} /></label>
        <button type="submit" disabled={busy || title.trim().length < 2} style={{ ...btn, marginTop: 16 }}>{busy ? '…' : 'ثبت درخواست'}</button>
        {msg && <p role="status" style={{ marginTop: 12 }}>{msg}</p>}
      </form>
      {req && (
        <section style={card}>
          <h2 style={{ marginTop: 0 }}>وضعیت درخواست</h2>
          <p>{req.title}{req.artist ? ` — ${req.artist}` : ''}</p>
          <p>وضعیت: <strong>{req.status === 'PENDING' ? 'در صف' : req.status === 'DONE' ? 'آماده در آرشیو' : 'ناموفق'}</strong></p>
          <p style={{ fontSize: 12, color: 'var(--muted)', direction: 'ltr' }}>ID: {req.id}</p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" onClick={() => void refresh()} style={btn}>بررسی وضعیت</button>
            {req.trackId && <Link href={`/track/${req.trackId}`} className="jm-ctl">شنیدن آهنگ</Link>}
          </div>
        </section>
      )}
    </main>
  );
}
