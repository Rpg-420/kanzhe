'use client';

/**
 * /admin/mail — support mail panel: IMAP inbox/sent for support@kanzhe.ir with
 * light ticketing (status, labels, internal notes, canned replies), compose
 * (attachments, sender choice), editable transactional templates and a
 * deliverability health tab (DNS checks via DoH, bounce scan, suppression).
 *
 * Bulk campaigns live on /admin/campaigns (shared with SMS/Telegram).
 * All endpoints are under /api/v1/admin/mail (mail-admin.ts), gated on `config`.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminSection, btn, btnGhost, input, muted, statCard, statValue, statGrid } from '../admin-ui';

interface Overview {
  mailbox: { address: string; total: number; unseen: number; configured: boolean; error: string | null };
  audience: { users: number; verified: number; unverified: number; optOut: number };
  campaigns: { total: number; byStatus: Record<string, number> };
  senders?: string[];
}

interface MailItem {
  uid: number;
  seq: number;
  subject: string;
  from: { name: string; address: string };
  to: string;
  date: string;
  messageId?: string | null;
  seen: boolean;
  flagged: boolean;
  size: number;
  ticket?: { status: string; labels: string[] } | null;
}

interface MessageDetail {
  uid: number;
  folder: string;
  subject: string;
  from: { name: string; address: string };
  to: string;
  cc: string;
  date: string;
  html: string | null;
  text: string;
  messageId: string | null;
  inReplyTo: string | null;
  references: string | null;
  attachments: Array<{ filename: string; size: number; contentType: string }>;
  flagged: boolean;
}

interface Ticket {
  id?: string;
  messageId: string;
  status: string;
  labels: string[];
  notes?: Array<{ id: string; body: string; authorId: string | null; createdAt: string }>;
}

interface TemplateRow {
  key: string;
  label: string;
  customized: boolean;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  defaultSubject: string;
}

interface HealthCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

interface HealthData {
  checks: HealthCheck[];
  suppression: { total: number; bounces: number };
  smtp: { host: string; port: number; user: string; configured: boolean };
}

const STATUS_FA: Record<string, string> = {
  open: 'باز',
  pending: 'در جریان',
  closed: 'بسته',
  spam: 'اسپم',
};

const FOLDERS = [
  { path: 'INBOX', label: 'صندوق ورودی' },
  { path: 'Sent', label: 'ارسال‌شده' },
  { path: 'Trash', label: 'سطل زباله' },
];

function fmtDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return iso;
  }
}

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result ?? '').split(',')[1] ?? '');
    fr.onerror = () => reject(new Error('read failed'));
    fr.readAsDataURL(file);
  });
}

type Tab = 'inbox' | 'compose' | 'templates' | 'health';

export default function AdminMailPage() {
  const { t: tr } = useLocale();
  const { canRead, canWrite } = useAdmin();
  const allowed = canRead('config');
  const writable = canWrite('config');
  const [tab, setTab] = useState<Tab>('inbox');
  const overview = useResource<Overview>(allowed ? '/admin/mail/overview' : null);

  // ---- inbox ---------------------------------------------------------------
  const [folder, setFolder] = useState('INBOX');
  const [search, setSearch] = useState('');
  const [searchApplied, setSearchApplied] = useState('');
  const [page, setPage] = useState(0);
  const [uid, setUid] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');

  const list = useResource<{ folder: string; total: number; page: number; limit: number; items: MailItem[] }>(
    allowed && tab === 'inbox' ? `/admin/mail/messages?folder=${encodeURIComponent(folder)}&page=${page}&search=${encodeURIComponent(searchApplied)}` : null
  );
  const detail = useResource<MessageDetail>(allowed && tab === 'inbox' && uid !== null ? `/admin/mail/message?folder=${encodeURIComponent(folder)}&uid=${uid}` : null);
  const ticketKey = detail.data?.messageId ?? null;
  const ticketRes = useResource<{ ticket: Ticket | null }>(
    allowed && tab === 'inbox' && ticketKey ? `/admin/mail/ticket?messageId=${encodeURIComponent(ticketKey)}` : null
  );
  const canned = useResource<{ replies: Array<{ id: string; title: string; body: string }> }>(allowed ? '/admin/mail/canned' : null);

  const [tStatus, setTStatus] = useState('');
  const [tLabels, setTLabels] = useState('');
  const [tNote, setTNote] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [newCannedTitle, setNewCannedTitle] = useState('');
  const [newCannedBody, setNewCannedBody] = useState('');
  const [showCannedMgr, setShowCannedMgr] = useState(false);

  useEffect(() => {
    const t = ticketRes.data?.ticket;
    setTStatus(t?.status ?? 'open');
    setTLabels((t?.labels ?? []).join(', '));
    setTNote('');
  }, [ticketRes.data, uid]);

  async function doAction(action: 'seen' | 'unseen' | 'flag' | 'unflag' | 'delete') {
    if (uid === null) return;
    setBusy(true);
    const out = await adminRequest('/admin/mail/action', { method: 'POST', body: { folder, uid, action } });
    setBusy(false);
    if (!out.ok) {
      setFeedback(out.error ?? tr('error'));
      return;
    }
    if (action === 'delete') setUid(null);
    list.retry();
    detail.retry();
  }

  async function saveTicket() {
    if (!detail.data?.messageId) return;
    setBusy(true);
    const out = await adminRequest('/admin/mail/ticket', {
      method: 'POST',
      body: {
        messageId: detail.data.messageId,
        subject: detail.data.subject,
        fromEmail: detail.data.from.address,
        fromName: detail.data.from.name || null,
        status: tStatus,
        labels: tLabels.split(',').map((l) => l.trim()).filter(Boolean),
      },
    });
    setBusy(false);
    if (!out.ok) {
      setFeedback(out.error ?? tr('error'));
      return;
    }
    setFeedback('وضعیت تیکت ذخیره شد.');
    ticketRes.retry();
    list.retry();
  }

  async function addNote() {
    if (!detail.data?.messageId || !tNote.trim()) return;
    setNoteBusy(true);
    const out = await adminRequest('/admin/mail/ticket/note', {
      method: 'POST',
      body: {
        messageId: detail.data.messageId,
        subject: detail.data.subject,
        fromEmail: detail.data.from.address,
        fromName: detail.data.from.name || null,
        body: tNote.trim(),
      },
    });
    setNoteBusy(false);
    if (!out.ok) {
      setFeedback(out.error ?? tr('error'));
      return;
    }
    setTNote('');
    ticketRes.retry();
  }

  async function addCanned() {
    if (!newCannedTitle.trim() || !newCannedBody.trim()) return;
    const out = await adminRequest('/admin/mail/canned', { method: 'POST', body: { title: newCannedTitle.trim(), body: newCannedBody } });
    if (!out.ok) {
      setFeedback(out.error ?? tr('error'));
      return;
    }
    setNewCannedTitle('');
    setNewCannedBody('');
    canned.retry();
  }

  async function removeCanned(id: string) {
    await adminRequest(`/admin/mail/canned/${id}`, { method: 'DELETE' });
    canned.retry();
  }

  // ---- compose -------------------------------------------------------------
  const [cFrom, setCFrom] = useState('support@kanzhe.ir');
  const [cTo, setCTo] = useState('');
  const [cSubject, setCSubject] = useState('');
  const [cText, setCText] = useState('');
  const [cInReplyTo, setCInReplyTo] = useState('');
  const [cReferences, setCReferences] = useState('');
  const [attachments, setAttachments] = useState<Array<{ filename: string; contentType: string; contentBase64: string; size: number }>>([]);
  const [sending, setSending] = useState(false);
  const senders = overview.data?.senders && overview.data.senders.length > 0 ? overview.data.senders : ['support@kanzhe.ir', 'noreply@kanzhe.ir'];

  function startReply() {
    if (!detail.data) return;
    const d = detail.data;
    setCFrom('support@kanzhe.ir');
    setCTo(d.from.address);
    setCSubject(d.subject.toLowerCase().startsWith('re:') ? d.subject : `Re: ${d.subject}`);
    setCText(d.text ? `\n\n--- پیام اصلی ---\n${d.text.slice(0, 800)}` : '');
    setCInReplyTo(d.messageId ?? '');
    setCReferences([d.references, d.messageId].filter(Boolean).join(' ').trim());
    setAttachments([]);
    setTab('compose');
  }

  async function onPickFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    const next = [...attachments];
    for (const f of Array.from(files).slice(0, 5)) {
      if (next.reduce((s, a) => s + a.size, 0) + f.size > 10 * 1024 * 1024) {
        setFeedback('حجم پیوست‌ها بیش از ۱۰ مگابایت می‌شود.');
        break;
      }
      const b64 = await readFileBase64(f);
      next.push({ filename: f.name, contentType: f.type || 'application/octet-stream', contentBase64: b64, size: f.size });
    }
    setAttachments(next);
  }

  async function sendCompose() {
    if (!cTo.trim() || !cSubject.trim() || !cText.trim()) {
      setFeedback('گیرنده، موضوع و متن لازم است.');
      return;
    }
    setSending(true);
    setFeedback('');
    const out = await adminRequest<{ ok?: boolean; messageId?: string }>('/admin/mail/send', {
      method: 'POST',
      body: {
        from: cFrom,
        to: cTo.trim(),
        subject: cSubject.trim(),
        text: cText,
        inReplyTo: cInReplyTo || undefined,
        references: cReferences || undefined,
        attachments: attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, contentBase64: a.contentBase64 })),
      },
    });
    setSending(false);
    if (out.ok) {
      setFeedback(`ایمیل ارسال شد. (${out.data?.messageId ?? ''})`);
      setCTo('');
      setCSubject('');
      setCText('');
      setCInReplyTo('');
      setCReferences('');
      setAttachments([]);
    } else {
      setFeedback(out.error ?? tr('error'));
    }
  }

  // ---- templates -----------------------------------------------------------
  const templates = useResource<{ templates: TemplateRow[] }>(allowed && tab === 'templates' ? '/admin/mail/templates' : null);
  const [tKey, setTKey] = useState('verify_email');
  const [tplSubject, setTplSubject] = useState('');
  const [tplText, setTplText] = useState('');
  const [tplHtml, setTplHtml] = useState('');
  const [tplLoadedKey, setTplLoadedKey] = useState('');
  const [tplFeedback, setTplFeedback] = useState('');
  const [tplTestTo, setTplTestTo] = useState('');

  useEffect(() => {
    const row = templates.data?.templates.find((t) => t.key === tKey);
    if (row && tplLoadedKey !== tKey) {
      setTplSubject(row.subject);
      setTplText(row.bodyText);
      setTplHtml(row.bodyHtml);
      setTplLoadedKey(tKey);
    }
  }, [templates.data, tKey, tplLoadedKey]);

  async function saveTemplate() {
    setTplFeedback('');
    const out = await adminRequest(`/admin/mail/templates/${tKey}`, { method: 'PUT', body: { subject: tplSubject, bodyText: tplText, bodyHtml: tplHtml } });
    if (out.ok) {
      setTplFeedback('قالب ذخیره شد.');
      templates.retry();
    } else setTplFeedback(out.error ?? tr('error'));
  }

  async function resetTemplate() {
    setTplFeedback('');
    const out = await adminRequest(`/admin/mail/templates/${tKey}`, { method: 'DELETE' });
    if (out.ok) {
      setTplLoadedKey('');
      setTplFeedback('قالب به حالت پیش‌فرض برگشت؛ برای دیدن متن دوباره بارگذاری کنید.');
      templates.retry();
    } else setTplFeedback(out.error ?? tr('error'));
  }

  async function testTemplate() {
    setTplFeedback('');
    const out = await adminRequest<{ ok?: boolean; to?: string }>(`/admin/mail/templates/${tKey}/test`, { method: 'POST', body: { to: tplTestTo.trim() || undefined } });
    if (out.ok) setTplFeedback(`ایمیل تست به ${out.data?.to ?? tplTestTo} ارسال شد.`);
    else setTplFeedback(out.error ?? tr('error'));
  }

  // ---- health --------------------------------------------------------------
  const health = useResource<HealthData>(allowed && tab === 'health' ? '/admin/mail/health' : null);
  const suppression = useResource<{ rows: Array<{ email: string; reason: string | null; createdAt: string }> }>(
    allowed && tab === 'health' ? '/admin/mail/suppression' : null
  );
  const [healthBusy, setHealthBusy] = useState('');
  const [healthFeedback, setHealthFeedback] = useState('');

  async function scanBounces() {
    setHealthBusy('scan');
    setHealthFeedback('');
    const out = await adminRequest<{ scanned?: number; suppressed?: string[] }>('/admin/mail/health/bounce-scan', { method: 'POST' });
    setHealthBusy('');
    if (out.ok) {
      const n = out.data?.suppressed?.length ?? 0;
      setHealthFeedback(`بررسی شد: ${out.data?.scanned ?? 0} نامه‌ی برگشتی، ${n} آدرس در فهرست مسدود/لغوشده ثبت شد.`);
      health.retry();
      suppression.retry();
    } else setHealthFeedback(out.error ?? tr('error'));
  }

  async function removeSuppression(email: string) {
    await adminRequest('/admin/mail/suppression', { method: 'DELETE', body: { email } });
    suppression.retry();
    health.retry();
  }

  return (
    <AdminGate allow={allowed}>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        {(
          [
            ['inbox', 'صندوق ورودی'],
            ['compose', 'نوشتن ایمیل'],
            ['templates', 'قالب‌های ایمیل'],
            ['health', 'سلامت ایمیل'],
          ] as Array<[Tab, string]>
        ).map(([id, label]) => (
          <button key={id} type="button" onClick={() => { setTab(id); setFeedback(''); }} style={tab === id ? btn : btnGhost}>
            {label}
          </button>
        ))}
        <Link href="/admin/campaigns" style={{ ...btnGhost, textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>
          کمپین‌های گروهی ←
        </Link>
      </div>

      <ResourceMessage status={overview.status} error={overview.error} retry={overview.retry} />
      {overview.data && (
        <div style={{ ...statGrid, marginBottom: 16 }}>
          <div style={statCard}>
            <div style={muted}>صندوق {overview.data.mailbox.address}</div>
            <div style={statValue}>{overview.data.mailbox.unseen}</div>
            <div style={muted}>خوانده‌نشده از {overview.data.mailbox.total}</div>
          </div>
          <div style={statCard}>
            <div style={muted}>کاربران با ایمیل</div>
            <div style={statValue}>{overview.data.audience.users}</div>
            <div style={muted}>{overview.data.audience.verified} تاییدشده</div>
          </div>
          <div style={statCard}>
            <div style={muted}>لغو عضویت / مسدود</div>
            <div style={statValue}>{overview.data.audience.optOut}</div>
          </div>
          <div style={statCard}>
            <div style={muted}>کمپین‌ها</div>
            <div style={statValue}>{overview.data.campaigns.total}</div>
            <div style={muted}>{(overview.data.campaigns.byStatus.sending ?? 0) > 0 ? 'یکی در حال ارسال' : 'همه بی‌کار'}</div>
          </div>
        </div>
      )}
      {overview.data?.mailbox.error && <p style={{ ...muted, color: 'var(--danger-fg, #9b2c1c)' }}>IMAP: {overview.data.mailbox.error}</p>}

      {tab === 'inbox' && (
        <AdminSection title="صندوق نامه">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
            {FOLDERS.map((f) => (
              <button key={f.path} type="button" style={folder === f.path ? btn : btnGhost} onClick={() => { setFolder(f.path); setUid(null); setPage(0); }}>
                {f.label}
              </button>
            ))}
            <input
              type="search"
              style={{ ...input, maxWidth: 220 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { setSearchApplied(search.trim()); setPage(0); setUid(null); } }}
              placeholder="جستجو در نامه‌ها…"
              aria-label="جستجوی ایمیل"
            />
            <button type="button" style={btnGhost} onClick={() => { setSearchApplied(search.trim()); setPage(0); list.retry(); }}>جستجو</button>
            <button type="button" style={btnGhost} onClick={() => list.retry()}>به‌روزرسانی</button>
            <button type="button" style={btnGhost} onClick={() => { setShowCannedMgr((v) => !v); canned.retry(); }}>
              پاسخ‌های آماده
            </button>
          </div>
          {showCannedMgr && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12, marginBottom: 12 }}>
              <div style={{ ...muted, marginBottom: 6 }}>پاسخ‌های آماده (در تب «نوشتن ایمیل» قابل انتخاب‌اند)</div>
              <ResourceMessage status={canned.status} error={canned.error} retry={canned.retry} />
              {(canned.data?.replies ?? []).map((r) => (
                <div key={r.id} style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', padding: '4px 0' }}>
                  <span style={{ fontSize: 13 }}>{r.title}</span>
                  {writable && <button type="button" style={btnGhost} onClick={() => void removeCanned(r.id)}>حذف</button>}
                </div>
              ))}
              {writable && (
                <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
                  <input style={input} placeholder="عنوان" value={newCannedTitle} onChange={(e) => setNewCannedTitle(e.target.value)} />
                  <textarea style={{ ...input, minHeight: 70 }} placeholder="متن پاسخ" value={newCannedBody} onChange={(e) => setNewCannedBody(e.target.value)} />
                  <button type="button" style={btn} onClick={() => void addCanned()}>افزودن پاسخ آماده</button>
                </div>
              )}
            </div>
          )}
          {feedback && <p style={{ ...muted, color: 'var(--accent)' }}>{feedback}</p>}
          <ResourceMessage status={list.status} error={list.error} retry={list.retry} />
          {list.data && list.data.total > list.data.limit && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
              <button type="button" style={btnGhost} disabled={page === 0} onClick={() => { setPage((v) => Math.max(0, v - 1)); setUid(null); }}>صفحه قبل</button>
              <span style={muted}>صفحه {page + 1} از {Math.max(1, Math.ceil(list.data.total / list.data.limit))}</span>
              <button type="button" style={btnGhost} disabled={(page + 1) * list.data.limit >= list.data.total} onClick={() => { setPage((v) => v + 1); setUid(null); }}>صفحه بعد</button>
            </div>
          )}
          {list.data && (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)', gap: 14 }}>
              <div style={{ maxHeight: 600, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 10 }}>
                {list.data.items.length === 0 && <p style={{ ...muted, padding: 14 }}>پیامی در این پوشه نیست.</p>}
                {list.data.items.map((m) => (
                  <button
                    key={m.uid}
                    type="button"
                    onClick={() => setUid(m.uid)}
                    style={{
                      display: 'block', width: '100%', textAlign: 'right', padding: '10px 12px',
                      border: 'none', borderBottom: '1px solid var(--border)',
                      background: uid === m.uid ? 'var(--accent-soft)' : 'transparent',
                      color: 'inherit', cursor: 'pointer', fontFamily: 'inherit',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ fontSize: 13, fontWeight: m.seen ? 500 : 700 }}>{m.from.name || m.from.address}</strong>
                      <span style={muted}>{fmtDate(m.date)}</span>
                    </div>
                    <div style={{ fontSize: 13, fontWeight: m.seen ? 400 : 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {m.flagged ? '★ ' : ''}{m.subject}
                    </div>
                    <div style={{ ...muted, display: 'flex', gap: 8 }}>
                      <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.to}</span>
                      {m.ticket && (
                        <span style={{ color: m.ticket.status === 'closed' ? 'var(--muted)' : 'var(--accent)', whiteSpace: 'nowrap' }}>
                          {STATUS_FA[m.ticket.status] ?? m.ticket.status}
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
              <div>
                {uid === null && <p style={muted}>برای خواندن، یک پیام را انتخاب کنید.</p>}
                {uid !== null && <ResourceMessage status={detail.status} error={detail.error} retry={detail.retry} />}
                {uid !== null && detail.data && (
                  <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14 }}>
                    <h3 style={{ fontSize: 15, margin: '0 0 6px' }}>{detail.data.subject}</h3>
                    <div style={{ ...muted, marginBottom: 8 }}>
                      از {detail.data.from.name ? `${detail.data.from.name} <${detail.data.from.address}>` : detail.data.from.address} • {fmtDate(detail.data.date)}
                    </div>
                    <div style={{ ...muted, marginBottom: 10 }}>به {detail.data.to}</div>
                    {writable && (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                        <button type="button" style={btn} disabled={busy} onClick={startReply}>پاسخ</button>
                        <button type="button" style={btnGhost} disabled={busy} onClick={() => void doAction(detail.data?.flagged ? 'flag' : 'unflag')}>
                          {detail.data.flagged ? 'برداشتن ستاره' : 'ستاره'}
                        </button>
                        <button type="button" style={btnGhost} disabled={busy} onClick={() => void doAction('unseen')}>خوانده‌نشده</button>
                        <button type="button" style={btnGhost} disabled={busy} onClick={() => void doAction('delete')}>حذف (سطل زباله)</button>
                      </div>
                    )}

                    {detail.data.messageId && (
                      <div style={{ border: '1px dashed var(--border)', borderRadius: 10, padding: 12, marginBottom: 12 }}>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <span style={muted}>وضعیت تیکت:</span>
                          <select style={{ ...input, maxWidth: 140 }} value={tStatus} onChange={(e) => setTStatus(e.target.value)} disabled={!writable}>
                            {Object.entries(STATUS_FA).map(([k, v]) => (
                              <option key={k} value={k}>{v}</option>
                            ))}
                          </select>
                          <input
                            style={{ ...input, maxWidth: 220 }}
                            placeholder="برچسب‌ها (با کاما)"
                            value={tLabels}
                            onChange={(e) => setTLabels(e.target.value)}
                            disabled={!writable}
                          />
                          {writable && <button type="button" style={btn} disabled={busy} onClick={() => void saveTicket()}>ذخیره تیکت</button>}
                        </div>
                        {(ticketRes.data?.ticket?.notes?.length ?? 0) > 0 && (
                          <div style={{ marginTop: 10 }}>
                            <div style={{ ...muted, marginBottom: 4 }}>یادداشت‌های داخلی:</div>
                            {ticketRes.data!.ticket!.notes!.map((n) => (
                              <div key={n.id} style={{ fontSize: 12.5, borderRight: '2px solid var(--border)', padding: '2px 8px', marginBottom: 4 }}>
                                <span>{n.body}</span> <span style={muted}>— {fmtDate(n.createdAt)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {writable && (
                          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                            <input
                              style={input}
                              placeholder="یادداشت داخلی (به کاربر ارسال نمی‌شود)"
                              value={tNote}
                              onChange={(e) => setTNote(e.target.value)}
                            />
                            <button type="button" style={btnGhost} disabled={noteBusy || !tNote.trim()} onClick={() => void addNote()}>افزودن یادداشت</button>
                          </div>
                        )}
                      </div>
                    )}

                    {detail.data.attachments.length > 0 && (
                      <div style={{ ...muted, marginBottom: 10 }}>
                        پیوست‌ها: {detail.data.attachments.map((a) => `${a.filename} (${fmtSize(a.size)})`).join(' • ')}
                      </div>
                    )}
                    {detail.data.html ? (
                      <iframe
                        title="محتوای ایمیل"
                        sandbox=""
                        srcDoc={detail.data.html}
                        style={{ width: '100%', height: 420, border: '1px solid var(--border)', borderRadius: 8, background: '#fff' }}
                      />
                    ) : (
                      <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, lineHeight: 1.9, margin: 0 }}>{detail.data.text}</pre>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </AdminSection>
      )}

      {tab === 'compose' && (
        <AdminSection title="نوشتن ایمیل">
          <div style={{ display: 'grid', gap: 10, maxWidth: 720 }}>
            <label style={muted}>
              فرستنده
              <select style={{ ...input, marginTop: 4 }} value={cFrom} onChange={(e) => setCFrom(e.target.value)}>
                {senders.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
            <input dir="ltr" style={input} type="email" placeholder="گیرنده — name@example.com" value={cTo} onChange={(e) => setCTo(e.target.value)} aria-label="گیرنده" />
            <input style={input} type="text" placeholder="موضوع" value={cSubject} onChange={(e) => setCSubject(e.target.value)} aria-label="موضوع" />
            {(canned.data?.replies?.length ?? 0) > 0 && (
              <select
                style={input}
                value=""
                onChange={(e) => {
                  const r = canned.data?.replies.find((x) => x.id === e.target.value);
                  if (r) setCText((prev) => (prev.trim() ? `${prev}\n\n${r.body}` : r.body));
                }}
                aria-label="درج پاسخ آماده"
              >
                <option value="">— درج پاسخ آماده —</option>
                {canned.data!.replies.map((r) => (
                  <option key={r.id} value={r.id}>{r.title}</option>
                ))}
              </select>
            )}
            <textarea
              style={{ ...input, minHeight: 220, fontFamily: 'inherit', lineHeight: 1.8 }}
              placeholder="متن ایمیل (متن ساده)"
              value={cText}
              onChange={(e) => setCText(e.target.value)}
              aria-label="متن ایمیل"
            />
            <label style={muted}>
              پیوست‌ها (حداکثر ۵ فایل / ۱۰ مگابایت)
              <input type="file" multiple onChange={(e) => void onPickFiles(e.target.files)} style={{ display: 'block', marginTop: 4 }} disabled={!writable} />
            </label>
            {attachments.length > 0 && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {attachments.map((a, i) => (
                  <span key={i} style={{ ...muted, border: '1px solid var(--border)', borderRadius: 8, padding: '2px 8px', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                    {a.filename} ({fmtSize(a.size)})
                    <button type="button" style={{ ...btnGhost, padding: '0 6px' }} onClick={() => setAttachments(attachments.filter((_, j) => j !== i))}>×</button>
                  </span>
                ))}
              </div>
            )}
            {writable ? (
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <button type="button" style={btn} disabled={sending} onClick={() => void sendCompose()}>
                  {sending ? tr('loading') : 'ارسال ایمیل'}
                </button>
                {feedback && <span role="status" style={{ color: 'var(--accent)', fontSize: 13 }}>{feedback}</span>}
              </div>
            ) : (
              <p style={muted}>فقط مشاهده (دسترسی نوشتن ندارید).</p>
            )}
            {cInReplyTo && <p style={muted}>در پاسخ به پیام: <span dir="ltr">{cInReplyTo}</span></p>}
          </div>
        </AdminSection>
      )}

      {tab === 'templates' && (
        <AdminSection title="قالب‌های ایمیل تراکنشی">
          <ResourceMessage status={templates.status} error={templates.error} retry={templates.retry} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            {(templates.data?.templates ?? []).map((t) => (
              <button key={t.key} type="button" style={tKey === t.key ? btn : btnGhost} onClick={() => { setTplLoadedKey(''); setTKey(t.key); setTplFeedback(''); }}>
                {t.label}{t.customized ? ' •' : ''}
              </button>
            ))}
          </div>
          <div style={{ display: 'grid', gap: 10, maxWidth: 760 }}>
            <p style={{ ...muted, margin: 0 }}>
              متغیرهای قابل استفاده: <span dir="ltr">{tKey === 'verify_email' ? '{{link}} {{email}}' : '{{code}} {{minutes}} {{email}}'}</span> — نقطه (•) یعنی قالب ویرایش‌شده است.
            </p>
            <label style={muted}>
              موضوع
              <input style={{ ...input, marginTop: 4 }} value={tplSubject} onChange={(e) => setTplSubject(e.target.value)} disabled={!writable} />
            </label>
            <label style={muted}>
              متن ساده
              <textarea style={{ ...input, marginTop: 4, minHeight: 120, fontFamily: 'inherit' }} value={tplText} onChange={(e) => setTplText(e.target.value)} disabled={!writable} />
            </label>
            <label style={muted}>
              متن HTML
              <textarea dir="ltr" style={{ ...input, marginTop: 4, minHeight: 180, fontFamily: 'monospace', fontSize: 12.5 }} value={tplHtml} onChange={(e) => setTplHtml(e.target.value)} disabled={!writable} />
            </label>
            {writable && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button type="button" style={btn} onClick={() => void saveTemplate()}>ذخیره قالب</button>
                <button type="button" style={btnGhost} onClick={() => void resetTemplate()}>بازگشت به پیش‌فرض</button>
                <input dir="ltr" type="email" style={{ ...input, maxWidth: 220 }} placeholder="ایمیل تست (پیش‌فرض: شما)" value={tplTestTo} onChange={(e) => setTplTestTo(e.target.value)} />
                <button type="button" style={btnGhost} onClick={() => void testTemplate()}>ارسال تست</button>
                {tplFeedback && <span role="status" style={{ color: 'var(--accent)', fontSize: 13 }}>{tplFeedback}</span>}
              </div>
            )}
          </div>
        </AdminSection>
      )}

      {tab === 'health' && (
        <>
          <AdminSection title="سلامت ایمیل (DNS و تحویل)">
            <ResourceMessage status={health.status} error={health.error} retry={health.retry} />
            {health.data && (
              <>
                <p style={muted}>
                  SMTP: <span dir="ltr">{health.data.smtp.user} @ {health.data.smtp.host}:{health.data.smtp.port}</span> —{' '}
                  {health.data.smtp.configured ? 'تنظیم‌شده' : 'تنظیم نشده'}
                </p>
                {health.data.checks.map((c) => (
                  <div key={c.key} style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                    <span style={{ color: c.ok ? 'var(--success, #1f7a3d)' : 'var(--danger-fg, #9b2c1c)', fontWeight: 700, minWidth: 34 }}>{c.ok ? '✓' : '✗'}</span>
                    <span style={{ minWidth: 200, fontSize: 13 }}>{c.label}</span>
                    <span dir="ltr" style={{ ...muted, wordBreak: 'break-word', textAlign: 'left', flex: 1 }}>{c.detail}</span>
                  </div>
                ))}
                <p style={{ ...muted, marginTop: 10 }}>
                  فهرست لغو/مسدود: {health.data.suppression.total} (از جمله bounce: {health.data.suppression.bounces})
                </p>
                {writable && (
                  <button type="button" style={btnGhost} disabled={healthBusy === 'scan'} onClick={() => void scanBounces()}>
                    {healthBusy === 'scan' ? tr('loading') : 'اسکن نامه‌های برگشتی (bounce) و مسدودسازی'}
                  </button>
                )}
                {healthFeedback && <p role="status" style={{ ...muted, color: 'var(--accent)' }}>{healthFeedback}</p>}
              </>
            )}
          </AdminSection>

          <AdminSection title="فهرست لغو عضویت / مسدود">
            <ResourceMessage status={suppression.status} error={suppression.error} retry={suppression.retry} />
            {suppression.data && suppression.data.rows.length === 0 && <p style={muted}>خالی است.</p>}
            {suppression.data && suppression.data.rows.length > 0 && (
              <div style={{ maxHeight: 360, overflow: 'auto' }}>
                {suppression.data.rows.map((r) => (
                  <div key={r.email} style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
                    <span dir="ltr" style={{ fontSize: 12.5 }}>{r.email}</span>
                    <span style={muted}>{r.reason ?? ''} • {fmtDate(r.createdAt)}</span>
                    {writable && (
                      <button type="button" style={btnGhost} onClick={() => void removeSuppression(r.email)}>حذف</button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </AdminSection>
        </>
      )}
    </AdminGate>
  );
}
