'use client';

/**
 * /admin/mail — admin mail panel: IMAP inbox/sent for support@kanzhe.ir,
 * compose (send + file in Sent) and bulk campaigns with audience snapshots.
 *
 * All endpoints live under /api/v1/admin/mail (mail-admin.ts) and are gated by
 * the same `config` permission as the SMTP settings on /admin/config.
 */
import { useState } from 'react';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminSection, AdminLoading, btn, btnGhost, input, muted, table, td, th, statCard, statValue, statGrid } from '../admin-ui';

interface Overview {
  mailbox: { address: string; total: number; unseen: number; configured: boolean; error: string | null };
  audience: { users: number; verified: number; unverified: number; optOut: number };
  campaigns: { total: number; byStatus: Record<string, number> };
}

interface MailItem {
  uid: number;
  seq: number;
  subject: string;
  from: { name: string; address: string };
  to: string;
  date: string;
  seen: boolean;
  flagged: boolean;
  size: number;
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

interface CampaignRow {
  id: string;
  name: string;
  subject: string;
  audience: string;
  status: string;
  totalCount: number;
  sentCount: number;
  failCount: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface CampaignDetail {
  campaign: CampaignRow & { bodyHtml: string; bodyText: string };
  recipients: { sent: number; failedSample: Array<{ email: string; error: string | null; createdAt: string }> };
}

const AUDIENCE_LABEL: Record<string, string> = {
  verified: 'کاربران با ایمیل تاییدشده',
  all: 'همه کاربران',
  unverified: 'ایمیل‌های تاییدنشده',
  active30: 'فعال‌ها در ۳۰ روز اخیر',
};

const STATUS_LABEL: Record<string, string> = {
  draft: 'پیش‌نویس',
  sending: 'در حال ارسال',
  sent: 'ارسال‌شده',
  cancelled: 'لغوشده',
  failed: 'ناموفق',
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

type Tab = 'inbox' | 'compose' | 'campaigns';

export default function AdminMailPage() {
  const { t: tr } = useLocale();
  const { canRead, canWrite, setMsg } = useAdmin();
  const allowed = canRead('config');
  const writable = canWrite('config');

  const [tab, setTab] = useState<Tab>('inbox');
  const overview = useResource<Overview>(allowed ? '/admin/mail/overview' : null);

  // ---- inbox state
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

  async function doAction(action: 'seen' | 'unseen' | 'flag' | 'unflag' | 'delete') {
    if (uid === null) return;
    setBusy(true);
    const out = await adminRequest('/admin/mail/action', { method: 'POST', body: { folder, uid, action } });
    setBusy(false);
    if (!out.ok) {
      setFeedback(out.error ?? tr('error'));
      setMsg(out.error ?? tr('error'));
      return;
    }
    if (action === 'delete') {
      setUid(null);
      setFeedback('به سطل زباله منتقل شد.');
    }
    list.retry();
    detail.retry();
  }

  // ---- compose state
  const [cFrom, setCFrom] = useState<'support@kanzhe.ir' | 'noreply@kanzhe.ir'>('support@kanzhe.ir');
  const [cTo, setCTo] = useState('');
  const [cSubject, setCSubject] = useState('');
  const [cText, setCText] = useState('');
  const [cInReplyTo, setCInReplyTo] = useState('');
  const [cReferences, setCReferences] = useState('');
  const [sending, setSending] = useState(false);

  function startReply() {
    if (!detail.data) return;
    const d = detail.data;
    setCFrom('support@kanzhe.ir');
    setCTo(d.from.address);
    setCSubject(d.subject.toLowerCase().startsWith('re:') ? d.subject : `Re: ${d.subject}`);
    setCText(d.text ? `\n\n--- پیام اصلی ---\n${d.text.slice(0, 800)}` : '');
    setCInReplyTo(d.messageId ?? '');
    setCReferences([d.references, d.messageId].filter(Boolean).join(' ').trim());
    setTab('compose');
    setFeedback('');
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
    } else {
      setFeedback(out.error ?? tr('error'));
    }
  }

  // ---- campaigns state
  const campaigns = useResource<{ campaigns: CampaignRow[] }>(allowed && tab === 'campaigns' ? '/admin/mail/campaigns' : null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const campaignDetail = useResource<CampaignDetail>(allowed && tab === 'campaigns' && selectedId ? `/admin/mail/campaigns/${selectedId}` : null);

  const [cpName, setCpName] = useState('');
  const [cpSubject, setCpSubject] = useState('');
  const [cpAudience, setCpAudience] = useState('verified');
  const [cpHtml, setCpHtml] = useState('');
  const [cpSaving, setCpSaving] = useState(false);
  const [cpFeedback, setCpFeedback] = useState('');
  const [cpTestTo, setCpTestTo] = useState('');
  const audiencePreview = useResource<{ count: number; sample: Array<{ email: string; name: string }> }>(
    allowed && tab === 'campaigns' ? `/admin/mail/audience?audience=${cpAudience}` : null
  );

  async function createCampaign() {
    if (!cpName.trim() || !cpSubject.trim() || !cpHtml.trim()) {
      setCpFeedback('نام، موضوع و متن HTML کمپین لازم است.');
      return;
    }
    setCpSaving(true);
    setCpFeedback('');
    const out = await adminRequest<{ campaign?: { id: string } }>('/admin/mail/campaigns', {
      method: 'POST',
      body: { name: cpName.trim(), subject: cpSubject.trim(), bodyHtml: cpHtml, audience: cpAudience },
    });
    setCpSaving(false);
    if (out.ok && out.data?.campaign?.id) {
      setCpFeedback('کمپین ذخیره شد (پیش‌نویس).');
      setSelectedId(out.data.campaign.id);
      setCpName('');
      setCpSubject('');
      setCpHtml('');
      campaigns.retry();
    } else {
      setCpFeedback(out.error ?? tr('error'));
    }
  }

  async function campaignAction(id: string, action: 'test' | 'start' | 'cancel' | 'delete') {
    if (action === 'start') {
      const count = audiencePreview.data?.count ?? 0;
      if (!window.confirm(`ارسال به ${count} گیرنده شروع شود؟ این کار قابل بازگشت نیست.`)) return;
    }
    if (action === 'delete' && !window.confirm('این کمپین حذف شود؟')) return;
    setCpFeedback('');
    if (action === 'delete') {
      const out = await adminRequest(`/admin/mail/campaigns/${id}`, { method: 'DELETE' });
      if (out.ok) {
        setSelectedId(null);
        campaigns.retry();
        setCpFeedback('کمپین حذف شد.');
      } else setCpFeedback(out.error ?? tr('error'));
      return;
    }
    const path = action === 'test' ? `/admin/mail/campaigns/${id}/test` : `/admin/mail/campaigns/${id}/${action}`;
    const out = await adminRequest<{ ok?: boolean; total?: number; to?: string }>(path, {
      method: 'POST',
      body: action === 'test' ? { to: cpTestTo.trim() || undefined } : {},
    });
    if (out.ok) {
      setCpFeedback(
        action === 'test'
          ? `ایمیل تست به ${(out.data?.to || cpTestTo || 'ایمیل شما')} ارسال شد.`
          : action === 'start'
            ? `ارسال به ${out.data?.total ?? 0} گیرنده شروع شد.`
            : 'لغو شد.'
      );
      campaigns.retry();
      campaignDetail.retry();
    } else setCpFeedback(out.error ?? tr('error'));
  }

  return (
    <AdminGate allow={allowed}>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        {(
          [
            ['inbox', 'صندوق ورودی'],
            ['compose', 'نوشتن ایمیل'],
            ['campaigns', 'کمپین‌های گروهی'],
          ] as Array<[Tab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              setTab(id);
              setFeedback('');
            }}
            style={tab === id ? btn : btnGhost}
          >
            {label}
          </button>
        ))}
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
            <div style={muted}>لغو عضویت خبرنامه</div>
            <div style={statValue}>{overview.data.audience.optOut}</div>
          </div>
          <div style={statCard}>
            <div style={muted}>کمپین‌ها</div>
            <div style={statValue}>{overview.data.campaigns.total}</div>
            <div style={muted}>{(overview.data.campaigns.byStatus.sending ?? 0) > 0 ? 'یکی در حال ارسال' : 'همه بی‌کار'}</div>
          </div>
        </div>
      )}
      {overview.data?.mailbox.error && (
        <p style={{ ...muted, color: 'var(--danger-fg, #9b2c1c)' }}>IMAP: {overview.data.mailbox.error}</p>
      )}

