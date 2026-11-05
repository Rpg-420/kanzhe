'use client';

/**
 * Admin surface — role-gated (superadmin/editor).
 * Everything here reads real ledgers; every action is a real one.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { LocaleToggle, useLocale } from '../i18n';
import type { MessageKey } from '@jamiomusic/core';
import TrackEditor from './TrackEditor';
import { API, authHeaders } from '../api';

// Admin talks to the API with raw fetch on purpose: exports answer with a Blob,
// several endpoints read the status code itself, and none of that fits the
// JSON-only client. The base URL and the token still come from app/api.ts.

interface SourceRow { key: string; label: string; strategy: string; enabled: boolean; lastRunAt: string | null; totalItems: number; runs: number }
interface JobRow { id: string; source: string; status: string; itemsCount: number; message: string | null; createdAt: string }
interface UserRow { id: string; email: string; displayName: string; role: string; followers: number; following: number }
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
interface Analytics {
  totals: { users: number; tracks: number; artists: number; playlists: number; rooms: number; plays: number; follows: number };
  windows: { today: number; last7d: number; last30d: number };
  activeUsers7d: number;
  topTracks: Array<{ id: string; title: string; artistName: string; coverUrl: string | null; plays: number }>;
  topArtists: Array<{ name: string; plays: number; tracks: number }>;
  sources: Array<{ source: string; tracks: number; plays: number }>;
  byDay: Array<{ day: string; plays: number }>;
}

export default function AdminPage() {
  const { t: tr, num, date, dateTime } = useLocale();
  /** Callbacks below run outside render; this keeps them on the live translator. */
  const trRef = useRef(tr);
  trRef.current = tr;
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
  const [editHookId, setEditHookId] = useState('');
  const [webhookEvents, setWebhookEvents] = useState<Record<string, string>>({});
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [newKey, setNewKey] = useState('');
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [auditDays, setAuditDays] = useState(0);
  const [deadDeliveries, setDeadDeliveries] = useState<DeliveryRow[]>([]);
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [schedJobs, setSchedJobs] = useState<ScheduledJobRow[]>([]);
  const [dups, setDups] = useState<DupCluster[]>([]);
  const [mine, setMine] = useState<Record<string, string[]>>({});
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const canRead = (m: string) => (mine[m] ?? []).includes('read');
  const canWrite = (m: string) => (mine[m] ?? []).includes('write');

  const H = authHeaders;

  const load = useCallback(async () => {
    if (!token) return;
    const me = await fetch(`${API}/api/v1/auth/me`, { headers: H() });
    if (!me.ok) { setMsg(trRef.current('msgSessionExpired')); return; }
    const my = (await me.json()).user;
    setRole(my.role);
    const aclRes = await fetch(`${API}/api/v1/admin/acl`, { headers: H() });
    const perms: Record<string, string[]> = aclRes.ok ? ((await aclRes.json()).mine ?? {}) : {};
    setMine(perms);
    const can = (m: string, a: string) => (perms[m] ?? []).includes(a);
    if (can('analytics', 'read')) {
      const an = await fetch(`${API}/api/v1/admin/analytics`, { headers: H() });
      if (an.ok) setAnalytics(await an.json());
    }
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
    setMsg(res.ok
      ? tr('msgSourceRun', { key, saved: num(data.saved), seen: num(data.seen) })
      : (data.error ?? tr('error')));
    load();
  }

  async function setUserRole(id: string, role: string) {
    setBusy(id); setMsg('');
    const res = await fetch(`${API}/api/v1/admin/users/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ role }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok
      ? tr('adminRoleUpdated', { name: d.user?.displayName ?? '', role })
      : (d.error ?? tr('error')));
    load();
  }

  async function forceLogout(id: string, name: string) {
    if (!window.confirm(tr('adminForceLogoutConfirm', { name }))) return;
    setBusy(id); setMsg('');
    const res = await fetch(`${API}/api/v1/admin/users/${id}/force-logout`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() },
    });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok
      ? tr('adminSessionsRevoked', { n: num(d.revoked ?? 0), name })
      : (d.error ?? tr('error')));
    load();
  }

  async function toggleSource(key: string, enabled: boolean) {
    const res = await fetch(`${API}/api/v1/admin/source-config/${key}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ enabled }),
    });
    setMsg(res.ok
      ? tr('msgSourceToggled', { key, state: enabled ? tr('enabled') : tr('disabled') })
      : tr('error'));
    load();
  }

  async function discover(kind: 'chart' | 'podcasts', q: string, limit: number) {
    setBusy('discover'); setMsg('');
    const res = await fetch(`${API}/api/v1/admin/downloads/discover`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ kind, q, limit }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok
      ? tr('msgDiscovered', { n: num(d.discovered), created: num(d.created) })
      : (d.error ?? tr('error')));
    load();
  }

  async function attachStream(id: string, streamUrl: string) {
    setBusy(id); setMsg('');
    const res = await fetch(`${API}/api/v1/admin/downloads/${id}/attach`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ streamUrl }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? tr('msgStreamAttached') : (d.error ?? tr('error')));
    load();
  }

  async function deleteDownload(id: string) {
    await fetch(`${API}/api/v1/admin/downloads/${id}`, { method: 'DELETE', headers: H() });
    load();
  }

  async function retryDownload(id: string) {
    const res = await fetch(`${API}/api/v1/admin/downloads/${id}/retry`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? tr('msgRetryRecorded', { n: num(d.task?.attempts ?? 0) }) : (d.error ?? tr('error')));
    load();
  }

  async function fulfilDownloads() {
    setBusy('fulfil'); setMsg('');
    const res = await fetch(`${API}/api/v1/admin/downloads/fulfil`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? tr('msgFulfilled', { n: num(d.fulfilled ?? 0) }) : (d.error ?? tr('error')));
    load();
  }

  async function createApiKey(name: string, scopes: string) {
    const res = await fetch(`${API}/api/v1/admin/api-keys`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() },
      body: JSON.stringify({ name, scopes: scopes.split(',').map((s) => s.trim()).filter(Boolean) }),
    });
    const d = await res.json().catch(() => ({}));
    if (res.ok) { setNewKey(d.apiKey); setMsg(tr('keyCreated')); }
    else setMsg(d.error ?? tr('error'));
    load();
  }

  async function revokeApiKey(id: string) {
    await fetch(`${API}/api/v1/admin/api-keys/${id}`, { method: 'DELETE', headers: H() });
    setMsg(tr('msgKeyRevoked')); load();
  }

  async function createWebhook(url: string, secret: string, events: string) {
    const res = await fetch(`${API}/api/v1/admin/webhooks`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() },
      body: JSON.stringify({ url, secret, events: events.split(',').map((s) => s.trim()).filter(Boolean) }),
    });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? tr('msgWebhookCreated') : (d.error ?? tr('error')));
    load();
  }

  async function testWebhook(id: string) {
    setBusy(id);
    const res = await fetch(`${API}/api/v1/admin/webhooks/${id}/test`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok
      ? tr('msgWebhookTestOk', { status: d.status ?? tr('dash') })
      : tr('msgWebhookTestFail', { status: d.status ?? tr('dash') }));
    load();
  }

  async function deleteWebhook(id: string) {
    await fetch(`${API}/api/v1/admin/webhooks/${id}`, { method: 'DELETE', headers: H() });
    load();
  }

  async function saveWebhookEvents(id: string, eventsCsv: string) {
    const events = eventsCsv.split(',').map((s) => s.trim()).filter(Boolean);
    const res = await fetch(`${API}/api/v1/admin/webhooks/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ events }) });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? tr('msgWebhookUpdated') : (d.error ?? tr('error')));
    load();
  }

  async function retryDelivery(id: string) {
    setBusy(id);
    const res = await fetch(`${API}/api/v1/admin/webhooks/deliveries/${id}/retry`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok
      ? tr(d.status === 0 ? 'msgRetryAgainFailed' : 'msgRetryAgainOk', { status: d.status })
      : (d.error ?? tr('error')));
    load();
  }

  async function retryDueDeliveries() {
    const res = await fetch(`${API}/api/v1/admin/webhooks/deliveries/retry-due`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? tr('msgRetriedDue', { n: num(d.retried ?? 0) }) : (d.error ?? tr('error')));
    load();
  }

  async function exportAudit() {
    const res = await fetch(`${API}/api/v1/admin/audit/export?limit=1000`, { headers: H() });
    if (!res.ok) { setMsg(tr('msgExportFailed')); return; }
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
    setMsg(res.ok
      ? tr('msgRetentionSaved', {
        days: d.days ? tr('retentionDays', { n: num(d.days) }) : tr('retentionAlways'),
      })
      : (d.error ?? tr('error')));
    load();
  }

  async function purgeAuditNow() {
    const res = await fetch(`${API}/api/v1/admin/audit/purge`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? tr('msgPurged', { n: num(d.purged) }) : (d.error ?? tr('error')));
    load();
  }

  async function createBackup() {
    setBusy('backup');
    const res = await fetch(`${API}/api/v1/admin/backups`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? tr('msgBackupCreated', { file: d.file }) : (d.error ?? tr('error')));
    load();
  }

  async function downloadBackup(name: string) {
    const res = await fetch(`${API}/api/v1/admin/backups/${name}`, { headers: H() });
    if (!res.ok) { setMsg(tr('msgDownloadFailed')); return; }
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
    setMsg(res.ok ? tr('msgJobCreated') : (d.error ?? tr('error')));
    load();
  }

  async function runJob(id: string) {
    setBusy(id);
    const res = await fetch(`${API}/api/v1/admin/jobs/${id}/run`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok ? tr('msgJobRan', { message: d.outcome?.message ?? '' }) : (d.error ?? tr('error')));
    load();
  }

  async function toggleJob(id: string, enabled: boolean) {
    await fetch(`${API}/api/v1/admin/jobs/${id}/toggle`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ enabled }) });
    load();
  }

  async function deleteJob(id: string) {
    await fetch(`${API}/api/v1/admin/jobs/${id}`, { method: 'DELETE', headers: H() });
    setMsg(tr('msgJobDeleted'));
    load();
  }

  async function genAutoPlaylists() {
    setBusy('gen');
    const res = await fetch(`${API}/api/v1/admin/playlists/generate`, { method: 'POST', headers: { ...H() } });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    const made = (d.generated ?? []) as Array<{ title: string }>;
    setMsg(res.ok
      ? (made.length
        ? tr('msgGenerated', { titles: made.map((m) => m.title).join(tr('listSeparator')) })
        : tr('msgNotEnoughPlays'))
      : (d.error ?? tr('error')));
  }

  async function mergeCluster(cluster: DupCluster, keepId: string) {
    const mergeIds = cluster.tracks.filter((track) => track.id !== keepId).map((track) => track.id);
    if (mergeIds.length === 0) return;
    const keep = cluster.tracks.find((track) => track.id === keepId);
    setBusy(keepId);
    // Dry run first: merging is destructive, so show what will move (and to
    // which title) before touching a row.
    const preview = await fetch(`${API}/api/v1/admin/duplicates/merge`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() },
      body: JSON.stringify({ keepId, mergeIds, dryRun: true }),
    });
    const p = await preview.json().catch(() => ({}));
    setBusy('');
    if (!preview.ok) { setMsg(p.error ?? tr('error')); return; }
    const moved = p.moved ?? {};
    const confirmed = window.confirm(tr('mergeConfirm', {
      title: keep?.title ?? '',
      n: num(mergeIds.length),
      plays: num(moved.plays ?? 0),
      likes: num(moved.likes ?? 0),
    }));
    if (!confirmed) return;
    setBusy(keepId);
    const res = await fetch(`${API}/api/v1/admin/duplicates/merge`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() },
      body: JSON.stringify({ keepId, mergeIds }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy('');
    setMsg(res.ok
      ? tr('msgMerged', { n: num(d.merged), title: d.keep?.title })
      : (d.error ?? tr('error')));
    load();
  }

  async function toggleFlag(key: string, value: boolean) {
    const res = await fetch(`${API}/api/v1/admin/config/${key}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify({ value }),
    });
    setMsg(res.ok ? tr('msgFlagUpdated', { key }) : tr('error'));
    load();
  }

  function Form({ path, fields, label }: { path: string; fields: Array<{ name: string; ph: string; type?: string }>; label: string }) {
    return (
      <form onSubmit={async (e) => {
        e.preventDefault();
        const body = Object.fromEntries(new FormData(e.currentTarget));
        const res = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...H() }, body: JSON.stringify(body) });
        const d = await res.json().catch(() => ({}));
        setMsg(res.ok
          ? tr('msgFormOk', { label }) + (d.saved !== undefined ? tr('msgFormSaved', { n: num(d.saved) }) : '')
          : (d.error ?? tr('error')));
      }} style={formGrid}>
        <b>{label}</b>
        {fields.map((f) => <input key={f.name} name={f.name} aria-label={f.ph} placeholder={f.ph} type={f.type ?? 'text'} required style={input} />)}
        <button style={btn}>{tr('runAction')}</button>
      </form>
    );
  }

  const header = (
    <header style={headerRow}>
      <h1 style={{ fontSize: 26, margin: 0 }}>{tr('adminTitle')}</h1>
      <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <LocaleToggle style={btnGhost} />
        <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
      </span>
    </header>
  );

  if (!token) {
    return (
      <main id="main" style={wrap}>
        {header}
        <p style={{ color: 'var(--muted)' }}>{tr('adminNeedsLogin')}</p>
      </main>
    );
  }

  const chartMax = analytics ? Math.max(...analytics.byDay.map((d) => d.plays), 1) : 1;

  // Needs-attention rollup for the overview: real ledger signals only, each
  // item deep-links to the section that holds the action.
  const attentionItems: Array<{ key: MessageKey; hash: string; count: number }> = [];
  if (canRead('jobs')) attentionItems.push({ key: 'adminAttentionJobs', hash: '#admin-jobs', count: schedJobs.filter((j) => j.lastStatus === 'FAILED').length });
  if (canRead('downloads')) attentionItems.push({ key: 'adminAttentionDownloads', hash: '#admin-downloads', count: downloads.filter((d) => d.status === 'FAILED').length });
  if (canRead('webhooks')) attentionItems.push({ key: 'adminAttentionDeliveries', hash: '#admin-webhooks', count: deadDeliveries.filter((d) => d.status === 'FAILED').length });
  if (canRead('tracks')) {
    attentionItems.push({ key: 'adminAttentionQuarantine', hash: '#admin-quarantine', count: quarantine.length });
    attentionItems.push({ key: 'adminAttentionDuplicates', hash: '#admin-dups', count: dups.filter((c) => c.tracks.length > 1).length });
  }
  const attentionTotal = attentionItems.reduce((n, i) => n + i.count, 0);

  return (
    <main id="main" style={wrap}>
      {header}
      {msg && <p style={msgStyle} role="status" aria-live="polite">{msg}</p>}
      <p style={{ color: 'var(--muted)', fontSize: 12 }}>
        {tr('adminRoleLine', {
          role: role || tr('dash'),
          modules: Object.keys(mine).filter((m) => (mine[m] ?? []).includes('read')).join(tr('listSeparator')) || tr('dash'),
        })}
      </p>

      {attentionTotal > 0 && (
        <section id="admin-attention" style={card}>
          <h2 style={h2}>{tr('adminNeedsAttention', { n: num(attentionTotal) })}</h2>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
            {attentionItems.filter((i) => i.count > 0).map((i) => (
              <li key={i.hash}>
                <a href={i.hash} style={attentionLink}>
                  <span>{tr(i.key)}</span>
                  <span style={{ color: 'var(--muted)' }}>{num(i.count)}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {canRead('analytics') && analytics && (
        <section id="admin-analytics" style={card}>
          <h2 style={h2}>{tr('analyticsTitle')}</h2>
          <div style={statGrid}>
            {([
              ['analyticsUsers', analytics.totals.users],
              ['analyticsTracks', analytics.totals.tracks],
              ['analyticsArtists', analytics.totals.artists],
              ['analyticsPlaylists', analytics.totals.playlists],
              ['analyticsRooms', analytics.totals.rooms],
              ['analyticsPlays', analytics.totals.plays],
              ['analyticsFollows', analytics.totals.follows],
            ] as const).map(([key, value]) => (
              <div key={key} style={statCard}>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>{tr(key)}</div>
                <div style={statValue}>{num(value)}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 14, fontSize: 13 }}>
            <span>{tr('analyticsToday')}: <b>{num(analytics.windows.today)}</b></span>
            <span>{tr('analyticsLast7d')}: <b>{num(analytics.windows.last7d)}</b></span>
            <span>{tr('analyticsLast30d')}: <b>{num(analytics.windows.last30d)}</b></span>
            <span>{tr('analyticsActiveUsers')}: <b>{num(analytics.activeUsers7d)}</b></span>
          </div>

          <h3 style={h3}>{tr('analyticsByDay')}</h3>
          {analytics.byDay.every((d) => d.plays === 0) ? (
            <p style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('analyticsNoData')}</p>
          ) : (
            <div style={chart} role="img" aria-label={tr('analyticsByDay')}>
              {analytics.byDay.map((d) => {
                return (
                  <div key={d.day} style={barCol} title={`${date(`${d.day}T00:00:00`)} — ${num(d.plays)}`}>
                    <div style={{ ...bar, height: `${Math.max((d.plays / chartMax) * 100, 2)}%` }} />
                    <span style={barLabel}>{date(`${d.day}T00:00:00`, { month: 'short', day: 'numeric' })}</span>
                  </div>
                );
              })}
            </div>
          )}

          <div style={twoCols}>
            <div>
              <h3 style={h3}>{tr('analyticsTopTracks')}</h3>
              <ol style={{ margin: 0, paddingInlineStart: 18, fontSize: 13 }}>
                {analytics.topTracks.map((t) => (
                  <li key={t.id} style={{ marginBottom: 4 }}>
                    <Link href={`/track/${t.id}`} style={{ color: 'var(--fg)' }}>{t.title}</Link>
                    <span style={{ color: 'var(--muted)' }}> — {t.artistName} · {num(t.plays)}</span>
                  </li>
                ))}
                {analytics.topTracks.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('analyticsNoData')}</li>}
              </ol>
            </div>
            <div>
              <h3 style={h3}>{tr('analyticsTopArtists')}</h3>
              <ol style={{ margin: 0, paddingInlineStart: 18, fontSize: 13 }}>
                {analytics.topArtists.map((a) => (
                  <li key={a.name} style={{ marginBottom: 4 }}>
                    {a.name}
                    <span style={{ color: 'var(--muted)' }}> · {num(a.plays)}</span>
                  </li>
                ))}
                {analytics.topArtists.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('analyticsNoData')}</li>}
              </ol>
            </div>
          </div>

          <h3 style={h3}>{tr('analyticsSources')}</h3>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 4, fontSize: 13 }}>
            {analytics.sources.map((s) => (
              <li key={s.source} style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>{s.source}</span>
                <span style={{ color: 'var(--muted)' }}>
                  {tr('analyticsTracks')}: {num(s.tracks)} · {tr('analyticsPlays')}: {num(s.plays)}
                </span>
              </li>
            ))}
            {analytics.sources.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('analyticsNoData')}</li>}
          </ul>
        </section>
      )}

      {canRead('sources') && (
      <section id="admin-sources" style={card}>
        <h2 style={h2}>{tr('sourcesTitle')}</h2>
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
          {sources.map((s) => (
            <li key={s.key} style={row}>
              <div style={{ flex: 1 }}>
                <b>{s.label}</b>
                <span style={{ marginInlineStart: 8, fontSize: 12, color: s.enabled ? 'var(--accent)' : '#e05565' }}>
                  {s.enabled ? tr('enabledDot') : tr('disabledDot')}
                </span>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>
                  {tr('sourceStats', {
                    n: num(s.totalItems),
                    when: s.lastRunAt ? dateTime(s.lastRunAt) : tr('dash'),
                  })}
                </div>
              </div>
              {canWrite('sources') && (
                <>
                  <button style={btnGhost} onClick={() => toggleSource(s.key, !s.enabled)}>
                    {s.enabled ? tr('disableSource') : tr('enableSource')}
                  </button>
                  <button style={btn} disabled={busy === s.key || !s.enabled} onClick={() => runSource(s.key)}>
                    {busy === s.key ? tr('runningAction') : tr('runAction')}
                  </button>
                </>
              )}
            </li>
          ))}
          {sources.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('noSources')}</li>}
        </ul>
      </section>
      )}

      {canWrite('ingest') && (
        <section id="admin-ingest" style={card}>
          <h2 style={h2}>{tr('ingestTitle')}</h2>
          <div style={twoCols}>
            <Form path="/api/v1/tracks/import-url" label={tr('addByUrl')}
              fields={[{ name: 'title', ph: tr('fieldTitle') }, { name: 'artistName', ph: tr('fieldArtist') }, { name: 'streamUrl', ph: tr('fieldStreamUrl') }]} />
            <Form path="/api/v1/admin/import-dir" label={tr('importDir')}
              fields={[{ name: 'dir', ph: tr('fieldDir') }]} />
          </div>
        </section>
      )}

      {canRead('downloads') && (
        <section id="admin-downloads" style={card}>
          <div style={headerRow}>
            <h2 style={{ ...h2, margin: 0 }}>{tr('downloadsTitle')}</h2>
            {canWrite('downloads') && (
              <button style={btnGhost} onClick={fulfilDownloads} disabled={busy === 'fulfil'}>
                {busy === 'fulfil' ? '…' : tr('autoFulfil')}
              </button>
            )}
          </div>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 8 }}>
            {tr('downloadsDesc')}
          </p>
          <form onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            discover((fd.get('kind') as 'chart' | 'podcasts') ?? 'chart', String(fd.get('q') ?? ''), Number(fd.get('limit') ?? 20));
          }} style={{ display: canWrite('downloads') ? 'flex' : 'none', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            <select name="kind" aria-label={tr('discoverAction')} style={{ ...input, maxWidth: 200 }} defaultValue="chart">
              <option value="chart">{tr('deezerChart')}</option>
              <option value="podcasts">{tr('itunesPodcasts')}</option>
            </select>
            <input name="q" aria-label={tr('searchTermPlaceholder')} placeholder={tr('searchTermPlaceholder')} style={input} />
            <input name="limit" type="number" aria-label={tr('resultLimit')} defaultValue={20} min={1} max={100} style={{ ...input, maxWidth: 90 }} />
            <button style={btn} disabled={busy === 'discover'}>{busy === 'discover' ? '…' : tr('discoverAction')}</button>
          </form>
          <div style={{ display: 'grid', gap: 8 }}>
            {downloads.map((d) => (
              <div key={d.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 10 }}>
                <div style={row}>
                  <div style={{ flex: 1 }}>
                    <b>{d.title}</b> — <span style={{ color: 'var(--muted)' }}>{d.artist}</span>
                    <span dir="ltr" style={{ marginInlineStart: 8, fontSize: 12, color: d.status === 'DONE' ? 'var(--accent)' : d.status === 'FAILED' ? '#e05565' : 'var(--muted)' }}>
                      {d.status} · {d.source}
                    </span>
                    {d.attempts > 0 && (
                      <span style={{ marginInlineStart: 8, fontSize: 12, color: 'var(--muted)' }}>
                        {tr('attemptsLabel', { n: num(d.attempts) })}{d.nextAttemptAt ? tr('nextAttemptLabel', { when: dateTime(d.nextAttemptAt) }) : ''}
                      </span>
                    )}
                    {d.error && <div style={{ color: '#e05565', fontSize: 12 }}>{d.error}</div>}
                  </div>
                  {canWrite('downloads') && d.status !== 'DONE' && (
                    <button style={btnGhost} onClick={() => retryDownload(d.id)}>{tr('retryAction')}</button>
                  )}
                  {canWrite('downloads') && <button style={btnGhost} onClick={() => deleteDownload(d.id)}>{tr('deleteAction')}</button>}
                </div>
                {canWrite('downloads') && d.status !== 'DONE' && (
                  <form onSubmit={(e) => { e.preventDefault(); const u = new FormData(e.currentTarget).get('streamUrl') as string; if (u) attachStream(d.id, u); }} style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <input name="streamUrl" aria-label={tr('realStreamPlaceholder')} placeholder={tr('realStreamPlaceholder')} dir="ltr" style={input} />
                    <button style={btn} disabled={busy === d.id}>{busy === d.id ? '…' : tr('attachProbe')}</button>
                  </form>
                )}
              </div>
            ))}
            {downloads.length === 0 && <span style={{ color: 'var(--muted)' }}>{tr('adminQueueEmpty')}</span>}
          </div>
        </section>
      )}

      {canRead('config') && (
        <section id="admin-flags" style={card}>
          <h2 style={h2}>{tr('flagsTitle')}</h2>
          <div style={row}>
            <span>{tr('registrationFlag', { state: flags.registrationEnabled ? tr('enabled') : tr('disabled') })}</span>
            {canWrite('config') && (
              <button style={btnGhost} onClick={() => toggleFlag('registrationEnabled', !flags.registrationEnabled)}>
                {flags.registrationEnabled ? tr('disableSource') : tr('enableSource')}
              </button>
            )}
          </div>
          <div style={row}>
            <span>{tr('releaseRadarFlag', { state: flags.releaseRadarEnabled ? tr('enabled') : tr('disabled') })}</span>
            {canWrite('config') && (
              <button style={btnGhost} onClick={() => toggleFlag('releaseRadarEnabled', !flags.releaseRadarEnabled)}>
                {flags.releaseRadarEnabled ? tr('disableSource') : tr('enableSource')}
              </button>
            )}
          </div>
        </section>
      )}

      {canRead('keys') && (
        <section id="admin-keys" style={card}>
          <h2 style={h2}>{tr('keysTitle')}</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            {tr('keysDesc')}
          </p>
          {newKey && <p role="status" style={{ ...msgStyle, direction: 'ltr', wordBreak: 'break-all' }}>{newKey}</p>}
          <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); createApiKey(String(fd.get('name') ?? ''), String(fd.get('scopes') ?? 'read')); }} style={{ display: canWrite('keys') ? 'flex' : 'none', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
            <input name="name" aria-label={tr('keyNamePlaceholder')} placeholder={tr('keyNamePlaceholder')} style={input} required />
            <input name="scopes" aria-label={tr('scopesPlaceholder')} placeholder={tr('scopesPlaceholder')} defaultValue="read" dir="ltr" style={{ ...input, maxWidth: 200 }} />
            <button style={btn}>{tr('createKey')}</button>
          </form>
          <table style={table}>
            <thead><tr>
              <th scope="col" style={th}>{tr('colName')}</th>
              <th scope="col" style={th}>{tr('colPrefix')}</th>
              <th scope="col" style={th}>{tr('colLastUsed')}</th>
              <th scope="col" style={th}>{tr('colStatus')}</th>
              <th scope="col" style={th}></th>
            </tr></thead>
            <tbody>{apiKeys.map((k) => (
              <tr key={k.id}>
                <td style={td}>{k.name}</td>
                <td style={{ ...td, direction: 'ltr' }}>{k.prefix}…</td>
                <td style={td}>{k.lastUsedAt ? dateTime(k.lastUsedAt) : tr('dash')}</td>
                <td style={{ ...td, color: k.revokedAt ? '#e05565' : 'var(--accent)' }}>{k.revokedAt ? tr('revokedState') : tr('enabled')}</td>
                <td style={td}>{canWrite('keys') && !k.revokedAt && <button style={btnGhost} onClick={() => revokeApiKey(k.id)}>{tr('revokeAction')}</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </section>
      )}

      {canRead('webhooks') && (
        <section id="admin-webhooks" style={card}>
          <h2 style={h2}>{tr('webhooksTitle')}</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            {tr('webhooksDesc')}
          </p>
          <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); createWebhook(String(fd.get('url') ?? ''), String(fd.get('secret') ?? ''), String(fd.get('events') ?? '')); }} style={{ display: canWrite('webhooks') ? 'flex' : 'none', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
            <input name="url" aria-label={tr('colUrl')} placeholder="https://example.com/hook" dir="ltr" style={input} required />
            <input name="secret" aria-label={tr('secretPlaceholder')} placeholder={tr('secretPlaceholder')} dir="ltr" style={{ ...input, maxWidth: 200 }} />
            <input name="events" aria-label={tr('eventsPlaceholder')} placeholder={tr('eventsPlaceholder')} defaultValue="ingest.completed,download.fulfilled" dir="ltr" style={{ ...input, maxWidth: 320 }} />
            <button style={btn}>{tr('add')}</button>
          </form>
          <table style={table}>
            <thead><tr>
              <th scope="col" style={th}>{tr('colUrl')}</th>
              <th scope="col" style={th}>{tr('colLastStatus')}</th>
              <th scope="col" style={th}></th>
            </tr></thead>
            <tbody>{webhooks.map((w) => (
              <tr key={w.id}>
                <td style={{ ...td, direction: 'ltr' }}>{w.url}</td>
                <td style={{ ...td, color: w.lastStatus && w.lastStatus >= 200 && w.lastStatus < 300 ? 'var(--accent)' : '#e05565' }}>
                  {w.lastStatus === null ? tr('notSent') : String(w.lastStatus)}
                </td>
                <td style={td}>
                  {canWrite('webhooks') && <button style={btnGhost} disabled={busy === w.id} onClick={() => testWebhook(w.id)}>{busy === w.id ? '…' : tr('testAction')}</button>}{' '}
                  {canWrite('webhooks') && <button style={btnGhost} onClick={() => setEditHookId(w.id)}>{tr('edit')}</button>}{' '}
                  {canWrite('webhooks') && <button style={btnGhost} onClick={() => deleteWebhook(w.id)}>{tr('deleteAction')}</button>}
                  {canWrite('webhooks') && editHookId === w.id && (
                    <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', marginInlineStart: 8 }}>
                      <input value={webhookEvents[w.id] ?? w.events.join(',')} onChange={(e) => setWebhookEvents({ ...webhookEvents, [w.id]: e.target.value })} placeholder={tr('eventsPlaceholder')} dir="ltr" style={{ ...input, width: 240 }} />
                      <button style={btnGhost} disabled={busy === w.id} onClick={() => saveWebhookEvents(w.id, webhookEvents[w.id] ?? '')}>{busy === w.id ? '…' : tr('runAction')}</button>
                    </span>
                  )}
                </td>
              </tr>
            ))}</tbody>
          </table>
          <div style={{ marginTop: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <b>{tr('dlqTitle', { n: num(deadDeliveries.length) })}</b>
              {canWrite('webhooks') && <button style={btnGhost} onClick={retryDueDeliveries}>{tr('retryAllDue')}</button>}
            </div>
            <table style={table}>
              <thead><tr>
                <th scope="col" style={th}>{tr('colEvent')}</th>
                <th scope="col" style={th}>{tr('colUrl')}</th>
                <th scope="col" style={th}>{tr('colAttempts')}</th>
                <th scope="col" style={th}>{tr('colError')}</th>
                <th scope="col" style={th}></th>
              </tr></thead>
              <tbody>{deadDeliveries.map((d) => (
                <tr key={d.id}>
                  <td style={{ ...td, direction: 'ltr' }}>{d.event}</td>
                  <td style={{ ...td, direction: 'ltr' }}>{d.webhook?.url ?? tr('dash')}</td>
                  <td style={td}>{num(d.attempts)}</td>
                  <td style={td}>{d.error ?? tr('dash')}</td>
                  <td style={td}>{canWrite('webhooks') && <button style={btnGhost} disabled={busy === d.id} onClick={() => retryDelivery(d.id)}>{busy === d.id ? '…' : tr('retryAction')}</button>}</td>
                </tr>
              ))}</tbody>
            </table>
            {deadDeliveries.length === 0 && <span style={{ color: 'var(--muted)' }}>{tr('noDeadDeliveries')}</span>}
          </div>
        </section>
      )}

      {canRead('sources') && (
      <section id="admin-ledger" style={card}>
        <h2 style={h2}>{tr('ledgerTitle')}</h2>
        <table style={table}>
          <thead><tr>
            <th scope="col" style={th}>{tr('colSource')}</th>
            <th scope="col" style={th}>{tr('colStatus')}</th>
            <th scope="col" style={th}>{tr('colItems')}</th>
            <th scope="col" style={th}>{tr('colMessage')}</th>
            <th scope="col" style={th}>{tr('colTime')}</th>
          </tr></thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id}>
                <td style={{ ...td, direction: 'ltr' }}>{j.source}</td>
                <td style={{ ...td, color: j.status === 'COMPLETED' ? 'var(--accent)' : j.status === 'FAILED' ? '#e05565' : 'inherit' }}>{j.status}</td>
                <td style={td}>{num(j.itemsCount)}</td>
                <td style={td}>{j.message ?? tr('dash')}</td>
                <td style={td}>{dateTime(j.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      )}

      {canRead('users') && (
        <section id="admin-users" style={card}>
          <h2 style={h2}>{tr('usersTitle', { n: num(users.length) })}</h2>
          <table style={table}>
            <thead><tr>
              <th scope="col" style={th}>{tr('colName')}</th>
              <th scope="col" style={th}>{tr('colEmail')}</th>
              <th scope="col" style={th}>{tr('colRole')}</th>
              <th scope="col" style={th}>{tr('colFollowers')}</th>
              <th scope="col" style={th}>{tr('colFollowing')}</th>
              {canWrite('users') && <th scope="col" style={th}>{tr('colActions')}</th>}
            </tr></thead>
            <tbody>{users.map((u) => (
              <tr key={u.id}>
                <td style={td}>{u.displayName}</td>
                <td style={{ ...td, direction: 'ltr' }}>{u.email}</td>
                <td style={td}>
                  {canWrite('users') ? (
                    <select
                      value={u.role}
                      onChange={(e) => void setUserRole(u.id, e.target.value)}
                      aria-label={`${tr('adminUserRoleAction')}: ${u.displayName}`}
                      disabled={busy === u.id}
                      style={cellSelect}
                    >
                      {['user', 'moderator', 'editor', 'superadmin'].map((r) => (
                        <option key={r} value={r}>{r}</option>
                      ))}
                    </select>
                  ) : <span style={{ direction: 'ltr' }}>{u.role}</span>}
                </td>
                <td style={td}>{num(u.followers)}</td>
                <td style={td}>{num(u.following)}</td>
                {canWrite('users') && (
                  <td style={td}>
                    <button
                      style={btnGhost}
                      disabled={busy === u.id}
                      onClick={() => void forceLogout(u.id, u.displayName)}
                    >{tr('adminForceLogout')}</button>
                  </td>
                )}
              </tr>
            ))}</tbody>
          </table>
        </section>
      )}

      {canWrite('tracks') && (
      <section id="admin-edits" style={card}>
        <h2 style={h2}>{tr('editTracks')}</h2>
        <form onSubmit={async (e) => {
          e.preventDefault();
          const q = new FormData(e.currentTarget).get('q') as string;
          const found = await fetch(`${API}/api/v1/tracks?q=${encodeURIComponent(q)}`).then((r) => r.json());
          setEditList(found.tracks ?? []);
        }} style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          <input name="q" aria-label={tr('searchToEdit')} placeholder={tr('searchToEdit')} style={input} />
          <button style={btn}>{tr('findAction')}</button>
        </form>
        <div style={{ display: 'grid', gap: 8 }}>
          {editList.map((track) => (
            <TrackEditor key={track.id} t={track} />
          ))}
        </div>
      </section>
      )}

      {canRead('tracks') && (
        <section id="admin-quarantine" style={card}>
          <h2 style={h2}>{tr('quarantineTitle', { n: num(quarantine.length) })}</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            {tr('quarantineDesc')}
          </p>
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
            {quarantine.map((q) => (
              <li key={q.id} style={row}>
                <span><b>{q.title}</b> — <span style={{ color: 'var(--muted)' }}>{q.artistName}</span></span>
                {canWrite('tracks') && (
                <button style={btnGhost} onClick={async () => {
                  const res = await fetch(`${API}/api/v1/admin/quarantine/${q.id}/restore`, { method: 'POST', headers: H() });
                  const d = await res.json().catch(() => ({}));
                  setMsg(res.ok ? tr('msgRestored') : (d.error ?? tr('error')));
                  load();
                }}>{tr('restoreAction')}</button>
                )}
              </li>
            ))}
            {quarantine.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('emptyText')}</li>}
          </ul>
        </section>
      )}

      {canRead('tracks') && (
        <section id="admin-dups" style={card}>
          <h2 style={h2}>{tr('duplicatesTitle', { n: num(dups.length) })}</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            {tr('duplicatesDesc')}
          </p>
          {dups.length === 0 && <span style={{ color: 'var(--muted)' }}>{tr('noDuplicates')}</span>}
          {dups.map((c) => (
            <div key={c.key} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
              <table style={table}>
                <thead><tr>
                  <th scope="col" style={th}>{tr('colTitle')}</th>
                  <th scope="col" style={th}>{tr('colArtist')}</th>
                  <th scope="col" style={th}>{tr('colSource')}</th>
                  <th scope="col" style={th}>{tr('colRate')}</th>
                  <th scope="col" style={th}>{tr('colCounts')}</th>
                  <th scope="col" style={th}></th>
                </tr></thead>
                <tbody>{c.tracks.map((track) => (
                  <tr key={track.id}>
                    <td style={td}>{track.title}</td>
                    <td style={td}>{track.artistName}</td>
                    <td style={{ ...td, direction: 'ltr' }}>{track.source}</td>
                    <td style={td}>{track.hasStream ? `${num(track.bitrate)}k` : tr('dash')}</td>
                    <td style={td}>{num(track.plays)}/{num(track.likes)}/{num(track.inPlaylists)}</td>
                    <td style={td}>
                      {canWrite('tracks') && (
                        <button style={btnGhost} disabled={busy === track.id} onClick={() => mergeCluster(c, track.id)}>
                          {busy === track.id ? '…' : tr('keepMerge')}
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
        <section id="admin-backups" style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={h2}>{tr('backupsTitle', { n: num(backups.length) })}</h2>
            {canWrite('backup') && (
              <button style={btnGhost} onClick={createBackup} disabled={busy === 'backup'}>
                {busy === 'backup' ? '…' : tr('createBackup')}
              </button>
            )}
          </div>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            {tr('backupsDesc')}
          </p>
          <table style={table}>
            <thead><tr>
              <th scope="col" style={th}>{tr('colFile')}</th>
              <th scope="col" style={th}>{tr('colSize')}</th>
              <th scope="col" style={th}>{tr('colTime')}</th>
              <th scope="col" style={th}></th>
            </tr></thead>
            <tbody>{backups.map((b) => (
              <tr key={b.name}>
                <td style={{ ...td, direction: 'ltr' }}>{b.name}</td>
                <td style={td}>{num(Math.max(1, Math.round(b.bytes / 1024)))} KB</td>
                <td style={td}>{dateTime(b.createdAt)}</td>
                <td style={td}><button style={btnGhost} onClick={() => downloadBackup(b.name)}>{tr('download')}</button></td>
              </tr>
            ))}</tbody>
          </table>
          {backups.length === 0 && <span style={{ color: 'var(--muted)' }}>{tr('noBackups')}</span>}
        </section>
      )}

      {canRead('jobs') && (
        <section id="admin-jobs" style={card}>
          <h2 style={h2}>{tr('jobsTitle', { n: num(schedJobs.length) })}</h2>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            {tr('jobsDesc')}
          </p>
          {canWrite('tracks') && (
            <button style={{ ...btnGhost, marginBottom: 10 }} onClick={genAutoPlaylists} disabled={busy === 'gen'}>
              {busy === 'gen' ? '…' : tr('generatePlaylists')}
            </button>
          )}
          {canWrite('jobs') && (
            <form onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              createJob(String(fd.get('name') ?? ''), String(fd.get('type') ?? 'source.run'), String(fd.get('key') ?? ''), Number(fd.get('interval') ?? 360));
              e.currentTarget.reset();
            }} style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
              <input name="name" aria-label={tr('jobNamePlaceholder')} placeholder={tr('jobNamePlaceholder')} style={input} required />
              <select name="type" aria-label={tr('colType')} defaultValue="source.run" style={{ ...input, maxWidth: 220 }}>
                <option value="source.run">{tr('jobTypeSource')}</option>
                <option value="backup">{tr('jobTypeBackup')}</option>
                <option value="playlist.generate">{tr('jobTypePlaylist')}</option>
              </select>
              <input name="key" aria-label={tr('sourceKeyPlaceholder')} placeholder={tr('sourceKeyPlaceholder')} dir="ltr" style={input} />
              <input name="interval" type="number" aria-label={tr('colInterval')} min={5} defaultValue={360} style={{ ...input, maxWidth: 150 }} />
              <button style={btn}>{tr('add')}</button>
            </form>
          )}
          <table style={table}>
            <thead><tr>
              <th scope="col" style={th}>{tr('colName')}</th>
              <th scope="col" style={th}>{tr('colType')}</th>
              <th scope="col" style={th}>{tr('colInterval')}</th>
              <th scope="col" style={th}>{tr('colLastRun')}</th>
              <th scope="col" style={th}>{tr('colStatus')}</th>
              <th scope="col" style={th}></th>
            </tr></thead>
            <tbody>{schedJobs.map((j) => (
              <tr key={j.id}>
                <td style={td}>{j.name}</td>
                <td style={{ ...td, direction: 'ltr' }}>{j.type}{j.payload?.key ? ` (${j.payload.key})` : ''}</td>
                <td style={td}>{tr('minutesShortAdmin', { n: num(j.intervalMinutes) })}</td>
                <td style={td}>{j.lastRunAt ? dateTime(j.lastRunAt) : tr('dash')}</td>
                <td style={{ ...td, color: j.lastStatus === 'OK' ? 'var(--accent)' : j.lastStatus === 'FAILED' ? '#e05565' : 'var(--muted)' }}>
                  {j.enabled ? '' : `${tr('disabled')} — `}{j.lastStatus ?? tr('dash')}
                </td>
                <td style={td}>
                  {canWrite('jobs') && (
                    <>
                      <button style={btnGhost} disabled={busy === j.id} onClick={() => runJob(j.id)}>{busy === j.id ? '…' : tr('runAction')}</button>{' '}
                      <button style={btnGhost} onClick={() => toggleJob(j.id, !j.enabled)}>{j.enabled ? tr('disabled') : tr('enabled')}</button>{' '}
                      <button style={btnGhost} onClick={() => deleteJob(j.id)}>{tr('deleteAction')}</button>
                    </>
                  )}
                </td>
              </tr>
            ))}</tbody>
          </table>
          {schedJobs.length === 0 && <span style={{ color: 'var(--muted)' }}>{tr('noJobs')}</span>}
          {schedJobs.filter((j) => j.lastStatus === 'FAILED').length > 0 && (
            <div style={{ marginTop: 16 }}>
              <h3 style={h3}>{tr('adminAttentionJobs', { n: num(schedJobs.filter((j) => j.lastStatus === 'FAILED').length) })}</h3>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
                {schedJobs.filter((j) => j.lastStatus === 'FAILED').map((j) => (
                  <li key={j.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 10 }}>
                    <div style={row}>
                      <div>
                        <b>{j.name}</b>{' '}
                        <span style={{ color: 'var(--muted)', fontSize: 12 }}>{j.type}{j.payload?.key ? ` (${j.payload.key})` : ''}</span>
                        <div style={{ color: '#e05565', fontSize: 12, marginTop: 4 }}>{j.lastMessage}</div>
                      </div>
                      {canWrite('jobs') && (
                        <button style={btnGhost} disabled={busy === j.id} onClick={() => runJob(j.id)}>{busy === j.id ? '…' : tr('runAction')}</button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {canRead('audit') && (
        <section id="admin-audit" style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={h2}>{tr('auditTitle', { n: num(audit.length) })}</h2>
            <button style={btnGhost} onClick={exportAudit}>{tr('exportCsv')}</button>
          </div>
          <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>
            {tr('auditDesc')}
          </p>
          <table style={table}>
            <thead><tr>
              <th scope="col" style={th}>{tr('colTime')}</th>
              <th scope="col" style={th}>{tr('colActor')}</th>
              <th scope="col" style={th}>{tr('colAction')}</th>
              <th scope="col" style={th}>{tr('colTarget')}</th>
            </tr></thead>
            <tbody>{audit.map((a) => (
              <tr key={a.id}>
                <td style={td}>{dateTime(a.createdAt)}</td>
                <td style={{ ...td, direction: 'ltr' }}>{a.actorEmail ?? tr('dash')}</td>
                <td style={{ ...td, direction: 'ltr' }}>{a.action}</td>
                <td style={{ ...td, direction: 'ltr' }}>{a.targetType ? `${a.targetType}:${(a.targetId ?? '').slice(0, 8)}` : tr('dash')}</td>
              </tr>
            ))}</tbody>
          </table>
          {audit.length === 0 && <span style={{ color: 'var(--muted)' }}>{tr('noAudit')}</span>}
          {canWrite('audit') && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
              <label htmlFor="audit-retention" style={{ fontSize: 13, color: 'var(--muted)' }}>{tr('retentionLabel')}</label>
              <input
                id="audit-retention"
                type="number"
                min={0}
                value={auditDays}
                onChange={(e) => setAuditDays(Number(e.target.value))}
                style={{ ...input, width: 90 }}
              />
              <button style={btnGhost} onClick={saveRetention}>{tr('save')}</button>
              <button style={btnGhost} onClick={purgeAuditNow}>{tr('purgeOld')}</button>
            </div>
          )}
        </section>
      )}

      <p style={{ color: 'var(--muted)', fontSize: 12 }}>
        {tr('adminFooter')}
      </p>
    </main>
  );
}

const attentionLink: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card)', color: 'var(--fg)', textDecoration: 'none' };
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
const td: React.CSSProperties = { padding: '6px 8px', borderBottom: '1px solid var(--border)', textAlign: 'start' };
const cellSelect: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 6, padding: '3px 6px', fontFamily: 'inherit', fontSize: 12 };
const row: React.CSSProperties = { display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', padding: '8px 0' };
const twoCols: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 };
const formGrid: React.CSSProperties = { display: 'grid', gap: 8 };
const statGrid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 10 };
const statCard: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px' };
const statValue: React.CSSProperties = { fontSize: 22, fontWeight: 700, marginTop: 2 };
const h3: React.CSSProperties = { fontSize: 14, margin: '18px 0 8px', color: 'var(--muted)', fontWeight: 600 };
const chart: React.CSSProperties = { display: 'flex', alignItems: 'flex-end', gap: 6, height: 120, paddingTop: 8 };
const barCol: React.CSSProperties = { flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', height: '100%', gap: 4, minWidth: 0 };
const bar: React.CSSProperties = { width: '100%', maxWidth: 26, background: 'var(--accent)', borderRadius: 4, minHeight: 2 };
const barLabel: React.CSSProperties = { fontSize: 9, color: 'var(--muted)', whiteSpace: 'nowrap' };
