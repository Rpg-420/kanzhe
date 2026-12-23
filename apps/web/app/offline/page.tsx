'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '../api';
import { clearOfflineLibrary, offlineCount, offlineLastSync, searchOfflineTracks, syncOfflineLibrary, type OfflineTrack } from '../offline-library';

const card: React.CSSProperties = { padding: 16, borderRadius: 16, border: '1px solid var(--border)', background: 'var(--surface, var(--card))', marginTop: 14 };
const btn: React.CSSProperties = { padding: '9px 16px', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent', color: 'inherit', cursor: 'pointer' };

export default function OfflineLibraryPage() {
  const [count, setCount] = useState(0);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<OfflineTrack[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [msg, setMsg] = useState('');

  const refresh = useCallback(async () => {
    setCount(await offlineCount());
    setLastSync(await offlineLastSync());
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const timer = setTimeout(() => {
      void searchOfflineTracks(query, 100).then(setRows).catch(() => setRows([]));
    }, 200);
    return () => clearTimeout(timer);
  }, [query, count]);

  async function sync() {
    setBusy(true); setMsg(''); setProgress({ done: 0, total: 0 });
    try {
      const out = await syncOfflineLibrary(async (offset, limit) => {
        const res = await api.get<{ tracks: OfflineTrack[]; total: number }>(`/archive?sort=recent&limit=${limit}&offset=${offset}`);
        if (!res.ok || !res.data) throw new Error(res.error || 'دریافت کتابخانه ناموفق بود.');
        return { tracks: res.data.tracks ?? [], total: res.data.total ?? 0 };
      }, (done, total) => setProgress({ done, total }));
      setMsg(`ایندکس آفلاین کامل شد: ${out.stored.toLocaleString('fa-IR')} ترک`);
      await refresh();
    } catch (e) { setMsg((e as Error)?.message || 'همگام‌سازی ناموفق بود.'); }
    setBusy(false); setProgress(null);
  }
  async function clearAll() {
    await clearOfflineLibrary(); setMsg('ایندکس آفلاین پاک شد.'); await refresh();
  }

  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <h1 className="jm-page-title">کتابخانهٔ آفلاین</h1>
        <Link href="/" className="jm-ctl">بازگشت به پلیر</Link>
      </div>
      <p style={{ color: 'var(--muted)' }}>متادیتای کل کتابخانه در مرورگر ذخیره می‌شود تا در حالت آفلاین هم بتوانی مرور و جست‌وجو کنی. فایل‌های صوتی همچنان فقط برای ترک‌های پین‌شده آفلاین در دسترس‌اند.</p>
      <section style={card}>
        <p>ترک‌های ایندکس‌شده: <strong>{count.toLocaleString('fa-IR')}</strong></p>
        <p style={{ color: 'var(--muted)', fontSize: 13 }}>آخرین همگام‌سازی: {lastSync ? new Date(lastSync).toLocaleString('fa-IR') : 'هنوز انجام نشده'}</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" onClick={() => void sync()} disabled={busy}>{busy ? `همگام‌سازی… ${progress ? `${progress.done}/${progress.total}` : ''}` : 'همگام‌سازی کتابخانه برای آفلاین'}</button>
          <button type="button" onClick={() => void clearAll()} disabled={busy} style={btn}>پاک‌کردن ایندکس</button>
        </div>
        {msg && <p role="status" style={{ marginTop: 10 }}>{msg}</p>}
      </section>
      <section style={card}>
        <h2 style={{ marginTop: 0 }}>جست‌وجوی آفلاین</h2>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="جست‌وجو در ایندکس آفلاین…" style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent', color: 'inherit' }} />
        {rows.length === 0 ? <p style={{ color: 'var(--muted)', marginTop: 12 }}>{count === 0 ? 'ابتدا کتابخانه را همگام‌سازی کن.' : 'نتیجه‌ای در ایندکس آفلاین نیست.'}</p> : (
          <ul style={{ listStyle: 'none', padding: 0, marginTop: 12, display: 'grid', gap: 8 }}>
            {rows.map((t) => (
              <li key={t.id} style={{ padding: 10, borderRadius: 10, border: '1px solid var(--border)' }}>
                <Link href={`/track/${t.id}`} style={{ color: 'inherit' }}>{t.title}</Link>
                <span style={{ color: 'var(--muted)' }}> — {t.artistName}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