      {tab === 'inbox' && (
        <AdminSection title="صندوق نامه">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
            {FOLDERS.map((f) => (
              <button
                key={f.path}
                type="button"
                style={folder === f.path ? btn : btnGhost}
                onClick={() => {
                  setFolder(f.path);
                  setUid(null);
                  setPage(0);
                }}
              >
                {f.label}
              </button>
            ))}
            <input
              type="search"
              style={{ ...input, maxWidth: 220 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setSearchApplied(search.trim());
                  setPage(0);
                  setUid(null);
                }
              }}
              placeholder="جستجو در نامه‌ها…"
              aria-label="جستجوی ایمیل"
            />
            <button
              type="button"
              style={btnGhost}
              onClick={() => {
                setSearchApplied(search.trim());
                setPage(0);
                list.retry();
              }}
            >
              جستجو
            </button>
            <button type="button" style={btnGhost} onClick={() => list.retry()}>
              به‌روزرسانی
            </button>
          </div>
          {feedback && <p style={{ ...muted, color: 'var(--accent)' }}>{feedback}</p>}
          <ResourceMessage status={list.status} error={list.error} retry={list.retry} />
          {list.data && (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)', gap: 14 }}>
              <div style={{ maxHeight: 560, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 10 }}>
                {list.data.items.length === 0 && <p style={{ ...muted, padding: 14 }}>پیامی در این پوشه نیست.</p>}
                {list.data.items.map((m) => (
                  <button
                    key={m.uid}
                    type="button"
                    onClick={() => setUid(m.uid)}
                    style={{
                      display: 'block',
                      width: '100%',
                      textAlign: 'right',
                      padding: '10px 12px',
                      borderBottom: '1px solid var(--border)',
                      background: uid === m.uid ? 'var(--accent-soft)' : 'transparent',
                      color: 'inherit',
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                      border: 'none',
                      borderBottomStyle: 'solid',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ fontSize: 13, fontWeight: m.seen ? 500 : 700 }}>{m.from.name || m.from.address}</strong>
                      <span style={muted}>{fmtDate(m.date)}</span>
                    </div>
                    <div style={{ fontSize: 13, fontWeight: m.seen ? 400 : 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {m.flagged ? '★ ' : ''}
                      {m.subject}
                    </div>
                    <div style={{ ...muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.to}</div>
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
                        <button type="button" style={btn} disabled={busy} onClick={startReply}>
                          پاسخ
                        </button>
                        <button
                          type="button"
                          style={btnGhost}
                          disabled={busy}
                          onClick={() => void doAction(detail.data?.flagged ? 'flag' : 'unflag')}
                        >
                          {detail.data.flagged ? 'برداشتن ستاره' : 'ستاره'}
                        </button>
                        <button
                          type="button"
                          style={btnGhost}
                          disabled={busy}
                          onClick={() => void doAction('unseen')}
                        >
                          علامت‌گذاری خوانده‌نشده
                        </button>
                        <button type="button" style={btnGhost} disabled={busy} onClick={() => void doAction('delete')}>
                          حذف (سطل زباله)
                        </button>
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
          {list.data && list.data.total > 25 && (
            <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
              <button type="button" style={btnGhost} disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                صفحه قبل
              </button>
              <span style={muted}>صفحه {page + 1}</span>
              <button type="button" style={btnGhost} disabled={(page + 1) * 25 >= list.data.total} onClick={() => setPage((p) => p + 1)}>
                صفحه بعد
              </button>
            </div>
          )}
        </AdminSection>
      )}

      {tab === 'compose' && (
        <AdminSection title="نوشتن ایمیل">
          <div style={{ display: 'grid', gap: 10, maxWidth: 720 }}>
            <label style={muted}>
              فرستنده
              <select style={{ ...input, marginTop: 4 }} value={cFrom} onChange={(e) => setCFrom(e.target.value as typeof cFrom)}>
                <option value="support@kanzhe.ir">پشتیبانی کانژه — support@kanzhe.ir</option>
                <option value="noreply@kanzhe.ir">کانژه — noreply@kanzhe.ir</option>
              </select>
            </label>
            <input dir="ltr" style={input} type="email" placeholder="گیرنده — name@example.com" value={cTo} onChange={(e) => setCTo(e.target.value)} aria-label="گیرنده" />
            <input style={input} type="text" placeholder="موضوع" value={cSubject} onChange={(e) => setCSubject(e.target.value)} aria-label="موضوع" />
            <textarea
              style={{ ...input, minHeight: 220, fontFamily: 'inherit', lineHeight: 1.8 }}
              placeholder="متن ایمیل (متن ساده)"
              value={cText}
              onChange={(e) => setCText(e.target.value)}
              aria-label="متن ایمیل"
            />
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
            {cInReplyTo && (
              <p style={muted}>
                در پاسخ به پیام: <span dir="ltr">{cInReplyTo}</span>
              </p>
            )}
          </div>
        </AdminSection>
      )}

      {tab === 'campaigns' && (
        <>
          <AdminSection title="کمپین تازه">
            <div style={{ display: 'grid', gap: 10, maxWidth: 760 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <input style={input} placeholder="نام کمپین (داخلی)" value={cpName} onChange={(e) => setCpName(e.target.value)} aria-label="نام کمپین" />
                <select style={input} value={cpAudience} onChange={(e) => setCpAudience(e.target.value)} aria-label="گروه مخاطب">
                  {Object.entries(AUDIENCE_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <input style={input} placeholder="موضوع ایمیل (می‌تواند {{name}} داشته باشد)" value={cpSubject} onChange={(e) => setCpSubject(e.target.value)} aria-label="موضوع کمپین" />
              <textarea
                style={{ ...input, minHeight: 180, fontFamily: 'monospace', direction: 'ltr', fontSize: 12.5 }}
                placeholder="<p>سلام {{name}}، …</p>  —  متغیرها: {{name}} {{email}} {{unsubscribeUrl}}"
                value={cpHtml}
                onChange={(e) => setCpHtml(e.target.value)}
                aria-label="متن HTML کمپین"
              />
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={muted}>
                  مخاطبان این گروه: {audiencePreview.data ? audiencePreview.data.count : '…'}
                </span>
                <button type="button" style={btn} disabled={cpSaving || !writable} onClick={() => void createCampaign()}>
                  {cpSaving ? tr('loading') : 'ذخیره به‌عنوان پیش‌نویس'}
                </button>
                {cpFeedback && <span role="status" style={{ color: 'var(--accent)', fontSize: 13 }}>{cpFeedback}</span>}
              </div>
            </div>
          </AdminSection>

          <AdminSection title="کمپین‌ها">
            <ResourceMessage status={campaigns.status} error={campaigns.error} retry={campaigns.retry} />
            {campaigns.data && (
              <table style={table}>
                <thead>
                  <tr>
                    <th style={th}>نام</th>
                    <th style={th}>موضوع</th>
                    <th style={th}>گروه</th>
                    <th style={th}>وضعیت</th>
                    <th style={th}>ارسال</th>
                    <th style={th}>تاریخ</th>
                    <th style={th} />
                  </tr>
                </thead>
                <tbody>
                  {campaigns.data.campaigns.map((c) => (
                    <tr key={c.id}>
                      <td style={td}>{c.name}</td>
                      <td style={td}>{c.subject}</td>
                      <td style={td}>{AUDIENCE_LABEL[c.audience] ?? c.audience}</td>
                      <td style={td}>{STATUS_LABEL[c.status] ?? c.status}</td>
                      <td style={td}>
                        {c.sentCount}/{c.totalCount}
                        {c.failCount > 0 ? ` (${c.failCount} خطا)` : ''}
                      </td>
                      <td style={td}>{fmtDate(c.createdAt)}</td>
                      <td style={td}>
                        <button type="button" style={btnGhost} onClick={() => setSelectedId(c.id)}>
                          جزئیات
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {campaigns.data && campaigns.data.campaigns.length === 0 && <p style={muted}>هنوز کمپینی نساخته‌اید.</p>}

            {selectedId && (
              <div style={{ marginTop: 16, border: '1px solid var(--border)', borderRadius: 10, padding: 14 }}>
                <ResourceMessage status={campaignDetail.status} error={campaignDetail.error} retry={campaignDetail.retry} />
                {campaignDetail.data && (
                  <>
                    <h3 style={{ fontSize: 15, margin: '0 0 4px' }}>{campaignDetail.data.campaign.name}</h3>
                    <p style={muted}>
                      وضعیت: {STATUS_LABEL[campaignDetail.data.campaign.status] ?? campaignDetail.data.campaign.status} • ارسال‌شده: {campaignDetail.data.recipients.sent} از{' '}
                      {campaignDetail.data.campaign.totalCount}
                    </p>
                    {writable && (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '10px 0' }}>
                        <input
                          dir="ltr"
                          type="email"
                          style={{ ...input, maxWidth: 220 }}
                          placeholder="ایمیل تست (پیش‌فرض: ایمیل شما)"
                          value={cpTestTo}
                          onChange={(e) => setCpTestTo(e.target.value)}
                          aria-label="ایمیل تست"
                        />
                        <button type="button" style={btnGhost} onClick={() => void campaignAction(selectedId, 'test')}>
                          ارسال تست
                        </button>
                        {(campaignDetail.data.campaign.status === 'draft' || campaignDetail.data.campaign.status === 'cancelled') && (
                          <button type="button" style={btn} onClick={() => void campaignAction(selectedId, 'start')}>
                            شروع ارسال گروهی
                          </button>
                        )}
                        {campaignDetail.data.campaign.status === 'sending' && (
                          <button type="button" style={btnGhost} onClick={() => void campaignAction(selectedId, 'cancel')}>
                            لغو ارسال
                          </button>
                        )}
                        {campaignDetail.data.campaign.status !== 'sending' && (
                          <button type="button" style={btnGhost} onClick={() => void campaignAction(selectedId, 'delete')}>
                            حذف کمپین
                          </button>
                        )}
                      </div>
                    )}
                    {campaignDetail.data.recipients.failedSample.length > 0 && (
                      <div>
                        <h4 style={{ ...muted, marginBottom: 4 }}>خطاهای اخیر:</h4>
                        {campaignDetail.data.recipients.failedSample.map((f, i) => (
                          <div key={i} dir="ltr" style={{ ...muted, textAlign: 'left' }}>
                            {f.email}: {f.error}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </AdminSection>
        </>
      )}
    </AdminGate>
  );
}
