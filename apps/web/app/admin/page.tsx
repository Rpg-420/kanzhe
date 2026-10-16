'use client';

/**
 * Admin surface — Persian-first, role-gated (superadmin/editor).
 * Everything here reads real ledgers; every action is a real one.
 */
import { useCallback, useEffect, useState } from 'react';
import { faNum } from '@jamiomusic/core';
import TrackEditor from './TrackEditor';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';

interface SourceRow { key: string; label: string; strategy: string; enabled: boolean; lastRunAt: string | null; totalItems: number; runs: number }
interface JobRow { id: string; source: string; status: string; itemsCount: number; message: string | null; createdAt: string }
interface UserRow { id: string; email: string; displayName: string; role: string }
interface QuarantineRow { id: string; title: string; artistName: string; quarantinedAt: string }
interface DownloadRow { id: string; title: string; artist: string; kind: string; source: string; status: string; streamUrl: string | null; trackId: string | null; error: string | null; createdAt: string }

export default function AdminPage() {
  const [token, setToken] = useState<string | null>(null);
  const [role, setRole] = useState<string>('');
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [editList, setEditList] = useState<Array<{ id: string; title: string; artistName: string; coverUrl: string | null; isFeatured: boolean }>>([]);
  const [quarantine, setQuarantine] = useState<QuarantineRow[]>([]);
  const [downloads, setDownloads] = useState<DownloadRow[]>([]);

  const H = useCallback((): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const load = useCallback(async () => {
    if (!token) return;
    const me = await fetch(`${API}/api/v1/auth/me`, { headers: H() });
    if (!me.ok) { setMsg('نشست منقضی شده — دوباره وارد شو'); return; }
    const my = (await me.json()).user;
    setRole(my.role);
    const src = await fetch(`${API}/api/v1/admin/sources`, { headers: H() });
    if (src.ok) { const d = await src.json(); setSources(d.sources ?? []); setJobs(d.recentJobs ?? []); }
    if (my.role === 'superadmin' || my.role === 'editor') {
      const q = await fetch(`${API}/api/v1/admin/quarantine`, { headers: H() });
      if (q.ok) setQuarantine((await q.json()).items ?? []);
      const dl = await fetch(`${API}/api/v1/admin/downloads`, { headers: H() });
      if (dl.ok) setDownloads((await dl.json()).tasks ?? []);
    }
    if (my.role === 'superadmin') {
      const u = await fetch(`${API}/api/v1/admin/users`, { headers: H() });
      if (u.ok) setUsers((await u.json()).users ?? []);
    }
  }, [token, H]);

  useEffect(() => { setToken(localStorage.getItem('jm_token')); load(); }, [token, load]);

  async function runSource(key: string) {
    setBusy(key); setMsg('');
    const res = await fetch(`${API}/api/v1/admin/sources/${key}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...H() } });
    const data = await res.json();
    setBusy('');
    setMsg(res.ok ? `${key}: ${data.saved} از ${data.seen} ذخیره شد` : (data.error ?? 'خطا'));
    load();
  }

  async function toggleSource(key: string, enabled: boolean) {
    const res = await fetch(`${API}/api/v1/admin/source-config/${key}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ enabled }),
    });
    setMsg(res.ok ? `منبع ${key} ${enabled ? 'فعال' : 'غیرفعال'} شد` : 'خطا');
    load();
  }

  async function discover(kind: 'chart' | 'podcasts', q: string, limit: number) {
    setBusy('discover'); setMsg('');
    const res = await fetch(`${API}/api/v1/admin/downloads/discover`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ kind, q, limit }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? `${faNum(d.discovered)} مورد کشف شد — ${faNum(d.created)} تازه به صف اضافه شد` : (d.error ?? 'خطا'));
    load();
  }

  async function attachStream(id: string, streamUrl: string) {
    setBusy(id); setMsg('');
    const res = await fetch(`${API}/api/v1/admin/downloads/${id}/attach`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ streamUrl }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? 'استریم تأیید و ترک ساخته شد' : (d.error ?? 'خطا'));
    load();
  }

  async function deleteDownload(id: string) {
    await fetch(`${API}/api/v1/admin/downloads/${id}`, { method: 'DELETE', headers: H() });
    load();
  }

  function Form({ path, fields, label }: { path: string; fields: Array<{ name: string; ph: string; type?: string }>; label: string }) {
    return (
      <form onSubmit={async (e) => {
        e.preventDefault();
        const body = Object.fromEntries(new FormData(e.currentTarget));
        const res = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify(body) });
        const d = await res.json().catch(() => ({}));
        setMsg(res.ok ? `${label}: موفق${d.saved !== undefined ? ` — ${faNum(d.saved)} ذخیره` : ''}` : (d.error ?? 'خطا'));
      }} style={formGrid}>
        <b>{label}</b>
        {fields.map((f) => <input key={f.name} name={f.name} placeholder={f.ph} type={f.type ?? 'text'} required style={input} />)}
        <button style={btn}>اجرا</button>
      </form>
    );
  }

  if (!token) return <main id="main" style={wrap}><p style={{ color: 'var(--muted)' }}>برای پنل ادمین ابتدا در صفحهی اصلی وارد شو.</p></main>;

  return (
    <main id="main" style={wrap}>
      <header style={headerRow}>
        <h1 style={{ fontSize: 26, margin: 0 }}>پنل مدیریت</h1>
        <a href="/" style={{ color: 'var(--accent)' }}>← بازگشت به پلیر</a>
      </header>
      {msg && <p style={msgStyle}>{msg}</p>}

      <section style={card}>
        <h2 style={h2}>سلامت منابع + اجرای دستی</h2>
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
          {sources.map((s) => (
            <li key={s.key} style={row}>
              <div style={{ flex: 1 }}>
                <b>{s.label}</b>
                <span style={{ marginInlineStart: 8, fontSize: 12, color: s.enabled ? 'var(--accent)' : '#e05565' }}>
                  {s.enabled ? '● فعال' : '● غیرفعال'}
                </span>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                  {faNum(s.totalItems)} آیتم ذخیرهشده · آخرین اجرا {s.lastRunAt ? new Date(s.lastRunAt).toLocaleString('fa-IR') : '—'}
                </div>
              </div>
              <button style={btnGhost} onClick={() => toggleSource(s.key, !s.enabled)}>
                {s.enabled ? 'غیرفعال کن' : 'فعال کن'}
              </button>
              <button style={btn} disabled={busy === s.key || !s.enabled} onClick={() => runSource(s.key)}>
                {busy === s.key ? 'در حال اجرا…' : 'اجرا'}
              </button>
            </li>
          ))}
          {sources.length === 0 && <li style={{ color: 'var(--muted)' }}>منبعی ثبت نشده</li>}
        </ul>
      </section>

      {(role === 'superadmin' || role === 'editor') && (
        <section style={card}>
          <h2 style={h2}>ورود محتوا</h2>
          <div style={twoCols}>
            <Form path="/api/v1/tracks/import-url" label="افزودن با URL (پروب اجباری)"
              fields={[{ name: 'title', ph: 'عنوان' }, { name: 'artistName', ph: 'هنرمند' }, { name: 'streamUrl', ph: 'URL استریم' }]} />
            <Form path="/api/v1/admin/import-dir" label="ایمپورت پوشهی MP3 محلی"
              fields={[{ name: 'dir', ph: 'مسیر پوشه روی سرور (مثلا C:\\Music\\mp3)' }]} />
          </div>
        </section>
      )}

      {(role === 'superadmin' || role === 'editor') && (
        <section style={card}>
          <h2 style={h2}>کشف و صف دانلود</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            کشف چیزی را پخشپذیر نمیکند — آیتمها فقط به صف میروند؛ تا وقتی استریم واقعی وصل و پروب نشود، ترکی ساخته نمیشود.
          </p>
          <form onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            discover((fd.get('kind') as 'chart' | 'podcasts') ?? 'chart', String(fd.get('q') ?? ''), Number(fd.get('limit') ?? 20));
          }} style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            <select name="kind" style={{ ...input, maxWidth: 200 }} defaultValue="chart">
              <option value="chart">چارت Deezer</option>
              <option value="podcasts">پادکست iTunes</option>
            </select>
            <input name="q" placeholder="عبارت جستوجو (برای پادکست)" style={input} />
            <input name="limit" type="number" defaultValue={20} min={1} max={100} style={{ ...input, maxWidth: 90 }} />
            <button style={btn} disabled={busy === 'discover'}>{busy === 'discover' ? '…' : 'کشف'}</button>
          </form>
          <div style={{ display: 'grid', gap: 8 }}>
            {downloads.map((d) => (
              <div key={d.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 10 }}>
                <div style={row}>
                  <div style={{ flex: 1 }}>
                    <b>{d.title}</b> — <span style={{ color: 'var(--muted)' }}>{d.artist}</span>
                    <span style={{ marginInlineStart: 8, fontSize: 12, color: d.status === 'DONE' ? 'var(--accent)' : d.status === 'FAILED' ? '#e05565' : 'var(--muted)' }}>
                      {d.status} · {d.source}
                    </span>
                    {d.error && <div style={{ color: '#e05565', fontSize: 12 }}>{d.error}</div>}
                  </div>
                  <button style={btnGhost} onClick={() => deleteDownload(d.id)}>حذف</button>
                </div>
                {d.status !== 'DONE' && (
                  <form onSubmit={(e) => { e.preventDefault(); const u = new FormData(e.currentTarget).get('streamUrl') as string; if (u) attachStream(d.id, u); }} style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <input name="streamUrl" placeholder="URL استریم واقعی (mp3/m4a)" style={input} />
                    <button style={btn} disabled={busy === d.id}>{busy === d.id ? '…' : 'وصل و پروب'}</button>
                  </form>
                )}
              </div>
            ))}
            {downloads.length === 0 && <span style={{ color: 'var(--muted)' }}>صف خالی است</span>}
          </div>
        </section>
      )}

      <section style={card}>
        <h2 style={h2}>دفتر اجراها (۲۰ مورد اخیر)</h2>
        <table style={table}>
          <thead><tr><th style={th}>منبع</th><th style={th}>وضعیت</th><th style={th}>آیتم</th><th style={th}>پیام</th><th style={th}>زمان</th></tr></thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id}>
                <td style={td}>{j.source}</td>
                <td style={{ ...td, color: j.status === 'COMPLETED' ? 'var(--accent)' : j.status === 'FAILED' ? '#e05565' : 'inherit' }}>{j.status}</td>
                <td style={td}>{faNum(j.itemsCount)}</td>
                <td style={td}>{j.message ?? '—'}</td>
                <td style={td}>{new Date(j.createdAt).toLocaleString('fa-IR')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {role === 'superadmin' && (
        <section style={card}>
          <h2 style={h2}>کاربران ({faNum(users.length)})</h2>
          <table style={table}>
            <thead><tr><th style={th}>نام</th><th style={th}>ایمیل</th><th style={th}>نقش</th></tr></thead>
            <tbody>{users.map((u) => (
              <tr key={u.id}><td style={td}>{u.displayName}</td><td style={td}>{u.email}</td><td style={td}>{u.role}</td></tr>
            ))}</tbody>
          </table>
        </section>
      )}

      <section style={card}>
        <h2 style={h2}>ویرایش ترکها</h2>
        <form onSubmit={async (e) => {
          e.preventDefault();
          const q = new FormData(e.currentTarget).get('q') as string;
          const found = await fetch(`${API}/api/v1/tracks?q=${encodeURIComponent(q)}`).then((r) => r.json());
          setEditList(found.tracks ?? []);
        }} style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          <input name="q" placeholder="جستوجو برای ویرایش…" style={input} />
          <button style={btn}>بیاب</button>
        </form>
        <div style={{ display: 'grid', gap: 8 }}>
          {editList.map((t) => (
            <TrackEditor key={t.id} t={t} token={token!} H={H} />
          ))}
        </div>
      </section>

      {(role === 'superadmin' || role === 'editor') && (
        <section style={card}>
          <h2 style={h2}>قرنطینه ({faNum(quarantine.length)})</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            حذف در این پنل واقعاً پاک نمیکند — ردیف کامل در سرور ذخیره و از اینجا قابل بازیابی است.
          </p>
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
            {quarantine.map((q) => (
              <li key={q.id} style={row}>
                <span><b>{q.title}</b> — <span style={{ color: 'var(--muted)' }}>{q.artistName}</span></span>
                <button style={btnGhost} onClick={async () => {
                  const res = await fetch(`${API}/api/v1/admin/quarantine/${q.id}/restore`, { method: 'POST', headers: H() });
                  const d = await res.json().catch(() => ({}));
                  setMsg(res.ok ? 'بازیابی شد' : (d.error ?? 'خطا'));
                  load();
                }}>بازیابی</button>
              </li>
            ))}
            {quarantine.length === 0 && <li style={{ color: 'var(--muted)' }}>خالی است</li>}
          </ul>
        </section>
      )}

      <p style={{ color: 'var(--muted)', fontSize: 12 }}>
        فقط اعداد واقعی از جدولها — هیچ metric ساختگیای در این پنل ممنوع است.
      </p>
    </main>
  );
}

const wrap: React.CSSProperties = { maxWidth: 920, marginInline: 'auto', padding: '36px 20px' };
const headerRow: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 18px', marginBottom: 16 };
const h2: React.CSSProperties = { fontSize: 17, margin: '0 0 10px' };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '8px 16px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontFamily: 'inherit' };
const input: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 8, padding: '8px 12px', fontFamily: 'inherit', width: '100%' };
const msgStyle: React.CSSProperties = { color: 'var(--accent)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
const table: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 13 };
const th: React.CSSProperties = { textAlign: 'start', color: 'var(--muted)', padding: '6px 8px', borderBottom: '1px solid var(--border)' };
const td: React.CSSProperties = { padding: '6px 8px', borderBottom: '1px solid var(--border)', direction: 'ltr', textAlign: 'start' };
const row: React.CSSProperties = { display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', padding: '8px 0' };
const twoCols: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 };
const formGrid: React.CSSProperties = { display: 'grid', gap: 8 };
