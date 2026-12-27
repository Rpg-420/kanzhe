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
import { useConfirm } from '../../components/confirm-dialog';
import { IconCheck, IconClose, IconStar } from '../../components/Icons';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btn, btnGhost, input, muted, statCard, statValue, statGrid } from '../admin-ui';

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
  sampleVars?: string[];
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

interface FolderRow {
  path: string;
  name: string;
  specialUse: string | null;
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
type Tone = 'ok' | 'error';

export default function AdminMailPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite } = useAdmin();
  const { confirm, dialog } = useConfirm();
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
  const [feedbackTone, setFeedbackTone] = useState<Tone>('ok');

  function notify(text: string, tone: Tone = 'ok') {
    setFeedback(text);
    setFeedbackTone(tone);
  }

  const foldersRes = useResource<{ folders?: FolderRow[] }>(allowed && tab === 'inbox' ? '/admin/mail/folders' : null);
  const folderOptions = (() => {
    const apiFolders = foldersRes.data?.folders ?? [];
    if (apiFolders.length > 0) {
      return apiFolders.map((f) => {
        const su = (f.specialUse ?? '').toLowerCase();
        const label = su === '\\inbox' || f.path.toUpperCase() === 'INBOX' ? tr('mailFolderInbox')
          : su === '\\sent' ? tr('mailFolderSent')
          : su === '\\trash' ? tr('mailFolderTrash')
          : su === '\\drafts' ? tr('mailFolderDrafts')
          : su === '\\junk' ? tr('mailFolderSpam')
          : su === '\\archive' ? tr('mailFolderArchive')
          : f.name || f.path;
        return { path: f.path, label };
      });
    }
    return [
      { path: 'INBOX', label: tr('mailFolderInbox') },
      { path: 'Sent', label: tr('mailFolderSent') },
      { path: 'Trash', label: tr('mailFolderTrash') },
    ];
  })();

  function statusLabel(status: string): string {
    switch (status) {
      case 'open': return tr('mailTicketOpen');
      case 'pending': return tr('mailTicketPending');
      case 'closed': return tr('mailTicketClosed');
      case 'spam': return tr('mailTicketSpam');
      default: return status;
    }
  }

  function fmtSize(n: number): string {
    if (n < 1024) return `${num(n)} B`;
    if (n < 1024 * 1024) return `${num(Math.round(n / 1024))} KB`;
    return `${num(Number((n / 1024 / 1024).toFixed(1)))} MB`;
  }

  const list = useResource<{ folder: string; total: number; page: number; limit: number; items: MailItem[] }>(
    allowed && tab === 'inbox' ? `/admin/mail/messages?folder=${encodeURIComponent(folder)}&page=${page}&search=${encodeURIComponent(searchApplied)}` : null
  );
  const detail = useResource<MessageDetail>(allowed && tab === 'inbox' && uid !== null ? `/admin/mail/message?folder=${encodeURIComponent(folder)}&uid=${uid}` : null);
  // A delete or a narrowed search can leave `page` past the last page: clamp it
  // so the list never sits empty with the pagination controls gone.
  useEffect(() => {
    if (!list.data || list.data.limit <= 0) return;
    const maxPage = Math.max(0, Math.ceil(list.data.total / list.data.limit) - 1);
    if (page > maxPage) setPage(maxPage);
  }, [list.data, page]);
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
    if (action === 'delete') {
      const subject = detail.data?.subject ?? '';
      if (!(await confirm(tr('mailDeleteConfirm', { subject })))) return;
    }
    setBusy(true);
    const out = await adminRequest('/admin/mail/action', { method: 'POST', body: { folder, uid, action } });
    setBusy(false);
    if (!out.ok) {
      notify(out.error ?? tr('error'), 'error');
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
      notify(out.error ?? tr('error'), 'error');
      return;
    }
    notify(tr('mailTicketSaved'), 'ok');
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
      notify(out.error ?? tr('error'), 'error');
      return;
    }
    setTNote('');
    ticketRes.retry();
  }

  async function addCanned() {
    if (!newCannedTitle.trim() || !newCannedBody.trim()) return;
    const out = await adminRequest('/admin/mail/canned', { method: 'POST', body: { title: newCannedTitle.trim(), body: newCannedBody } });
    if (!out.ok) {
      notify(out.error ?? tr('error'), 'error');
      return;
    }
    setNewCannedTitle('');
    setNewCannedBody('');
    canned.retry();
  }

  async function removeCanned(id: string, title: string) {
    if (!(await confirm(tr('mailCannedRemoveConfirm', { title })))) return;
    const out = await adminRequest(`/admin/mail/canned/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!out.ok) {
      notify(out.error ?? tr('error'), 'error');
      return;
    }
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
    // Reply from whichever allowed sender actually received the message.
    const recipient = senders.find((s) => (d.to ?? '').toLowerCase().includes(s.toLowerCase()));
    setCFrom(recipient ?? senders[0] ?? 'support@kanzhe.ir');
    setCTo(d.from.address);
    setCSubject(d.subject.toLowerCase().startsWith('re:') ? d.subject : `Re: ${d.subject}`);
    setCText(d.text ? `\n\n--- ${tr('mailOriginalMessage')} ---\n${d.text.slice(0, 800)}` : '');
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
        notify(tr('mailPickSizeError'), 'error');
        break;
      }
      const b64 = await readFileBase64(f);
      next.push({ filename: f.name, contentType: f.type || 'application/octet-stream', contentBase64: b64, size: f.size });
    }
    setAttachments(next);
  }

  async function sendCompose() {
    if (!cTo.trim() || !cSubject.trim() || !cText.trim()) {
      notify(tr('mailRequiredError'), 'error');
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
      notify(tr('mailSent', { id: out.data?.messageId ?? '' }), 'ok');
      setCTo('');
      setCSubject('');
      setCText('');
      setCInReplyTo('');
      setCReferences('');
      setAttachments([]);
    } else {
      notify(out.error ?? tr('error'), 'error');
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
  const [tplTone, setTplTone] = useState<Tone>('ok');
  const [tplTestTo, setTplTestTo] = useState('');

  function tplNotify(text: string, tone: Tone) {
    setTplFeedback(text);
    setTplTone(tone);
  }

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
    const out = await adminRequest(`/admin/mail/templates/${encodeURIComponent(tKey)}`, { method: 'PUT', body: { subject: tplSubject, bodyText: tplText, bodyHtml: tplHtml } });
    if (out.ok) {
      tplNotify(tr('mailTemplateSaved'), 'ok');
      templates.retry();
    } else tplNotify(out.error ?? tr('error'), 'error');
  }

  async function resetTemplate() {
    if (!(await confirm(tr('mailTemplateResetConfirm', { key: tKey })))) return;
    setTplFeedback('');
    const out = await adminRequest(`/admin/mail/templates/${encodeURIComponent(tKey)}`, { method: 'DELETE' });
    if (out.ok) {
      setTplLoadedKey('');
      tplNotify(tr('mailTemplateResetDone'), 'ok');
      templates.retry();
    } else tplNotify(out.error ?? tr('error'), 'error');
  }

  async function testTemplate() {
    setTplFeedback('');
    const out = await adminRequest<{ ok?: boolean; to?: string }>(`/admin/mail/templates/${encodeURIComponent(tKey)}/test`, { method: 'POST', body: { to: tplTestTo.trim() || undefined } });
    if (out.ok) tplNotify(tr('mailTemplateTestSent', { to: out.data?.to ?? tplTestTo }), 'ok');
    else tplNotify(out.error ?? tr('error'), 'error');
  }

  // ---- health --------------------------------------------------------------
  const health = useResource<HealthData>(allowed && tab === 'health' ? '/admin/mail/health' : null);
  const suppression = useResource<{ rows: Array<{ email: string; reason: string | null; createdAt: string }> }>(
    allowed && tab === 'health' ? '/admin/mail/suppression' : null
  );
  const [healthBusy, setHealthBusy] = useState('');
  const [healthFeedback, setHealthFeedback] = useState('');
  const [healthTone, setHealthTone] = useState<Tone>('ok');

  function healthNotify(text: string, tone: Tone) {
    setHealthFeedback(text);
    setHealthTone(tone);
  }

  async function scanBounces() {
    setHealthBusy('scan');
    setHealthFeedback('');
    const out = await adminRequest<{ scanned?: number; suppressed?: string[] }>('/admin/mail/health/bounce-scan', { method: 'POST' });
    setHealthBusy('');
    if (out.ok) {
      const n = out.data?.suppressed?.length ?? 0;
      healthNotify(tr('mailBounceDone', { scanned: num(out.data?.scanned ?? 0), suppressed: num(n) }), 'ok');
      health.retry();
      suppression.retry();
    } else healthNotify(out.error ?? tr('error'), 'error');
  }

  async function removeSuppression(email: string) {
    if (!(await confirm(tr('mailSuppressionRemoveConfirm', { email })))) return;
    const out = await adminRequest('/admin/mail/suppression', { method: 'DELETE', body: { email } });
    if (!out.ok) {
      healthNotify(out.error ?? tr('error'), 'error');
      return;
    }
    suppression.retry();
    health.retry();
  }

  const tabs: Array<[Tab, string]> = [
    ['inbox', tr('mailTabInbox')],
    ['compose', tr('mailTabCompose')],
    ['templates', tr('mailTabTemplates')],
    ['health', tr('mailTabHealth')],
  ];

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        {tabs.map(([id, label]) => (
          <button key={id} type="button" onClick={() => { setTab(id); setFeedback(''); }} style={tab === id ? btn : btnGhost}>
            {label}
          </button>
        ))}
        <Link href="/admin/campaigns" style={{ ...btnGhost, textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>
          {tr('mailCampaignsLink')} ←
        </Link>
      </div>

      <ResourceMessage status={overview.status} error={overview.error} retry={overview.retry} />
      {overview.data && (
        <div style={{ ...statGrid, marginBottom: 16 }}>
          <div style={statCard}>
            <div style={muted}>{tr('mailStatMailbox', { address: overview.data.mailbox.address })}</div>
            <div style={statValue}>{num(overview.data.mailbox.unseen)}</div>
            <div style={muted}>{tr('mailStatUnseenOf', { total: num(overview.data.mailbox.total) })}</div>
          </div>
          <div style={statCard}>
            <div style={muted}>{tr('mailStatAudience')}</div>
            <div style={statValue}>{num(overview.data.audience.users)}</div>
            <div style={muted}>{tr('mailStatVerified', { n: num(overview.data.audience.verified) })}</div>
          </div>
          <div style={statCard}>
            <div style={muted}>{tr('mailStatOptOut')}</div>
            <div style={statValue}>{num(overview.data.audience.optOut)}</div>
          </div>
          <div style={statCard}>
            <div style={muted}>{tr('mailStatCampaigns')}</div>
            <div style={statValue}>{num(overview.data.campaigns.total)}</div>
            <div style={muted}>{(overview.data.campaigns.byStatus.sending ?? 0) > 0 ? tr('mailStatSending') : tr('mailStatIdle')}</div>
          </div>
        </div>
      )}
      {overview.data?.mailbox.error && (
        <p role="alert" style={{ ...muted, color: 'var(--danger-fg)' }}>{tr('mailImapError', { error: overview.data.mailbox.error })}</p>
      )}

      {tab === 'inbox' && (
        <AdminSection title={tr('mailInboxTitle')}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
            {folderOptions.map((f) => (
              <button key={f.path} type="button" style={folder === f.path ? btn : btnGhost} onClick={() => { setFolder(f.path); setUid(null); setPage(0); }}>
                {f.label}
              </button>
            ))}
            <input
              type="search"
              name="mailSearch"
              style={{ ...input, maxWidth: 220 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { setSearchApplied(search.trim()); setPage(0); setUid(null); } }}
              placeholder={tr('mailSearchPlaceholder')}
              aria-label={tr('mailSearchLabel')}
            />
            <button type="button" style={btnGhost} onClick={() => { setSearchApplied(search.trim()); setPage(0); list.retry(); }}>{tr('mailSearchAction')}</button>
            <button type="button" style={btnGhost} onClick={() => list.retry()}>{tr('mailRefreshAction')}</button>
            <button type="button" style={btnGhost} onClick={() => { setShowCannedMgr((v) => !v); canned.retry(); }}>
              {tr('mailCannedToggle')}
            </button>
          </div>
          {showCannedMgr && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12, marginBottom: 12 }}>
              <div style={{ ...muted, marginBottom: 6 }}>{tr('mailCannedHint')}</div>
              <ResourceMessage status={canned.status} error={canned.error} retry={canned.retry} />
              {(canned.data?.replies ?? []).map((r) => (
                <div key={r.id} style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', padding: '4px 0' }}>
                  <span style={{ fontSize: 13 }}>{r.title}</span>
                  {writable && <button type="button" style={btnGhost} onClick={() => void removeCanned(r.id, r.title)}>{tr('deleteAction')}</button>}
                </div>
              ))}
              {writable && (
                <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
                  <input style={input} placeholder={tr('mailCannedTitlePlaceholder')} aria-label={tr('mailCannedTitlePlaceholder')} value={newCannedTitle} onChange={(e) => setNewCannedTitle(e.target.value)} />
                  <textarea style={{ ...input, minHeight: 70 }} placeholder={tr('mailCannedBodyPlaceholder')} aria-label={tr('mailCannedBodyPlaceholder')} value={newCannedBody} onChange={(e) => setNewCannedBody(e.target.value)} />
                  <button type="button" style={btn} onClick={() => void addCanned()}>{tr('mailCannedAdd')}</button>
                </div>
              )}
            </div>
          )}
          {feedback && (
            <p role={feedbackTone === 'error' ? 'alert' : 'status'} style={{ ...muted, color: feedbackTone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)' }}>{feedback}</p>
          )}
          {foldersRes.status === 'error' && (
            <ResourceMessage status={foldersRes.status} error={foldersRes.error} retry={foldersRes.retry} />
          )}
          <AdminLoading status={list.status} hasData={list.data !== null} />
          <ResourceMessage status={list.status} error={list.error} retry={list.retry} />
          {list.data && list.data.total > list.data.limit && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
              <button type="button" style={btnGhost} disabled={page === 0} onClick={() => { setPage((v) => Math.max(0, v - 1)); setUid(null); }}>{tr('mailPagePrev')}</button>
              <span style={muted}>{tr('mailPageOf', { page: num(page + 1), total: num(Math.max(1, Math.ceil(list.data.total / list.data.limit))) })}</span>
              <button type="button" style={btnGhost} disabled={(page + 1) * list.data.limit >= list.data.total} onClick={() => { setPage((v) => v + 1); setUid(null); }}>{tr('mailPageNext')}</button>
            </div>
          )}
          {list.data && (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)', gap: 14 }}>
              <div style={{ maxHeight: 600, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 10 }}>
                {list.data.items.length === 0 && <p style={{ ...muted, padding: 14 }}>{tr('mailEmptyFolder')}</p>}
                {list.data.items.map((m) => (
                  <button
                    key={m.uid}
                    type="button"
                    onClick={() => setUid(m.uid)}
                    style={{
                      display: 'block', width: '100%', textAlign: 'start', padding: '10px 12px',
                      border: 'none', borderBottom: '1px solid var(--border)',
                      background: uid === m.uid ? 'var(--accent-soft)' : 'transparent',
                      color: 'inherit', cursor: 'pointer', fontFamily: 'inherit',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ fontSize: 13, fontWeight: m.seen ? 500 : 700 }}>{m.from.name || m.from.address}</strong>
                      <span style={muted}>{dateTime(m.date)}</span>
                    </div>
                    <div style={{ fontSize: 13, fontWeight: m.seen ? 400 : 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {m.flagged && <IconStar size={12} />} {m.subject}
                    </div>
                    <div style={{ ...muted, display: 'flex', gap: 8 }}>
                      <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.to}</span>
                      {m.ticket && (
                        <span style={{ color: m.ticket.status === 'closed' ? 'var(--muted)' : 'var(--accent)', whiteSpace: 'nowrap' }}>
                          {statusLabel(m.ticket.status)}
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
              <div>
                {uid === null && <p style={muted}>{tr('mailSelectPrompt')}</p>}
                {uid !== null && <AdminLoading status={detail.status} hasData={detail.data !== null} />}
                {uid !== null && <ResourceMessage status={detail.status} error={detail.error} retry={detail.retry} />}
                {uid !== null && detail.data && (
                  <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14 }}>
                    <h3 style={{ fontSize: 15, margin: '0 0 6px' }}>{detail.data.subject}</h3>
                    <div style={{ ...muted, marginBottom: 8 }}>
                      {tr('mailFromLabel', { from: detail.data.from.name ? `${detail.data.from.name} <${detail.data.from.address}>` : detail.data.from.address })} · {dateTime(detail.data.date)}
                    </div>
                    <div style={{ ...muted, marginBottom: 10 }}>{tr('mailToLabel', { to: detail.data.to })}</div>
                    {writable && (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                        <button type="button" style={btn} disabled={busy} onClick={startReply}>{tr('mailReply')}</button>
                        <button type="button" style={btnGhost} disabled={busy} onClick={() => void doAction(detail.data?.flagged ? 'unflag' : 'flag')}>
                          {detail.data.flagged ? tr('mailUnstar') : tr('mailStar')}
                        </button>
                        <button type="button" style={btnGhost} disabled={busy} onClick={() => void doAction('unseen')}>{tr('mailMarkUnseen')}</button>
                        <button type="button" style={btnGhost} disabled={busy} onClick={() => void doAction('delete')}>{tr('mailDeleteTrash')}</button>
                      </div>
                    )}

                    {detail.data.messageId && (
                      <div style={{ border: '1px dashed var(--border)', borderRadius: 10, padding: 12, marginBottom: 12 }}>
                        <ResourceMessage status={ticketRes.status} error={ticketRes.error} retry={ticketRes.retry} />
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <span style={muted}>{tr('mailTicketStatus')}</span>
                          <select name="ticketStatus" style={{ ...input, maxWidth: 140 }} aria-label={tr('mailTicketStatus')} value={tStatus} onChange={(e) => setTStatus(e.target.value)} disabled={!writable}>
                            {['open', 'pending', 'closed', 'spam'].map((k) => (
                              <option key={k} value={k}>{statusLabel(k)}</option>
                            ))}
                          </select>
                          <input
                            name="ticketLabels"
                            style={{ ...input, maxWidth: 220 }}
                            placeholder={tr('mailTicketLabelsPlaceholder')}
                            aria-label={tr('mailTicketLabelsPlaceholder')}
                            value={tLabels}
                            onChange={(e) => setTLabels(e.target.value)}
                            disabled={!writable}
                          />
                          {writable && <button type="button" style={btn} disabled={busy} onClick={() => void saveTicket()}>{tr('mailTicketSave')}</button>}
                        </div>
                        {(ticketRes.data?.ticket?.notes?.length ?? 0) > 0 && (
                          <div style={{ marginTop: 10 }}>
                            <div style={{ ...muted, marginBottom: 4 }}>{tr('mailTicketNotes')}</div>
                            {ticketRes.data!.ticket!.notes!.map((n) => (
                              <div key={n.id} style={{ fontSize: 12.5, borderInlineStart: '2px solid var(--border)', paddingBlock: 2, paddingInline: 8, marginBottom: 4 }}>
                                <span>{n.body}</span> <span style={muted}>· {dateTime(n.createdAt)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {writable && (
                          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                            <input
                              name="ticketNote"
                              style={input}
                              placeholder={tr('mailTicketNotePlaceholder')}
                              aria-label={tr('mailTicketNotePlaceholder')}
                              value={tNote}
                              onChange={(e) => setTNote(e.target.value)}
                            />
                            <button type="button" style={btnGhost} disabled={noteBusy || !tNote.trim()} onClick={() => void addNote()}>{tr('mailTicketNoteAdd')}</button>
                          </div>
                        )}
                      </div>
                    )}

                    {detail.data.attachments.length > 0 && (
                      <div style={{ ...muted, marginBottom: 10 }}>
                        {tr('mailAttachments', { list: detail.data.attachments.map((a) => `${a.filename} (${fmtSize(a.size)})`).join(' • ') })}
                      </div>
                    )}
                    {detail.data.html ? (
                      <iframe
                        title={tr('mailEmailFrameTitle')}
                        sandbox=""
                        srcDoc={detail.data.html}
                        style={{ width: '100%', height: 420, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg)' }}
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
        <AdminSection title={tr('mailComposeTitle')}>
          <div style={{ display: 'grid', gap: 10, maxWidth: 720 }}>
            <label style={muted}>
              {tr('mailSender')}
              <select name="mailFrom" style={{ ...input, marginTop: 4 }} value={cFrom} onChange={(e) => setCFrom(e.target.value)}>
                {senders.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
            <input name="mailTo" dir="ltr" style={input} type="email" placeholder={tr('mailToPlaceholder')} value={cTo} onChange={(e) => setCTo(e.target.value)} aria-label={tr('mailToLabelShort')} />
            <input name="mailSubject" style={input} type="text" placeholder={tr('mailSubjectPlaceholder')} value={cSubject} onChange={(e) => setCSubject(e.target.value)} aria-label={tr('mailSubjectLabel')} />
            {(canned.data?.replies?.length ?? 0) > 0 && (
              <select
                style={input}
                value=""
                onChange={(e) => {
                  const r = canned.data?.replies.find((x) => x.id === e.target.value);
                  if (r) setCText((prev) => (prev.trim() ? `${prev}\n\n${r.body}` : r.body));
                }}
                aria-label={tr('mailCannedInsert')}
              >
                <option value="">{tr('mailCannedInsertOption')}</option>
                {canned.data!.replies.map((r) => (
                  <option key={r.id} value={r.id}>{r.title}</option>
                ))}
              </select>
            )}
            <textarea
              style={{ ...input, minHeight: 220, fontFamily: 'inherit', lineHeight: 1.8 }}
              placeholder={tr('mailTextPlaceholder')}
              value={cText}
              onChange={(e) => setCText(e.target.value)}
              aria-label={tr('mailTextLabel')}
            />
            <label style={muted}>
              {tr('mailAttachLabel')}
              <input type="file" multiple onChange={(e) => void onPickFiles(e.target.files)} style={{ display: 'block', marginTop: 4 }} disabled={!writable} />
            </label>
            {attachments.length > 0 && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {attachments.map((a, i) => (
                  <span key={i} style={{ ...muted, border: '1px solid var(--border)', borderRadius: 8, paddingInline: 8, paddingBlock: 2, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                    {a.filename} ({fmtSize(a.size)})
                    <button type="button" style={{ ...btnGhost, padding: 0, width: 44, height: 44, minHeight: 44, display: 'inline-grid', placeItems: 'center' }} aria-label={tr('deleteAction')} onClick={() => setAttachments(attachments.filter((_, j) => j !== i))}>
                      <IconClose size={14} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            {writable ? (
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <button type="button" style={btn} disabled={sending} onClick={() => void sendCompose()}>
                  {sending ? tr('loading') : tr('mailSend')}
                </button>
                {feedback && (
                  <span role={feedbackTone === 'error' ? 'alert' : 'status'} style={{ color: feedbackTone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)', fontSize: 13 }}>
                    {feedback}
                  </span>
                )}
              </div>
            ) : (
              <p style={muted}>{tr('mailReadOnly')}</p>
            )}
            {cInReplyTo && <p style={muted}>{tr('mailInReplyTo')} <span dir="ltr">{cInReplyTo}</span></p>}
          </div>
        </AdminSection>
      )}

      {tab === 'templates' && (
        <AdminSection title={tr('mailTemplatesTitle')}>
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
              {tr('mailTemplatesVars', {
                vars: templates.data?.templates.find((t) => t.key === tKey)?.sampleVars?.join(' ')
                  ?? (tKey === 'verify_email' ? '{{link}} {{email}}' : '{{code}} {{minutes}} {{email}}'),
              })}
            </p>
            <label style={muted}>
              {tr('mailTemplateSubject')}
              <input style={{ ...input, marginTop: 4 }} value={tplSubject} onChange={(e) => setTplSubject(e.target.value)} disabled={!writable} />
            </label>
            <label style={muted}>
              {tr('mailTemplateText')}
              <textarea style={{ ...input, marginTop: 4, minHeight: 120, fontFamily: 'inherit' }} value={tplText} onChange={(e) => setTplText(e.target.value)} disabled={!writable} />
            </label>
            <label style={muted}>
              {tr('mailTemplateHtml')}
              <textarea dir="ltr" style={{ ...input, marginTop: 4, minHeight: 180, fontFamily: 'monospace', fontSize: 12.5 }} value={tplHtml} onChange={(e) => setTplHtml(e.target.value)} disabled={!writable} />
            </label>
            {writable && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button type="button" style={btn} onClick={() => void saveTemplate()}>{tr('mailTemplateSave')}</button>
                <button type="button" style={btnGhost} onClick={() => void resetTemplate()}>{tr('mailTemplateReset')}</button>
                <input dir="ltr" type="email" style={{ ...input, maxWidth: 220 }} placeholder={tr('mailTemplateTestTo')} aria-label={tr('mailTemplateTestTo')} value={tplTestTo} onChange={(e) => setTplTestTo(e.target.value)} />
                <button type="button" style={btnGhost} onClick={() => void testTemplate()}>{tr('mailTemplateTest')}</button>
                {tplFeedback && (
                  <span role={tplTone === 'error' ? 'alert' : 'status'} style={{ color: tplTone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)', fontSize: 13 }}>
                    {tplFeedback}
                  </span>
                )}
              </div>
            )}
          </div>
        </AdminSection>
      )}

      {tab === 'health' && (
        <>
          <AdminSection title={tr('mailHealthTitle')}>
            <ResourceMessage status={health.status} error={health.error} retry={health.retry} />
            {health.data && (
              <>
                <p style={muted}>
                  SMTP: <span dir="ltr">{health.data.smtp.user} @ {health.data.smtp.host}:{health.data.smtp.port}</span> ·{' '}
                  {health.data.smtp.configured ? tr('mailHealthSmtpConfigured') : tr('mailHealthSmtpNotConfigured')}
                </p>
                {health.data.checks.map((c) => (
                  <div key={c.key} style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                    <span style={{ color: c.ok ? 'var(--accent-text)' : 'var(--danger-fg)', minWidth: 34, display: 'inline-flex' }}>
                      {c.ok ? <IconCheck size={15} /> : <IconClose size={15} />}
                    </span>
                    <span style={{ minWidth: 200, fontSize: 13 }}>{c.label}</span>
                    <span dir="ltr" style={{ ...muted, wordBreak: 'break-word', textAlign: 'end', flex: 1 }}>{c.detail}</span>
                  </div>
                ))}
                <p style={{ ...muted, marginTop: 10 }}>
                  {tr('mailSuppressionSummary', { total: num(health.data.suppression.total), bounces: num(health.data.suppression.bounces) })}
                </p>
                {writable && (
                  <button type="button" style={btnGhost} disabled={healthBusy === 'scan'} onClick={() => void scanBounces()}>
                    {healthBusy === 'scan' ? tr('loading') : tr('mailBounceScan')}
                  </button>
                )}
                {healthFeedback && (
                  <p role={healthTone === 'error' ? 'alert' : 'status'} style={{ ...muted, color: healthTone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)' }}>{healthFeedback}</p>
                )}
              </>
            )}
          </AdminSection>

          <AdminSection title={tr('mailSuppressionTitle')}>
            <ResourceMessage status={suppression.status} error={suppression.error} retry={suppression.retry} />
            {suppression.data && suppression.data.rows.length === 0 && <p style={muted}>{tr('mailSuppressionEmpty')}</p>}
            {suppression.data && suppression.data.rows.length > 0 && (
              <div style={{ maxHeight: 360, overflow: 'auto' }}>
                {suppression.data.rows.map((r) => (
                  <div key={r.email} style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
                    <span dir="ltr" style={{ fontSize: 12.5 }}>{r.email}</span>
                    <span style={muted}>{r.reason ?? ''} • {dateTime(r.createdAt)}</span>
                    {writable && (
                      <button type="button" style={btnGhost} onClick={() => void removeSuppression(r.email)}>{tr('deleteAction')}</button>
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