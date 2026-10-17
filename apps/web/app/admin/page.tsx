'use client';

/**
 * Admin surface — Persian-first, role-gated (superadmin/editor).
 * Everything here reads real ledgers; every action is a real one.
 */
import { useCallback, useEffect, useState } from 'react';
import { faNum } from '@jamiomusic/core';
import { LocaleToggle } from '../i18n';
import TrackEditor from './TrackEditor';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';

interface SourceRow { key: string; label: string; strategy: string; enabled: boolean; lastRunAt: string | null; totalItems: number; runs: number }
interface JobRow { id: string; source: string; status: string; itemsCount: number; message: string | null; createdAt: string }
interface UserRow { id: string; email: string; displayName: string; role: string }
interface QuarantineRow { id: string; title: string; artistName: string; quarantinedAt: string }
interface DownloadRow { id: string; title: string; artist: string; kind: string; source: string; status: string; streamUrl: string | null; trackId: string | null; error: string | null; attempts: number; nextAttemptAt: string | null; fulfilledAt: string | null; createdAt: string }
interface ApiKeyRow { id: string; name: string; prefix: string; scopes: string[]; lastUsedAt: string | null; revokedAt: string | null; createdAt: string }
interface WebhookRow { id: string; url: string; events: string[]; enabled: boolean; lastStatus: number | null; lastDeliveryAt: string | null; createdAt: string }
interface AuditRow { id: string; actorEmail: string | null; action: string; targetType: string | null; targetId: string | null; createdAt: string }
interface DeliveryRow { id: string; event: string; status: string; attempts: number; responseStatus: number | null; error: string | null; nextAttemptAt: string | null; createdAt: string; webhook?: { url: string } }
interface BackupRow { name: string; bytes: number; createdAt: string }
interface ScheduledJobRow { id: string; name: string; type: string; payload: { key?: string; limit?: number } | null; intervalMinutes: number; enabled: boolean; lastRunAt: string | null; nextRunAt: string | null; lastStatus: string | null; lastMessage: string | null }
interface DupTrack { id: string; title: string; artistName: string; source: string; bitrate: number; hasStream: boolean; plays: number; likes: number; inPlaylists: number }
interface DupCluster { key: string; confidence: string; tracks: DupTrack[] }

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
  const [apiKeys, setApiKeys] = useState<ApiKeyRow[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookRow[]>([]);
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [newKey, setNewKey] = useState('');
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [auditDays, setAuditDays] = useState(0);
  const [deadDeliveries, setDeadDeliveries] = useState<DeliveryRow[]>([]);
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [schedJobs, setSchedJobs] = useState<ScheduledJobRow[]>([]);
  const [dups, setDups] = useState<DupCluster[]>([]);
  const [mine, setMine] = useState<Record<string, string[]>>({});
  const canRead = (m: string) => (mine[m] ?? []).includes('read');
  const canWrite = (m: string) => (mine[m] ?? []).includes('write');

  const H = useCallback((): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const load = useCallback(async () => {
    if (!token) return;
    const me = await fetch(`${API}/api/v1/auth/me`, { headers: H() });
    if (!me.ok) { setMsg('نشست منقضی شده — دوباره وارد شو'); return; }
    const my = (await me.json()).user;
    setRole(my.role);
    const aclRes = await fetch(`${API}/api/v1/admin/acl`, { headers: H() });
    const perms: Record<string, string[]> = aclRes.ok ? ((await aclRes.json()).mine ?? {}) : {};
    setMine(perms);
    const can = (m: string, a: string) => (perms[m] ?? []).includes(a);
    if (can('sources', 'read')) {
      const src = await fetch(`${API}/api/v1/admin/sources`, { headers: H() });
      if (src.ok) { const d = await src.json(); setSources(d.sources ?? []); setJobs(d.recentJobs ?? []); }
    }
    if (can('tracks', 'read')) {
      const q = await fetch(`${API}/api/v1/admin/quarantine`, { headers: H() });
      if (q.ok) setQuarantine((await q.json()).items ?? []);
    }
    if (can('downloads', 'read')) {
      const dl = await fetch(`${API}/api/v1/admin/downloads`, { headers: H() });
      if (dl.ok) setDownloads((await dl.json()).tasks ?? []);
    }
    if (can('keys', 'read')) {
      const ak = await fetch(`${API}/api/v1/admin/api-keys`, { headers: H() });
      if (ak.ok) setApiKeys((await ak.json()).keys ?? []);
    }
    if (can('webhooks', 'read')) {
      const wh = await fetch(`${API}/api/v1/admin/webhooks`, { headers: H() });
      if (wh.ok) setWebhooks((await wh.json()).webhooks ?? []);
      const dd = await fetch(`${API}/api/v1/admin/webhooks/deliveries/dead?limit=20`, { headers: H() });
      if (dd.ok) setDeadDeliveries((await dd.json()).deliveries ?? []);
    }
    if (can('config', 'read')) {
      const cf = await fetch(`${API}/api/v1/admin/config`, { headers: H() });
      if (cf.ok) setFlags((await cf.json()).flags ?? {});
    }
    if (can('audit', 'read')) {
      const au = await fetch(`${API}/api/v1/admin/audit?limit=50`, { headers: H() });
      if (au.ok) setAudit((await au.json()).entries ?? []);
      const rt = await fetch(`${API}/api/v1/admin/audit/retention`, { headers: H() });
      if (rt.ok) setAuditDays((await rt.json()).days ?? 0);
    }
    if (can('users', 'read')) {
      const u = await fetch(`${API}/api/v1/admin/users`, { headers: H() });
      if (u.ok) setUsers((await u.json()).users ?? []);
    }
    if (can('backup', 'read')) {
      const b = await fetch(`${API}/api/v1/admin/backups`, { headers: H() });
      if (b.ok) setBackups((await b.json()).backups ?? []);
    }
    if (can('jobs', 'read')) {
      const jb = await fetch(`${API}/api/v1/admin/jobs`, { headers: H() });
      if (jb.ok) setSchedJobs((await jb.json()).jobs ?? []);
    }
    if (can('tracks', 'read')) {
      const dp = await fetch(`${API}/api/v1/admin/duplicates`, { headers: H() });
      if (dp.ok) setDups((await dp.json()).clusters ?? []);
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

  async function retryDownload(id: string) {
    const res = await fetch(`${API}/api/v1/admin/downloads/${id}/retry`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? `تلاش ${faNum(d.task?.attempts ?? 0)} ثبت شد` : (d.error ?? 'خطا'));
    load();
  }

  async function fulfilDownloads() {
    setBusy('fulfil'); setMsg('');
    const res = await fetch(`${API}/api/v1/admin/downloads/fulfil`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? `${faNum(d.fulfilled ?? 0)} کار از آرشیو تکمیل شد` : (d.error ?? 'خطا'));
    load();
  }

  async function createApiKey(name: string, scopes: string) {
    const res = await fetch(`${API}/api/v1/admin/api-keys`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() },
      body: JSON.stringify({ name, scopes: scopes.split(',').map((s) => s.trim()).filter(Boolean) }),
    });
    const d = await res.json().catch(() => ({}));
    if (res.ok) { setNewKey(d.apiKey); setMsg('کلید ساخته شد — همین حالا کپی کن؛ دیگر نمایش داده نمیشود.'); }
    else setMsg(d.error ?? 'خطا');
    load();
  }

  async function revokeApiKey(id: string) {
    await fetch(`${API}/api/v1/admin/api-keys/${id}`, { method: 'DELETE', headers: H() });
    setMsg('کلید باطل شد'); load();
  }

  async function createWebhook(url: string, secret: string, events: string) {
    const res = await fetch(`${API}/api/v1/admin/webhooks`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() },
      body: JSON.stringify({ url, secret, events: events.split(',').map((s) => s.trim()).filter(Boolean) }),
    });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? 'وبهوک ثبت شد' : (d.error ?? 'خطا'));
    load();
  }

  async function testWebhook(id: string) {
    setBusy(id);
    const res = await fetch(`${API}/api/v1/admin/webhooks/${id}/test`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? `ارسال موفق (${d.status})` : `ارسال ناموفق (${d.status ?? '—'})`);
    load();
  }

  async function deleteWebhook(id: string) {
    await fetch(`${API}/api/v1/admin/webhooks/${id}`, { method: 'DELETE', headers: H() });
    load();
  }

  async function retryDelivery(id: string) {
    setBusy(id);
    const res = await fetch(`${API}/api/v1/admin/webhooks/deliveries/${id}/retry`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? `تلاش مجدد: ${d.status === 0 ? 'باز هم ناموفق' : 'موفق (' + d.status + ')'}` : (d.error ?? 'خطا'));
    load();
  }

  async function retryDueDeliveries() {
    const res = await fetch(`${API}/api/v1/admin/webhooks/deliveries/retry-due`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? `تلاش مجدد برای ${faNum(d.retried ?? 0)} تحویل` : (d.error ?? 'خطا'));
    load();
  }

  async function exportAudit() {
    const res = await fetch(`${API}/api/v1/admin/audit/export?limit=1000`, { headers: H() });
    if (!res.ok) { setMsg('خطا در خروجی'); return; }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jamio-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function saveRetention() {
    const res = await fetch(`${API}/api/v1/admin/audit/retention`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ days: auditDays }),
    });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? `نگه‌داشت گزارش: ${d.days ? `${faNum(d.days)} روز` : 'همیشه'}` : (d.error ?? 'خطا'));
    load();
  }

  async function purgeAuditNow() {
    const res = await fetch(`${API}/api/v1/admin/audit/purge`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? `حذف شد: ${faNum(d.purged)} رویداد قدیمی` : (d.error ?? 'خطا'));
    load();
  }

  async function createBackup() {
    setBusy('backup');
    const res = await fetch(`${API}/api/v1/admin/backups`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? `پشتیبان ساخته شد: ${d.file}` : (d.error ?? 'خطا'));
    load();
  }

  async function downloadBackup(name: string) {
    const res = await fetch(`${API}/api/v1/admin/backups/${name}`, { headers: H() });
    if (!res.ok) { setMsg('خطا در دانلود'); return; }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function createJob(name: string, type: string, key: string, intervalMinutes: number) {
    const payload = type === 'source.run' ? { key: key.trim(), limit: 15 } : undefined;
    const res = await fetch(`${API}/api/v1/admin/jobs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() },
      body: JSON.stringify({ name, type, payload, intervalMinutes }),
    });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? 'کار زمانبندیشده ثبت شد' : (d.error ?? 'خطا'));
    load();
  }

  async function runJob(id: string) {
    setBusy(id);
    const res = await fetch(`${API}/api/v1/admin/jobs/${id}/run`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? `اجرا شد: ${d.outcome?.message ?? ''}` : (d.error ?? 'خطا'));
    load();
  }

  async function toggleJob(id: string, enabled: boolean) {
    await fetch(`${API}/api/v1/admin/jobs/${id}/toggle`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ enabled }) });
    load();
  }

  async function deleteJob(id: string) {
    await fetch(`${API}/api/v1/admin/jobs/${id}`, { method: 'DELETE', headers: H() });
    setMsg('کار حذف شد');
    load();
  }

  async function genAutoPlaylists() {
    setBusy('gen');
    const res = await fetch(`${API}/api/v1/admin/playlists/generate`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    const made = (d.generated ?? []) as Array<{ title: string }>;
    setMsg(res.ok ? (made.length ? `ساخته شد: ${made.map((m) => m.title).join('، ')}` : 'پخش کافی در بازه نبود') : (d.error ?? 'خطا'));
  }

  async function mergeCluster(cluster: DupCluster, keepId: string) {
    const mergeIds = cluster.tracks.filter((t) => t.id !== keepId).map((t) => t.id);
    setBusy(keepId);
    const res = await fetch(`${API}/api/v1/admin/duplicates/merge`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() },
      body: JSON.stringify({ keepId, mergeIds }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? `ادغام شد — ${faNum(d.merged)} تِرک به «${d.keep?.title}»` : (d.error ?? 'خطا'));
    load();
  }

  async function toggleFlag(key: string, value: boolean) {
    const res = await fetch(`${API}/api/v1/admin/config/${key}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ value }),
    });
    setMsg(res.ok ? `تنظیم ${key} بهروزرسانی شد` : 'خطا');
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
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <LocaleToggle style={btnGhost} />
          <a href="/" style={{ color: 'var(--accent)' }}>← بازگشت به پلیر</a>
        </span>
      </header>
      {msg && <p style={msgStyle}>{msg}</p>}
      <p style={{ color: 'var(--muted)', fontSize: 12 }}>
        نقش: <b style={{ direction: 'ltr' }}>{role || '—'}</b> — ماژولهای قابل‌خواندن:{' '}
        {Object.keys(mine).filter((m) => (mine[m] ?? []).includes('read')).join('، ') || '—'}
      </p>

      {canRead('sources') && (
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
              {canWrite('sources') && (
                <>
                  <button style={btnGhost} onClick={() => toggleSource(s.key, !s.enabled)}>
                    {s.enabled ? 'غیرفعال کن' : 'فعال کن'}
                  </button>
                  <button style={btn} disabled={busy === s.key || !s.enabled} onClick={() => runSource(s.key)}>
                    {busy === s.key ? 'در حال اجرا…' : 'اجرا'}
                  </button>
                </>
              )}
            </li>
          ))}
          {sources.length === 0 && <li style={{ color: 'var(--muted)' }}>منبعی ثبت نشده</li>}
        </ul>
      </section>
      )}

      {canWrite('ingest') && (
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

      {canRead('downloads') && (
        <section style={card}>
          <div style={headerRow}>
            <h2 style={{ ...h2, margin: 0 }}>کشف و صف دانلود</h2>
            {canWrite('downloads') && (
              <button style={btnGhost} onClick={fulfilDownloads} disabled={busy === 'fulfil'}>
                {busy === 'fulfil' ? '…' : 'تکمیل خودکار از آرشیو'}
              </button>
            )}
          </div>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 8 }}>
            کشف چیزی را پخشپذیر نمیکند — آیتمها فقط به صف میروند؛ تا وقتی استریم واقعی وصل و پروب نشود، ترکی ساخته نمیشود.
            «تکمیل خودکار» فقط کاری را میبندد که عنوان و هنرمندش همین حالا در آرشیو موجود است.
          </p>
          <form onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            discover((fd.get('kind') as 'chart' | 'podcasts') ?? 'chart', String(fd.get('q') ?? ''), Number(fd.get('limit') ?? 20));
          }} style={{ display: canWrite('downloads') ? 'flex' : 'none', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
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
                    {d.attempts > 0 && (
                      <span style={{ marginInlineStart: 8, fontSize: 12, color: 'var(--muted)' }}>
                        · تلاش {faNum(d.attempts)}{d.nextAttemptAt ? ` · بعدی ${new Date(d.nextAttemptAt).toLocaleString('fa-IR')}` : ''}
                      </span>
                    )}
                    {d.error && <div style={{ color: '#e05565', fontSize: 12 }}>{d.error}</div>}
                  </div>
                  {canWrite('downloads') && d.status !== 'DONE' && (
                    <button style={btnGhost} onClick={() => retryDownload(d.id)}>تلاش مجدد</button>
                  )}
                  {canWrite('downloads') && <button style={btnGhost} onClick={() => deleteDownload(d.id)}>حذف</button>}
                </div>
                {canWrite('downloads') && d.status !== 'DONE' && (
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

      {canRead('config') && (
        <section style={card}>
          <h2 style={h2}>پرچمهای تنظیمات (بدون ریاستارت)</h2>
          <div style={row}>
            <span>ثبتنام کاربران ({flags.registrationEnabled ? 'فعال' : 'غیرفعال'})</span>
            {canWrite('config') && (
              <button style={btnGhost} onClick={() => toggleFlag('registrationEnabled', !flags.registrationEnabled)}>
                {flags.registrationEnabled ? 'غیرفعال کن' : 'فعال کن'}
              </button>
            )}
          </div>
        </section>
      )}

      {canRead('keys') && (
        <section style={card}>
          <h2 style={h2}>کلیدهای API (رباتها)</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            کلید فقط یکبار نمایش داده میشود و بهصورت هش ذخیره میگردد. با هدر <code>x-api-key</code> احراز هویت میکند، اما نقشش «bot» است و به مسیرهای ادمین دسترسی ندارد.
          </p>
          {newKey && <p style={{ ...msgStyle, direction: 'ltr', wordBreak: 'break-all' }}>{newKey}</p>}
          <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); createApiKey(String(fd.get('name') ?? ''), String(fd.get('scopes') ?? 'read')); }} style={{ display: canWrite('keys') ? 'flex' : 'none', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
            <input name="name" placeholder="نام کلید (مثلا telegram-bot)" style={input} required />
            <input name="scopes" placeholder="scopes (read,write)" defaultValue="read" style={{ ...input, maxWidth: 200 }} />
            <button style={btn}>ساخت کلید</button>
          </form>
          <table style={table}>
            <thead><tr><th style={th}>نام</th><th style={th}>پیشوند</th><th style={th}>آخرین استفاده</th><th style={th}>وضعیت</th><th style={th}></th></tr></thead>
            <tbody>{apiKeys.map((k) => (
              <tr key={k.id}>
                <td style={td}>{k.name}</td>
                <td style={{ ...td, direction: 'ltr' }}>{k.prefix}…</td>
                <td style={td}>{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString('fa-IR') : '—'}</td>
                <td style={{ ...td, color: k.revokedAt ? '#e05565' : 'var(--accent)' }}>{k.revokedAt ? 'باطل' : 'فعال'}</td>
                <td style={td}>{canWrite('keys') && !k.revokedAt && <button style={btnGhost} onClick={() => revokeApiKey(k.id)}>باطل کن</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </section>
      )}

      {canRead('webhooks') && (
        <section style={card}>
          <h2 style={h2}>وبهوکها</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            پس از هر اجرای منبع، رویداد <code>ingest.completed</code> به این آدرسها POST میشود؛ بدنه با <code>X-Jamio-Signature</code> (HMAC-SHA256) امضا میشود.
          </p>
          <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); createWebhook(String(fd.get('url') ?? ''), String(fd.get('secret') ?? ''), String(fd.get('events') ?? '')); }} style={{ display: canWrite('webhooks') ? 'flex' : 'none', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
            <input name="url" placeholder="https://example.com/hook" style={input} required />
            <input name="secret" placeholder="secret (اختیاری)" style={{ ...input, maxWidth: 200 }} />
            <input name="events" placeholder="events" defaultValue="ingest.completed,download.fulfilled" style={{ ...input, maxWidth: 320 }} />
            <button style={btn}>افزودن</button>
          </form>
          <table style={table}>
            <thead><tr><th style={th}>آدرس</th><th style={th}>آخرین وضعیت</th><th style={th}></th></tr></thead>
            <tbody>{webhooks.map((w) => (
              <tr key={w.id}>
                <td style={{ ...td, direction: 'ltr' }}>{w.url}</td>
                <td style={{ ...td, color: w.lastStatus && w.lastStatus >= 200 && w.lastStatus < 300 ? 'var(--accent)' : '#e05565' }}>
                  {w.lastStatus === null ? 'ارسال نشده' : String(w.lastStatus)}
                </td>
                <td style={td}>
                  {canWrite('webhooks') && <button style={btnGhost} disabled={busy === w.id} onClick={() => testWebhook(w.id)}>{busy === w.id ? '…' : 'تست'}</button>}{' '}
                  {canWrite('webhooks') && <button style={btnGhost} onClick={() => deleteWebhook(w.id)}>حذف</button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
          <div style={{ marginTop: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <b>صف ناموفق (DLQ) — {faNum(deadDeliveries.length)}</b>
              {canWrite('webhooks') && <button style={btnGhost} onClick={retryDueDeliveries}>تلاش مجدد همهٔ سررسیده‌ها</button>}
            </div>
            <table style={table}>
              <thead><tr><th style={th}>رویداد</th><th style={th}>آدرس</th><th style={th}>تلاش</th><th style={th}>خطا</th><th style={th}></th></tr></thead>
              <tbody>{deadDeliveries.map((d) => (
                <tr key={d.id}>
                  <td style={{ ...td, direction: 'ltr' }}>{d.event}</td>
                  <td style={{ ...td, direction: 'ltr' }}>{d.webhook?.url ?? '—'}</td>
                  <td style={td}>{faNum(d.attempts)}</td>
                  <td style={td}>{d.error ?? '—'}</td>
                  <td style={td}>{canWrite('webhooks') && <button style={btnGhost} disabled={busy === d.id} onClick={() => retryDelivery(d.id)}>{busy === d.id ? '…' : 'تلاش مجدد'}</button>}</td>
                </tr>
              ))}</tbody>
            </table>
            {deadDeliveries.length === 0 && <span style={{ color: 'var(--muted)' }}>تحویل ناموفقی نیست</span>}
          </div>
        </section>
      )}

      {canRead('sources') && (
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
      )}

      {canRead('users') && (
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

      {canWrite('tracks') && (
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
      )}

      {canRead('tracks') && (
        <section style={card}>
          <h2 style={h2}>قرنطینه ({faNum(quarantine.length)})</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            حذف در این پنل واقعاً پاک نمیکند — ردیف کامل در سرور ذخیره و از اینجا قابل بازیابی است.
          </p>
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
            {quarantine.map((q) => (
              <li key={q.id} style={row}>
                <span><b>{q.title}</b> — <span style={{ color: 'var(--muted)' }}>{q.artistName}</span></span>
                {canWrite('tracks') && (
                <button style={btnGhost} onClick={async () => {
                  const res = await fetch(`${API}/api/v1/admin/quarantine/${q.id}/restore`, { method: 'POST', headers: H() });
                  const d = await res.json().catch(() => ({}));
                  setMsg(res.ok ? 'بازیابی شد' : (d.error ?? 'خطا'));
                  load();
                }}>بازیابی</button>
                )}
              </li>
            ))}
            {quarantine.length === 0 && <li style={{ color: 'var(--muted)' }}>خالی است</li>}
          </ul>
        </section>
      )}

      {canRead('tracks') && (
        <section style={card}>
          <h2 style={h2}>تکراری‌های احتمالی ({faNum(dups.length)})</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            گروه‌هایی با اسکلت «نام + خواننده» یکسان (تفاوت نگارش/نقطه‌گذاری). ادغام دستی و ثبت‌شده است — ارجاع‌ها (پخش/لایک/لیست/اتاق) به تِرک نگه‌داشته‌شده منتقل می‌شوند.
          </p>
          {dups.length === 0 && <span style={{ color: 'var(--muted)' }}>تکراری‌ای پیدا نشد</span>}
          {dups.map((c) => (
            <div key={c.key} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
              <table style={table}>
                <thead><tr><th style={th}>عنوان</th><th style={th}>خواننده</th><th style={th}>منبع</th><th style={th}>نرخ</th><th style={th}>پخش/لایک/لیست</th><th style={th}></th></tr></thead>
                <tbody>{c.tracks.map((t) => (
                  <tr key={t.id}>
                    <td style={td}>{t.title}</td>
                    <td style={td}>{t.artistName}</td>
                    <td style={{ ...td, direction: 'ltr' }}>{t.source}</td>
                    <td style={td}>{t.hasStream ? `${faNum(t.bitrate)}k` : '—'}</td>
                    <td style={td}>{faNum(t.plays)}/{faNum(t.likes)}/{faNum(t.inPlaylists)}</td>
                    <td style={td}>
                      {canWrite('tracks') && (
                        <button style={btnGhost} disabled={busy === t.id} onClick={() => mergeCluster(c, t.id)}>
                          {busy === t.id ? '…' : 'نگه‌دار و بقیه را ادغام کن'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ))}
        </section>
      )}

      {canRead('backup') && (
        <section style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={h2}>پشتیبان‌ها ({faNum(backups.length)})</h2>
            {canWrite('backup') && (
              <button style={btnGhost} onClick={createBackup} disabled={busy === 'backup'}>
                {busy === 'backup' ? '…' : 'ساخت پشتیبان'}
              </button>
            )}
          </div>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            یک JSON از محتوا و حساب‌ها روی سرور ذخیره می‌شود (بدون نشست‌ها، کلیدهای API و راز وبهوک). فقط سوپرادمین.
          </p>
          <table style={table}>
            <thead><tr><th style={th}>فایل</th><th style={th}>حجم</th><th style={th}>زمان</th><th style={th}></th></tr></thead>
            <tbody>{backups.map((b) => (
              <tr key={b.name}>
                <td style={{ ...td, direction: 'ltr' }}>{b.name}</td>
                <td style={td}>{faNum(Math.max(1, Math.round(b.bytes / 1024)))} KB</td>
                <td style={td}>{new Date(b.createdAt).toLocaleString('fa-IR')}</td>
                <td style={td}><button style={btnGhost} onClick={() => downloadBackup(b.name)}>دانلود</button></td>
              </tr>
            ))}</tbody>
          </table>
          {backups.length === 0 && <span style={{ color: 'var(--muted)' }}>پشتیبانی ساخته نشده</span>}
        </section>
      )}

      {canRead('jobs') && (
        <section style={card}>
          <h2 style={h2}>کارهای زمان‌بندی‌شده ({faNum(schedJobs.length)})</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            زمان‌بند درون‌فرایندی هر دقیقه کارهای سررسیده را اجرا می‌کند (اجرای منبع، پشتیبان). فاصله بر حسب دقیقه است.
          </p>
          {canWrite('tracks') && (
            <button style={{ ...btnGhost, marginBottom: 10 }} onClick={genAutoPlaylists} disabled={busy === 'gen'}>
              {busy === 'gen' ? '…' : 'تولید پلی‌لیست خودکار (هفتگی/ماهانه)'}
            </button>
          )}
          {canWrite('jobs') && (
            <form onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              createJob(String(fd.get('name') ?? ''), String(fd.get('type') ?? 'source.run'), String(fd.get('key') ?? ''), Number(fd.get('interval') ?? 360));
              e.currentTarget.reset();
            }} style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
              <input name="name" placeholder="نام (مثلا اجرای شبانه)" style={input} required />
              <select name="type" defaultValue="source.run" style={{ ...input, maxWidth: 220 }}>
                <option value="source.run">اجرای منبع</option>
                <option value="backup">پشتیبان</option>
                <option value="playlist.generate">تولید پلی‌لیست خودکار</option>
              </select>
              <input name="key" placeholder="source key (برای اجرای منبع)" style={input} />
              <input name="interval" type="number" min={5} defaultValue={360} style={{ ...input, maxWidth: 150 }} />
              <button style={btn}>افزودن</button>
            </form>
          )}
          <table style={table}>
            <thead><tr><th style={th}>نام</th><th style={th}>نوع</th><th style={th}>فاصله</th><th style={th}>آخرین اجرا</th><th style={th}>وضعیت</th><th style={th}></th></tr></thead>
            <tbody>{schedJobs.map((j) => (
              <tr key={j.id}>
                <td style={td}>{j.name}</td>
                <td style={{ ...td, direction: 'ltr' }}>{j.type}{j.payload?.key ? ` (${j.payload.key})` : ''}</td>
                <td style={td}>{faNum(j.intervalMinutes)} د</td>
                <td style={td}>{j.lastRunAt ? new Date(j.lastRunAt).toLocaleString('fa-IR') : '—'}</td>
                <td style={{ ...td, color: j.lastStatus === 'OK' ? 'var(--accent)' : j.lastStatus === 'FAILED' ? '#e05565' : 'var(--muted)' }}>
                  {j.enabled ? '' : 'غیرفعال — '}{j.lastStatus ?? '—'}
                </td>
                <td style={td}>
                  {canWrite('jobs') && (
                    <>
                      <button style={btnGhost} disabled={busy === j.id} onClick={() => runJob(j.id)}>{busy === j.id ? '…' : 'اجرا'}</button>{' '}
                      <button style={btnGhost} onClick={() => toggleJob(j.id, !j.enabled)}>{j.enabled ? 'غیرفعال' : 'فعال'}</button>{' '}
                      <button style={btnGhost} onClick={() => deleteJob(j.id)}>حذف</button>
                    </>
                  )}
                </td>
              </tr>
            ))}</tbody>
          </table>
          {schedJobs.length === 0 && <span style={{ color: 'var(--muted)' }}>کاری ثبت نشده</span>}
        </section>
      )}

      {canRead('audit') && (
        <section style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={h2}>گزارش رویدادها ({faNum(audit.length)})</h2>
            <button style={btnGhost} onClick={exportAudit}>خروجی CSV</button>
          </div>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            هر تغییر ادمین با کنشگر و هدف ثبت میشود — ۵۰ مورد اخیر.
          </p>
          <table style={table}>
            <thead><tr><th style={th}>زمان</th><th style={th}>کنشگر</th><th style={th}>عملیات</th><th style={th}>هدف</th></tr></thead>
            <tbody>{audit.map((a) => (
              <tr key={a.id}>
                <td style={td}>{new Date(a.createdAt).toLocaleString('fa-IR')}</td>
                <td style={{ ...td, direction: 'ltr' }}>{a.actorEmail ?? '—'}</td>
                <td style={{ ...td, direction: 'ltr' }}>{a.action}</td>
                <td style={{ ...td, direction: 'ltr' }}>{a.targetType ? `${a.targetType}:${(a.targetId ?? '').slice(0, 8)}` : '—'}</td>
              </tr>
            ))}</tbody>
          </table>
          {audit.length === 0 && <span style={{ color: 'var(--muted)' }}>هنوز رویدادی ثبت نشده</span>}
          {canWrite('audit') && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
              <label style={{ fontSize: 13, color: 'var(--muted)' }}>نگه‌داشت گزارش (روز، ۰ = همیشه):</label>
              <input type="number" min={0} value={auditDays} onChange={(e) => setAuditDays(Number(e.target.value))} style={{ ...input, width: 90 }} />
              <button style={btnGhost} onClick={saveRetention}>ذخیره</button>
              <button style={btnGhost} onClick={purgeAuditNow}>حذف قدیمی‌ها</button>
            </div>
          )}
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
