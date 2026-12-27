/**
 * Admin mail panel — IMAP inbox/sent box for support@kanzhe.ir, a compose
 * endpoint that also files sent messages in "Sent", and bulk campaigns.
 *
 * Everything here hangs off the `config` admin permission (same gate as the
 * SMTP settings in /admin/config). IMAP credentials come from env
 * (`IMAP_HOST`, `IMAP_PORT`, `IMAP_USER`, `IMAP_PASS`) and default to the
 * self-hosted server: support@kanzhe.ir on mail.kanzhe.ir:993.
 *
 * Campaigns: `POST /campaigns/:id/start` snapshots the audience into
 * MailCampaignRecipient rows and flips status to `sending`; the in-process
 * worker below delivers them at a slow rate (MAIL_CAMPAIGN_PER_MIN, default 20)
 * so the single server IP never bursts into providers' rate limits. Every mail
 * carries a per-address unsubscribe link (HMAC token, no login needed).
 */
import crypto from 'node:crypto';
import { promises as dnsPromises } from 'node:dns';
import type { FastifyInstance } from 'fastify';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { prisma } from './db';
import { requirePermission } from './acl';
import { recordAudit } from './audit';
import { getMailSettings, mailConfigured, sendMail, TEMPLATE_DEFAULTS } from './mail';

const WEB = () => (process.env.PUBLIC_ORIGIN || 'https://kanzhe.ir').replace(/\/+$/, '');
const ALLOWED_SENDERS = ['noreply@kanzhe.ir', 'support@kanzhe.ir'] as const;
const SENDER_NAMES: Record<string, string> = {
  'support@kanzhe.ir': 'پشتیبانی کانژه',
  'noreply@kanzhe.ir': 'کانژه',
};

/** Base senders + any extra `mail.senders` Config rows (comma separated, @kanzhe.ir only). */
async function allowedSenders(): Promise<string[]> {
  const row = await prisma.config.findUnique({ where: { key: 'mail.senders' } }).catch(() => null);
  const extra = String(row?.value ?? '')
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter((v) => /^[a-z0-9._-]+@kanzhe\.ir$/.test(v));
  return [...new Set<string>([...ALLOWED_SENDERS, ...extra])];
}

// ---------------------------------------------------------------------------
// IMAP
// ---------------------------------------------------------------------------

interface ImapSettings {
  host: string;
  port: number;
  user: string;
  pass: string;
}

function imapSettings(): ImapSettings {
  const port = Number(process.env.IMAP_PORT || 993);
  return {
    host: process.env.IMAP_HOST || 'mail.kanzhe.ir',
    port: Number.isFinite(port) && port > 0 ? port : 993,
    user: process.env.IMAP_USER || 'support@kanzhe.ir',
    pass: process.env.IMAP_PASS || '',
  };
}

class PanelError extends Error {}

async function withImap<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const s = imapSettings();
  if (!s.pass) throw new PanelError('IMAP_PASS تنظیم نشده است');
  const client = new ImapFlow({
    host: s.host,
    port: s.port,
    secure: s.port === 993,
    auth: { user: s.user, pass: s.pass },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  try {
    await client.connect();
  } catch (err) {
    throw new PanelError(`اتصال به صندوق نامه ناموفق بود: ${(err as Error)?.message ?? 'unknown'}`.slice(0, 200));
  }
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => undefined);
  }
}

interface AddressJson {
  name: string;
  address: string;
}

function addrList(list: unknown): AddressJson[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((a) => ({ name: String((a as AddressJson)?.name ?? ''), address: String((a as AddressJson)?.address ?? '') }))
    .filter((a) => a.address);
}

function addrText(list: AddressJson[]): string {
  if (list.length === 0) return '';
  return list.map((a) => a.name || a.address).join(', ');
}

const FOLDER_RE = /^[A-Za-z0-9 ._\-/]{1,64}$/;

function cleanFolder(raw: unknown): string {
  const v = typeof raw === 'string' && raw.trim() ? raw.trim() : 'INBOX';
  return FOLDER_RE.test(v) ? v : 'INBOX';
}

/** Find the special-use folder (e.g. \Sent), creating it when missing. */
async function ensureFolder(client: ImapFlow, name: string, specialUse: string | null): Promise<string> {
  const list = await client.list();
  const found = list.find((f) =>
    specialUse ? (f.specialUse && f.specialUse.toLowerCase() === specialUse.toLowerCase()) : f.path.toLowerCase() === name.toLowerCase()
  );
  if (found) return found.path;
  const path = list.some((f) => f.path.toLowerCase() === name.toLowerCase()) ? name : name;
  try {
    await client.mailboxCreate(path);
  } catch {
    /* already exists (race) */
  }
  return path;
}

type MailAction = 'seen' | 'unseen' | 'flag' | 'unflag' | 'delete';

export function registerMailAdminRoutes(app: FastifyInstance): void {
  const requireAdmin = async (req: Parameters<typeof requirePermission>[0], action: 'read' | 'write' = 'read') =>
    requirePermission(req, 'config', action);

  // ---- overview -----------------------------------------------------------
  app.get('/api/v1/admin/mail/overview', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const [users, verified, optOut, campaigns, statusRows] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { emailVerifiedAt: { not: null } } }),
      prisma.emailOptOut.count(),
      prisma.mailCampaign.count(),
      prisma.mailCampaign.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    const byStatus: Record<string, number> = {};
    for (const r of statusRows) byStatus[r.status] = r._count._all;

    let mailbox: { total: number; unseen: number } | null = null;
    let mailboxError: string | null = null;
    try {
      mailbox = await withImap(async (c) => {
        const m = await c.mailboxOpen('INBOX');
        const st = await c.status('INBOX', { messages: true, unseen: true }).catch(() => null);
        return { total: st?.messages ?? m.exists, unseen: (st as unknown as { unseen?: number })?.unseen ?? 0 };
      });
    } catch (err) {
      mailboxError = (err as Error).message;
    }
    return {
      mailbox: { address: imapSettings().user, ...(mailbox ?? { total: 0, unseen: 0 }), configured: Boolean(imapSettings().pass), error: mailboxError },
      audience: { users, verified, unverified: users - verified, optOut },
      campaigns: { total: campaigns, byStatus },
      senders: await allowedSenders(),
    };
  });

  // ---- folders ------------------------------------------------------------
  app.get('/api/v1/admin/mail/folders', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    try {
      const folders = await withImap(async (c) => {
        const list = await c.list();
        return list.map((f) => ({ path: f.path, name: f.name, specialUse: f.specialUse ?? null }));
      });
      return { folders };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  // ---- message list -------------------------------------------------------
  app.get('/api/v1/admin/mail/messages', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const q = (req.query ?? {}) as { folder?: string; page?: string; limit?: string; search?: string };
    const folder = cleanFolder(q.folder);
    const page = Math.max(0, Number(q.page ?? 0) || 0);
    const limit = Math.min(50, Math.max(5, Number(q.limit ?? 25) || 25));
    const search = typeof q.search === 'string' ? q.search.trim().slice(0, 80) : '';
    try {
      const out = await withImap(async (c) => {
        const mb = await c.mailboxOpen(folder);
        const exists = mb.exists;
        if (exists === 0) return { folder, total: 0, page, limit, items: [] };
        let seqs: number[] = [];
        let byUid = false;
        let total = exists;
        if (search) {
          // Search returns UIDs (newest first); the page is a slice of matches,
          // so the total must be the match count — not the whole mailbox.
          const res = (await c.search({ text: search }, { uid: true })) as number[];
          const matched = res.sort((a, b) => b - a);
          total = matched.length;
          seqs = matched.slice(page * limit, page * limit + limit);
          byUid = true;
        } else {
          const end = Math.max(1, exists - page * limit);
          const start = Math.max(1, end - limit + 1);
          if (end >= start) seqs = Array.from({ length: end - start + 1 }, (_, i) => end - i);
        }
        const items: Array<Record<string, unknown>> = [];
        if (seqs.length > 0) {
          // Pass the identifier mode in the options argument: with UIDs we
          // fetched by UID; plain listing is sequence numbers.
          for await (const msg of c.fetch(seqs.join(','), { envelope: true, flags: true, internalDate: true, size: true }, { uid: byUid })) {
            const env = msg.envelope;
            const flags = msg.flags ?? new Set<string>();
            const from = addrList(env?.from);
            const dateVal: Date | string = env?.date ?? msg.internalDate ?? new Date();
            const dateIso = dateVal instanceof Date ? dateVal.toISOString() : new Date(String(dateVal)).toISOString();
            items.push({
              uid: msg.uid,
              seq: msg.seq,
              subject: env?.subject || '(بدون موضوع)',
              from: from[0] ?? { name: '', address: '' },
              to: addrText(addrList(env?.to)),
              date: dateIso,
              messageId: env?.messageId ?? null,
              seen: flags.has('\\Seen'),
              flagged: flags.has('\\Flagged'),
              size: msg.size ?? 0,
            });
          }
        }
        items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
        const mids = items.map((it) => it.messageId).filter((m): m is string => typeof m === 'string' && m.length > 0);
        if (mids.length > 0) {
          const tickets = await prisma.mailTicket.findMany({ where: { messageId: { in: mids } }, select: { messageId: true, status: true, labels: true } }).catch(() => []);
          const by = new Map(tickets.map((t) => [t.messageId, t]));
          for (const it of items) {
            const t = by.get(String(it.messageId ?? ''));
            it.ticket = t ? { status: t.status, labels: t.labels } : null;
          }
        }
        return { folder, total, page, limit, items };
      });
      return out;
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  // ---- single message -----------------------------------------------------
  app.get('/api/v1/admin/mail/message', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const q = (req.query ?? {}) as { folder?: string; uid?: string };
    const folder = cleanFolder(q.folder);
    const uid = Number(q.uid);
    if (!Number.isInteger(uid) || uid <= 0) return reply.code(400).send({ error: 'uid نامعتبر است' });
    try {
      const out = await withImap(async (c) => {
        await c.mailboxOpen(folder);
        const msg = await c.fetchOne(String(uid), { source: true, flags: true }, { uid: true });
        if (!msg || !msg.source) throw new PanelError('پیام پیدا نشد');
        const parsed = await simpleParser(msg.source);
        // Opening a message marks it seen (same as any mail client).
        if (!msg.flags?.has('\\Seen')) await c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true }).catch(() => undefined);
        const from = parsed.from?.value?.[0] ?? { name: '', address: '' };
        return {
          uid,
          folder,
          subject: parsed.subject ?? '(بدون موضوع)',
          from: { name: from.name ?? '', address: from.address ?? '' },
          to: parsed.to ? (Array.isArray(parsed.to) ? parsed.to.map((t) => t.text).join(', ') : parsed.to.text) : '',
          cc: parsed.cc ? (Array.isArray(parsed.cc) ? parsed.cc.map((t) => t.text).join(', ') : parsed.cc.text) : '',
          date: (parsed.date ?? new Date()).toISOString(),
          html: typeof parsed.html === 'string' ? parsed.html : null,
          text: parsed.text ?? '',
          messageId: parsed.messageId ?? null,
          inReplyTo: parsed.inReplyTo ?? null,
          references: Array.isArray(parsed.references) ? parsed.references.join(' ') : (parsed.references ?? null),
          attachments: (parsed.attachments ?? []).map((a) => ({
            filename: a.filename ?? 'attachment',
            size: a.size ?? 0,
            contentType: a.contentType ?? 'application/octet-stream',
          })),
          flagged: Boolean(msg.flags?.has('\\Flagged')),
        };
      });
      return out;
    } catch (err) {
      const code = err instanceof PanelError ? 404 : 502;
      return reply.code(code).send({ error: (err as Error).message });
    }
  });

  // ---- message actions ----------------------------------------------------
  app.post('/api/v1/admin/mail/action', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as { folder?: string; uid?: unknown; action?: unknown };
    const folder = cleanFolder(b.folder);
    const uid = Number(b.uid);
    const action = String(b.action ?? '') as MailAction;
    if (!Number.isInteger(uid) || uid <= 0) return reply.code(400).send({ error: 'uid نامعتبر است' });
    if (!['seen', 'unseen', 'flag', 'unflag', 'delete'].includes(action)) return reply.code(400).send({ error: 'اکشن نامعتبر است' });
    try {
      await withImap(async (c) => {
        await c.mailboxOpen(folder);
        if (action === 'seen') await c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
        else if (action === 'unseen') await c.messageFlagsRemove(String(uid), ['\\Seen'], { uid: true });
        else if (action === 'flag') await c.messageFlagsAdd(String(uid), ['\\Flagged'], { uid: true });
        else if (action === 'unflag') await c.messageFlagsRemove(String(uid), ['\\Flagged'], { uid: true });
        else if (action === 'delete') {
          let trash: string | null = null;
          try {
            trash = await ensureFolder(c, 'Trash', '\\Trash');
          } catch {
            trash = null;
          }
          if (trash && trash.toLowerCase() !== folder.toLowerCase()) {
            await c.messageMove(String(uid), trash, { uid: true });
          } else {
            await c.messageDelete(String(uid), { uid: true });
          }
        }
      });
      return { ok: true };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  // ---- compose + send (also files a copy in Sent) -------------------------
  app.post('/api/v1/admin/mail/send', async (req, reply) => {
    const user = await requireAdmin(req, 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    if (!mailConfigured(await getMailSettings())) return reply.code(400).send({ error: 'SMTP تنظیم نشده است' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const to = String(b.to ?? '').trim();
    const subject = String(b.subject ?? '').trim().slice(0, 300);
    const text = String(b.text ?? '');
    const html = b.html === undefined ? undefined : String(b.html ?? '');
    const senders = await allowedSenders();
    const requested = String(b.from ?? '').toLowerCase();
    const fromAddr = senders.includes(requested) ? requested : 'support@kanzhe.ir';
    const fromName = SENDER_NAMES[fromAddr] ?? 'کانژه';
    if (!to || !to.includes('@')) return reply.code(400).send({ error: 'گیرنده معتبر لازم است' });
    if (!subject) return reply.code(400).send({ error: 'موضوع لازم است' });
    if (!text.trim() && !(html ?? '').trim()) return reply.code(400).send({ error: 'متن پیام خالی است' });
    // Attachments arrive as base64 JSON (max ~10 MB decoded in total).
    const attachments: Array<{ filename: string; content: Buffer; contentType?: string }> = [];
    if (Array.isArray(b.attachments)) {
      let total = 0;
      for (const raw of b.attachments as Array<Record<string, unknown>>) {
        const filename = String(raw?.filename ?? '').replace(/[\\/\r\n]/g, '_').slice(0, 120);
        const contentBase64 = String(raw?.contentBase64 ?? '');
        if (!filename || !contentBase64) continue;
        const content = Buffer.from(contentBase64, 'base64');
        total += content.length;
        if (total > 10 * 1024 * 1024) return reply.code(413).send({ error: 'حجم پیوست‌ها بیش از ۱۰ مگابایت است' });
        attachments.push({ filename, content, contentType: raw?.contentType ? String(raw.contentType) : undefined });
      }
    }

    try {
      const info = await sendMail({
        to,
        subject,
        text,
        html: html?.trim() ? html : undefined,
        from: `${fromName} <${fromAddr}>`,
        replyTo: b.replyTo ? String(b.replyTo) : undefined,
        inReplyTo: b.inReplyTo ? String(b.inReplyTo) : undefined,
        references: b.references ? String(b.references) : undefined,
        attachments: attachments.length > 0 ? attachments : undefined,
      });
      // Best-effort copy into the mailbox's Sent folder so the panel shows it.
      if (b.saveToSent !== false) {
        void appendToSent({ fromAddr, fromName, to, subject, text, html, messageId: info.messageId }).catch((err) =>
          console.warn('[mail-panel] sent copy failed:', (err as Error)?.message ?? err)
        );
      }
      await recordAudit({ actorId: user.id, action: 'mail.send', targetType: 'mail', targetId: to.slice(0, 120), meta: { from: fromAddr, subject: subject.slice(0, 120) } }).catch(() => undefined);
      return { ok: true, messageId: info.messageId };
    } catch (err) {
      return reply.code(502).send({ error: `ارسال ناموفق: ${(err as Error)?.message ?? 'unknown'}`.slice(0, 240) });
    }
  });

  // ---- campaigns ----------------------------------------------------------
  app.get('/api/v1/admin/mail/campaigns', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const rows = await prisma.mailCampaign.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, name: true, subject: true, subjectB: true, audience: true, kind: true, delayDays: true, scheduledAt: true, track: true, status: true, totalCount: true, sentCount: true, failCount: true, createdAt: true, startedAt: true, finishedAt: true },
    });
    return { campaigns: rows };
  });

  app.post('/api/v1/admin/mail/campaigns', async (req, reply) => {
    const user = await requireAdmin(req, 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const name = String(b.name ?? '').trim().slice(0, 120);
    const subject = String(b.subject ?? '').trim().slice(0, 300);
    const bodyHtml = String(b.bodyHtml ?? '');
    const bodyText = String(b.bodyText ?? '');
    const audience = ['verified', 'all', 'unverified', 'active30'].includes(String(b.audience)) ? String(b.audience) : 'verified';
    const kind = b.kind === 'welcome' ? 'welcome' : 'broadcast';
    const delayDays = Number.isInteger(Number(b.delayDays)) && Number(b.delayDays) >= 0 ? Math.min(365, Number(b.delayDays)) : 0;
    const subjectB = typeof b.subjectB === 'string' && b.subjectB.trim() ? b.subjectB.trim().slice(0, 300) : null;
    const track = b.track !== false;
    let scheduledAt: Date | null = null;
    if (typeof b.scheduledAt === 'string' && b.scheduledAt) {
      const d = new Date(b.scheduledAt);
      if (!Number.isNaN(d.getTime())) scheduledAt = d;
    }
    if (!name || !subject || !bodyHtml.trim()) return reply.code(400).send({ error: 'نام، موضوع و متن HTML لازم است' });
    const c = await prisma.mailCampaign.create({ data: { name, subject, subjectB, bodyHtml, bodyText, audience, kind, delayDays, scheduledAt, track, createdBy: user.id } });
    return { campaign: { id: c.id } };
  });

  app.get('/api/v1/admin/mail/campaigns/:id', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.mailCampaign.findUnique({ where: { id } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد' });
    const [failed, sent, opens, clicks, variants] = await Promise.all([
      prisma.mailCampaignRecipient.findMany({ where: { campaignId: id, status: 'failed' }, orderBy: { createdAt: 'desc' }, take: 20, select: { email: true, error: true, createdAt: true } }),
      prisma.mailCampaignRecipient.count({ where: { campaignId: id, status: 'sent' } }),
      prisma.mailCampaignRecipient.count({ where: { campaignId: id, openedAt: { not: null } } }),
      prisma.mailCampaignRecipient.count({ where: { campaignId: id, clickedAt: { not: null } } }),
      prisma.mailCampaignRecipient.groupBy({ by: ['variant'], _count: { _all: true } }),
    ]);
    // Per-variant open/click counts for the subject A/B test.
    const ab = await Promise.all(
      (['a', 'b'] as const).map(async (variant) => ({
        variant,
        total: variants.find((v) => v.variant === variant)?._count._all ?? 0,
        opened: await prisma.mailCampaignRecipient.count({ where: { campaignId: id, variant, openedAt: { not: null } } }),
        clicked: await prisma.mailCampaignRecipient.count({ where: { campaignId: id, variant, clickedAt: { not: null } } }),
      }))
    );
    return { campaign: c, recipients: { sent, failedSample: failed, opens, clicks, ab } };
  });

  app.put('/api/v1/admin/mail/campaigns/:id', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.mailCampaign.findUnique({ where: { id } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد' });
    if (c.status !== 'draft' && c.status !== 'cancelled') return reply.code(400).send({ error: 'فقط پیش‌نویس‌ها قابل ویرایش‌اند' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    if (typeof b.name === 'string') data.name = b.name.trim().slice(0, 120);
    if (typeof b.subject === 'string') data.subject = b.subject.trim().slice(0, 300);
    if (typeof b.bodyHtml === 'string') data.bodyHtml = b.bodyHtml;
    if (typeof b.bodyText === 'string') data.bodyText = b.bodyText;
    if (['verified', 'all', 'unverified', 'active30'].includes(String(b.audience))) data.audience = String(b.audience);
    if (b.kind === 'welcome' || b.kind === 'broadcast') data.kind = b.kind;
    if (b.delayDays !== undefined && Number.isInteger(Number(b.delayDays)) && Number(b.delayDays) >= 0) data.delayDays = Math.min(365, Number(b.delayDays));
    if (typeof b.subjectB === 'string') data.subjectB = b.subjectB.trim() ? b.subjectB.trim().slice(0, 300) : null;
    if (typeof b.track === 'boolean') data.track = b.track;
    if (b.scheduledAt === null || b.scheduledAt === '') data.scheduledAt = null;
    else if (typeof b.scheduledAt === 'string') {
      const d = new Date(b.scheduledAt);
      if (!Number.isNaN(d.getTime())) data.scheduledAt = d;
    }
    const updated = await prisma.mailCampaign.update({ where: { id }, data });
    return { campaign: updated };
  });

  app.delete('/api/v1/admin/mail/campaigns/:id', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.mailCampaign.findUnique({ where: { id }, select: { status: true } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد' });
    if (c.status === 'sending' || c.status === 'scheduled') return reply.code(400).send({ error: 'کمپین در حال ارسال یا زمان‌بندی‌شده است؛ اول لغوش کنید' });
    await prisma.mailCampaign.delete({ where: { id } });
    return { ok: true };
  });

  /** Send the campaign to one address (the operator's own) to preview it. */
  app.post('/api/v1/admin/mail/campaigns/:id/test', async (req, reply) => {
    const user = await requireAdmin(req, 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.mailCampaign.findUnique({ where: { id } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد' });
    const b = (req.body ?? {}) as { to?: unknown };
    const to = typeof b.to === 'string' && b.to.includes('@') ? b.to.trim() : user.email;
    try {
      const r = await deliverCampaignMail(c, { email: to, name: 'تست' });
      return { ok: true, to, messageId: r.messageId };
    } catch (err) {
      return reply.code(502).send({ error: `ارسال ناموفق: ${(err as Error)?.message ?? 'unknown'}`.slice(0, 240) });
    }
  });

  app.post('/api/v1/admin/mail/campaigns/:id/start', async (req, reply) => {
    const user = await requireAdmin(req, 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.mailCampaign.findUnique({ where: { id } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد' });
    if (c.status === 'sending' || c.status === 'scheduled') return reply.code(400).send({ error: 'در حال ارسال / زمان‌بندی‌شده است' });
    if (c.status === 'sent') return reply.code(400).send({ error: 'این کمپین قبلاً ارسال شده است' });
    if (!mailConfigured(await getMailSettings())) return reply.code(400).send({ error: 'SMTP تنظیم نشده است' });

    // Welcome drip: nothing is sent now — the worker enrols verified users once
    // their signup is `delayDays` old and delivers per tick.
    if (c.kind === 'welcome') {
      await prisma.mailCampaign.update({ where: { id }, data: { status: 'active', startedAt: new Date(), finishedAt: null } });
      await recordAudit({ actorId: user.id, action: 'mail.campaign.activate', targetType: 'mailCampaign', targetId: id, meta: { kind: 'welcome', delayDays: c.delayDays } }).catch(() => undefined);
      kickCampaignWorker();
      return { ok: true, total: 0, mode: 'welcome' };
    }

    const recipients = await audienceRecipients(c.audience);
    if (recipients.length === 0) return reply.code(400).send({ error: 'مخاطبی برای این گروه پیدا نشد' });
    const hasAb = Boolean(c.subjectB && c.subjectB.trim());
    const scheduled = c.scheduledAt && c.scheduledAt.getTime() > Date.now();
    await prisma.$transaction([
      prisma.mailCampaignRecipient.deleteMany({ where: { campaignId: id } }),
      prisma.mailCampaignRecipient.createMany({
        data: recipients.map((r) => ({ campaignId: id, userId: r.id, email: r.email, name: r.displayName, variant: hasAb && Math.random() < 0.5 ? 'b' : 'a' })),
      }),
      prisma.mailCampaign.update({
        where: { id },
        data: {
          status: scheduled ? 'scheduled' : 'sending',
          totalCount: recipients.length,
          sentCount: 0,
          failCount: 0,
          startedAt: scheduled ? null : new Date(),
          finishedAt: null,
        },
      }),
    ]);
    await recordAudit({ actorId: user.id, action: 'mail.campaign.start', targetType: 'mailCampaign', targetId: id, meta: { total: recipients.length, scheduled: scheduled ? c.scheduledAt?.toISOString() : null } }).catch(() => undefined);
    if (!scheduled) kickCampaignWorker();
    else if (!workerTimer) kickCampaignWorker();
    return { ok: true, total: recipients.length, mode: scheduled ? 'scheduled' : 'sending' };
  });

  app.post('/api/v1/admin/mail/campaigns/:id/cancel', async (req, reply) => {
    const admin = await requireAdmin(req, 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    // Scheduled and welcome-drip (active) campaigns have pending recipients too;
    // cancelling them stops the worker from ever sending that snapshot.
    const res = await prisma.mailCampaign.updateMany({
      where: { id, status: { in: ['sending', 'scheduled', 'active'] } },
      data: { status: 'cancelled', finishedAt: new Date() },
    });
    if (res.count === 0) return reply.code(400).send({ error: 'کمپین در حال ارسال یا زمان‌بندی نبود' });
    await recordAudit({ actorId: admin.id, action: 'mail.campaign.cancel', targetType: 'mailCampaign', targetId: id }).catch(() => undefined);
    return { ok: true };
  });

  // ---- audience preview ---------------------------------------------------
  app.get('/api/v1/admin/mail/audience', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const q = (req.query ?? {}) as { audience?: string };
    const audience = ['verified', 'all', 'unverified', 'active30'].includes(String(q.audience)) ? String(q.audience) : 'verified';
    const list = await audienceRecipients(audience);
    return { audience, count: list.length, sample: list.slice(0, 5).map((r) => ({ email: r.email, name: r.displayName })) };
  });

  // ---- tickets + notes + canned replies -----------------------------------
  app.get('/api/v1/admin/mail/ticket', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const q = (req.query ?? {}) as { messageId?: string };
    const messageId = String(q.messageId ?? '').trim();
    if (!messageId) return reply.code(400).send({ error: 'messageId لازم است' });
    const ticket = await prisma.mailTicket.findUnique({ where: { messageId }, include: { notes: { orderBy: { createdAt: 'asc' } } } }).catch(() => null);
    return { ticket: ticket ? { ...ticket, notes: ticket.notes.map((n) => ({ id: n.id, body: n.body, authorId: n.authorId, createdAt: n.createdAt })) } : null };
  });

  /** Create or update the ticket for a message (status + labels). */
  app.post('/api/v1/admin/mail/ticket', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const messageId = String(b.messageId ?? '').trim().slice(0, 400);
    if (!messageId) return reply.code(400).send({ error: 'messageId لازم است' });
    const status = ['open', 'pending', 'closed', 'spam'].includes(String(b.status)) ? String(b.status) : undefined;
    const labels = Array.isArray(b.labels)
      ? (b.labels as unknown[]).map((l) => String(l).trim().slice(0, 40)).filter(Boolean).slice(0, 10)
      : undefined;
    const subject = String(b.subject ?? '').trim().slice(0, 400);
    const fromEmail = String(b.fromEmail ?? '').trim().slice(0, 320);
    const fromName = b.fromName ? String(b.fromName).slice(0, 200) : null;
    const existing = await prisma.mailTicket.findUnique({ where: { messageId } });
    const ticket = existing
      ? await prisma.mailTicket.update({ where: { messageId }, data: { ...(status ? { status } : {}), ...(labels ? { labels } : {}) } })
      : await prisma.mailTicket.create({ data: { messageId, subject: subject || '(بدون موضوع)', fromEmail: fromEmail || 'unknown', fromName, status: status ?? 'open', labels: labels ?? [] } });
    return { ticket: { id: ticket.id, messageId: ticket.messageId, status: ticket.status, labels: ticket.labels } };
  });

  app.post('/api/v1/admin/mail/ticket/note', async (req, reply) => {
    const actor = await requireAdmin(req, 'write');
    if (!actor) return reply.code(403).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const messageId = String(b.messageId ?? '').trim().slice(0, 400);
    const body = String(b.body ?? '').trim().slice(0, 4000);
    if (!messageId || !body) return reply.code(400).send({ error: 'messageId و متن یادداشت لازم است' });
    let ticket = await prisma.mailTicket.findUnique({ where: { messageId } });
    if (!ticket) {
      ticket = await prisma.mailTicket.create({
        data: { messageId, subject: String(b.subject ?? '(بدون موضوع)').slice(0, 400), fromEmail: String(b.fromEmail ?? 'unknown').slice(0, 320), fromName: b.fromName ? String(b.fromName).slice(0, 200) : null },
      });
    }
    const note = await prisma.mailTicketNote.create({ data: { ticketId: ticket.id, authorId: actor.id, body } });
    return { note: { id: note.id, body: note.body, authorId: note.authorId, createdAt: note.createdAt } };
  });

  app.get('/api/v1/admin/mail/canned', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const replies = await prisma.mailCannedReply.findMany({ orderBy: { title: 'asc' }, select: { id: true, title: true, body: true } });
    return { replies };
  });

  app.post('/api/v1/admin/mail/canned', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const title = String(b.title ?? '').trim().slice(0, 120);
    const body = String(b.body ?? '').trim().slice(0, 8000);
    if (!title || !body) return reply.code(400).send({ error: 'عنوان و متن پاسخ لازم است' });
    const created = await prisma.mailCannedReply.create({ data: { title, body } });
    return { reply: { id: created.id, title: created.title, body: created.body } };
  });

  app.delete('/api/v1/admin/mail/canned/:id', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    await prisma.mailCannedReply.deleteMany({ where: { id } });
    return { ok: true };
  });

  // ---- editable transactional templates ----------------------------------
  app.get('/api/v1/admin/mail/templates', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const rows = await prisma.mailTemplate.findMany().catch(() => []);
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const templates = Object.entries(TEMPLATE_DEFAULTS).map(([key, d]) => {
      const row = byKey.get(key);
      return {
        key,
        label: d.label,
        customized: Boolean(row),
        subject: row?.subject ?? d.subject,
        bodyText: row?.bodyText ?? d.bodyText,
        bodyHtml: row?.bodyHtml ?? d.bodyHtml,
        defaultSubject: d.subject,
        sampleVars: d.sampleVars,
      };
    });
    return { templates };
  });

  app.put('/api/v1/admin/mail/templates/:key', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { key } = req.params as { key: string };
    if (!TEMPLATE_DEFAULTS[key]) return reply.code(404).send({ error: 'قالب ناشناخته' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const subject = String(b.subject ?? '').trim().slice(0, 300);
    const bodyText = String(b.bodyText ?? '');
    const bodyHtml = String(b.bodyHtml ?? '');
    if (!subject || (!bodyText.trim() && !bodyHtml.trim())) return reply.code(400).send({ error: 'موضوع و متن لازم است' });
    await prisma.mailTemplate.upsert({ where: { key }, create: { key, subject, bodyText, bodyHtml }, update: { subject, bodyText, bodyHtml } });
    return { ok: true };
  });

  app.delete('/api/v1/admin/mail/templates/:key', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { key } = req.params as { key: string };
    await prisma.mailTemplate.deleteMany({ where: { key } });
    return { ok: true };
  });

  app.post('/api/v1/admin/mail/templates/:key/test', async (req, reply) => {
    const user = await requireAdmin(req, 'write');
    if (!user) return reply.code(403).send({ error: 'unauthorized' });
    const { key } = req.params as { key: string };
    const def = TEMPLATE_DEFAULTS[key];
    if (!def) return reply.code(404).send({ error: 'قالب ناشناخته' });
    const b = (req.body ?? {}) as { to?: unknown };
    const to = typeof b.to === 'string' && b.to.includes('@') ? b.to.trim() : user.email;
    try {
      const row = await prisma.mailTemplate.findUnique({ where: { key } });
      const render = (t: string) => t.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => String(def.sampleVars[k] ?? ''));
      const subject = render(row?.subject ?? def.subject);
      const text = render(row?.bodyText ?? def.bodyText);
      const html = render(row?.bodyHtml ?? def.bodyHtml);
      const r = await sendMail({ to, subject: `[تست] ${subject}`, text, html, from: 'کانژه <noreply@kanzhe.ir>' });
      return { ok: true, to, messageId: r.messageId };
    } catch (err) {
      return reply.code(502).send({ error: `ارسال ناموفق: ${(err as Error)?.message ?? 'unknown'}`.slice(0, 240) });
    }
  });

  // ---- deliverability health (DNS via DoH) + bounces ---------------------
  app.get('/api/v1/admin/mail/health', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    // System resolver (c-ares via /etc/resolv.conf): DoH to dns.google is not
    // reliable from inside Iran, the host resolver is.
    const txt = async (name: string): Promise<string[]> => {
      try {
        const rows = await dnsPromises.resolveTxt(name);
        return rows.map((chunks) => chunks.join(''));
      } catch {
        return [];
      }
    };
    const [mxRows, spfTxt, dkimTxt, dmarcTxt, ptr] = await Promise.all([
      dnsPromises.resolveMx('kanzhe.ir').catch(() => [] as Array<{ exchange: string; priority: number }>),
      txt('kanzhe.ir'),
      txt('mail._domainkey.kanzhe.ir'),
      txt('_dmarc.kanzhe.ir'),
      dnsPromises.reverse('193.151.152.85').catch(() => [] as string[]),
    ]);
    const mx = mxRows.map((m) => `${m.priority} ${m.exchange}`);
    const spf = spfTxt.find((t) => t.includes('v=spf1')) ?? '';
    const dkim = dkimTxt.join('');
    const dmarc = dmarcTxt.find((t) => t.includes('v=DMARC1')) ?? '';
    const checks = [
      { key: 'mx', label: 'رکورد MX', ok: mx.some((m) => m.toLowerCase().includes('mail.kanzhe.ir')), detail: mx.join(' | ') || 'یافت نشد' },
      { key: 'spf', label: 'SPF', ok: /v=spf1\b/.test(spf), detail: spf || 'یافت نشد' },
      { key: 'dkim', label: 'DKIM (mail._domainkey)', ok: dkim.includes('v=DKIM1') && /p=[A-Za-z0-9+/=]{60,}/.test(dkim), detail: dkim ? `${dkim.slice(0, 60)}… (${dkim.length} کاراکتر)` : 'یافت نشد' },
      { key: 'dmarc', label: 'DMARC', ok: /v=DMARC1/.test(dmarc), detail: dmarc || 'یافت نشد' },
      { key: 'ptr', label: 'PTR (معکوس IP)', ok: ptr.some((p) => p.toLowerCase().includes('mail.kanzhe.ir')), detail: ptr.join(' | ') || 'یافت نشد' },
    ];
    const [optOut, bounces] = await Promise.all([
      prisma.emailOptOut.count().catch(() => 0),
      prisma.emailOptOut.count({ where: { reason: { contains: 'bounce' } } }).catch(() => 0),
    ]);
    const mail = await getMailSettings();
    return { checks, suppression: { total: optOut, bounces }, smtp: { host: mail.host, port: mail.port, user: mail.user, configured: mailConfigured(mail) } };
  });

  /** Scan the support inbox for bounces (MAILER-DAEMON) and suppress the failed addresses. */
  app.post('/api/v1/admin/mail/health/bounce-scan', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    try {
      const out = await withImap(async (c) => {
        await c.mailboxOpen('INBOX');
        const uids = (await c.search({ from: 'mailer-daemon' }, { uid: true })) as number[];
        const recent = uids.slice(-30);
        if (recent.length === 0) return { scanned: 0, suppressed: [] as string[] };
        const suppressed: string[] = [];
        for await (const msg of c.fetch(recent.join(','), { source: true }, { uid: true })) {
          if (!msg.source) continue;
          const parsed = await simpleParser(msg.source);
          const text = parsed.text ?? '';
          const found = new Set<string>();
          for (const m of text.matchAll(/(?:Final-Recipient:\s*rfc822;\s*|X-Failed-Recipients:\s*|^\s*To:\s*|for <)([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/gim)) {
            found.add(m[1].toLowerCase());
          }
          // Also catch plain "user@domain: ... 550" style lines.
          for (const m of text.matchAll(/([\w.+-]+@[\w-]+(?:\.[\w-]+)+)[:\s].{0,80}(?:550|551|552|553|554|user unknown|does not exist|mailbox full|no such user)/gi)) {
            found.add(m[1].toLowerCase());
          }
          for (const email of found) {
            if (email.endsWith('@kanzhe.ir')) continue;
            await prisma.emailOptOut.upsert({ where: { email }, create: { email, reason: 'bounce' }, update: { reason: 'bounce' } }).catch(() => undefined);
            suppressed.push(email);
          }
        }
        return { scanned: recent.length, suppressed: [...new Set(suppressed)] };
      });
      return out;
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  app.get('/api/v1/admin/mail/suppression', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const rows = await prisma.emailOptOut.findMany({ orderBy: { createdAt: 'desc' }, take: 200, select: { email: true, reason: true, createdAt: true } });
    return { rows };
  });

  app.delete('/api/v1/admin/mail/suppression', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as { email?: unknown };
    const email = String(b.email ?? '').trim().toLowerCase();
    if (!email) return reply.code(400).send({ error: 'ایمیل لازم است' });
    await prisma.emailOptOut.deleteMany({ where: { email } });
    return { ok: true };
  });

  // ---- public open/click tracking (no auth; the token is the recipient id) --
  const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  app.get('/api/v1/mail/open', async (req, reply) => {
    const t = String(((req.query ?? {}) as { t?: string }).t ?? '');
    if (/^[0-9a-f-]{36}$/i.test(t)) {
      await prisma.mailCampaignRecipient.updateMany({ where: { id: t }, data: { openCount: { increment: 1 } } }).catch(() => undefined);
      await prisma.mailCampaignRecipient.updateMany({ where: { id: t, openedAt: null }, data: { openedAt: new Date() } }).catch(() => undefined);
    }
    return reply.type('image/gif').header('Cache-Control', 'no-store, max-age=0').send(GIF);
  });

  app.get('/api/v1/mail/click', async (req, reply) => {
    const q = (req.query ?? {}) as { t?: string; u?: string };
    const t = String(q.t ?? '');
    const u = String(q.u ?? '');
    if (/^[0-9a-f-]{36}$/i.test(t)) {
      await prisma.mailCampaignRecipient.updateMany({ where: { id: t }, data: { clickCount: { increment: 1 } } }).catch(() => undefined);
      await prisma.mailCampaignRecipient.updateMany({ where: { id: t, clickedAt: null }, data: { clickedAt: new Date(), openedAt: new Date() } }).catch(() => undefined);
    }
    const target = /^https?:\/\//i.test(u) ? u : WEB();
    return reply.code(302).header('Location', target).send('');
  });

  // ---- public one-click unsubscribe --------------------------------------
  app.get('/api/v1/mail/unsubscribe', async (req, reply) => {
    const q = (req.query ?? {}) as { t?: string };
    const email = readUnsubToken(String(q.t ?? ''));
    if (!email) return reply.code(400).type('text/html; charset=utf-8').send(unsubPage('لینک نامعتبر است', 'این لینک لغو عضویت معتبر نیست یا دستکاری شده است.'));
    await prisma.emailOptOut.upsert({ where: { email }, create: { email, reason: 'unsubscribe-link' }, update: {} }).catch(() => undefined);
    return reply.type('text/html; charset=utf-8').send(
      unsubPage('لغو عضویت انجام شد', 'دیگر ایمیل‌های اطلاع‌رسانی گروهی برای این نشانی ارسال نمی‌شود. اگر بعداً نظرتان عوض شد، از تنظیمات حسابتان می‌توانید دوباره عضو شوید.')
    );
  });
}

// ---------------------------------------------------------------------------
// Sending helpers
// ---------------------------------------------------------------------------

function unsubKey(): string {
  return process.env.KANZHE_SECRET_KEY || process.env.KANZHE_BACKUP_KEY || process.env.TELEGRAM_BOT_TOKEN || 'kanzhe-mail-unsubscribe';
}

export function unsubToken(email: string): string {
  const norm = email.trim().toLowerCase();
  const sig = crypto.createHmac('sha256', unsubKey()).update(norm).digest('base64url').slice(0, 24);
  return `${Buffer.from(norm).toString('base64url')}.${sig}`;
}

export function readUnsubToken(token: string): string | null {
  const [b64, sig] = token.split('.');
  if (!b64 || !sig) return null;
  let email: string;
  try {
    email = Buffer.from(b64, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  if (!email.includes('@')) return null;
  const expect = crypto.createHmac('sha256', unsubKey()).update(email).digest('base64url').slice(0, 24);
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect)) ? email : null;
}

function unsubPage(title: string, body: string): string {
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — کانژه</title></head>
<body style="margin:0;background:#f4f1ea;font-family:Tahoma,Verdana,sans-serif;color:#1e1b16">
<div style="max-width:480px;margin:60px auto;padding:0 20px">
<div style="background:#fffdf8;border:1px solid #e3dccd;border-radius:12px;padding:26px 24px">
<div style="font-size:12px;letter-spacing:.14em;color:#8a3b2e;font-weight:700;margin-bottom:8px">کانژه</div>
<h1 style="font-size:19px;margin:0 0 12px">${title}</h1>
<p style="line-height:1.9;margin:0 0 16px">${body}</p>
<a href="${WEB()}" style="color:#8a3b2e">بازگشت به کانژه</a>
</div></div></body></html>`;
}

async function appendToSent(msg: {
  fromAddr: string;
  fromName: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  messageId: string;
}): Promise<void> {
  const raw = await nodemailer
    .createTransport({ streamTransport: true, buffer: true, newline: 'unix' })
    .sendMail({
      from: `${msg.fromName} <${msg.fromAddr}>`,
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      messageId: msg.messageId,
    });
  const buf = raw.message as Buffer;
  await withImap(async (c) => {
    const path = await ensureFolder(c, 'Sent', '\\Sent');
    await c.append(path, buf, ['\\Seen']);
  });
}

/** Fill {{name}}/{{email}}/{{unsubscribeUrl}} and add the footer. */
function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => vars[k.toLowerCase()] ?? '');
}

function campaignBody(c: { bodyHtml: string; bodyText: string; subject: string }, r: { email: string; name?: string | null }, unsubUrl: string) {
  const vars: Record<string, string> = {
    name: r.name || r.email.split('@')[0] || '',
    email: r.email,
    unsubscribeurl: unsubUrl,
    subject: c.subject,
  };
  const footerHtml = `<p style="font-size:12px;color:#6f6a60;margin-top:22px;line-height:1.8">این ایمیل را به‌خاطر عضویت در کانژه دریافت کرده‌اید. <a href="${unsubUrl}" style="color:#8a3b2e">لغو دریافت ایمیل‌های گروهی</a></p>`;
  let html = renderTemplate(c.bodyHtml, vars);
  if (html.includes('{{unsubscribeUrl}}') === false && c.bodyHtml.includes('{{unsubscribeUrl}}') === false) {
    html = html.replace(/<\/body>/i, `${footerHtml}</body>`);
    if (!/<\/body>/i.test(c.bodyHtml)) html = `${html}${footerHtml}`;
  }
  const textBase = c.bodyText.trim() ? c.bodyText : html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  let text = renderTemplate(textBase, vars);
  if (!text.includes(unsubUrl)) text += `\n\nلغو دریافت ایمیل‌های گروهی: ${unsubUrl}\n`;
  return { subject: renderTemplate(c.subject, vars), html, text };
}

function wrapCampaignHtml(html: string): string {
  if (/<html[\s>]/i.test(html)) return html;
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f1ea;font-family:Tahoma,Verdana,sans-serif;color:#1e1b16"><div style="max-width:560px;margin:0 auto;padding:26px 20px"><div style="background:#fffdf8;border:1px solid #e3dccd;border-radius:12px;padding:22px 24px;line-height:1.9;font-size:14px">${html}</div></div></body></html>`;
}

interface CampaignRow {
  id: string;
  subject: string;
  subjectB?: string | null;
  bodyHtml: string;
  bodyText: string;
  track?: boolean;
}

/** Rewrite http(s) links through /api/v1/mail/click and append the open pixel. */
function applyTracking(html: string, recipientId: string): string {
  const base = WEB();
  const withLinks = html.replace(/href=("|')(https?:\/\/[^"']+)\1/gi, (m, q, url: string) => {
    if (url.includes('/api/v1/mail/')) return m;
    return `href=${q}${base}/api/v1/mail/click?t=${recipientId}&u=${encodeURIComponent(url)}${q}`;
  });
  const pixel = `<img src="${base}/api/v1/mail/open?t=${recipientId}" width="1" height="1" alt="" style="display:none;border:0" />`;
  return /<\/body>/i.test(withLinks) ? withLinks.replace(/<\/body>/i, `${pixel}</body>`) : `${withLinks}${pixel}`;
}

async function deliverCampaignMail(
  c: CampaignRow,
  r: { id?: string; email: string; name?: string | null; variant?: string }
): Promise<{ messageId: string }> {
  const unsubUrl = `${WEB()}/api/v1/mail/unsubscribe?t=${encodeURIComponent(unsubToken(r.email))}`;
  const subjectRow = {
    ...c,
    subject: r.variant === 'b' && c.subjectB && c.subjectB.trim() ? c.subjectB : c.subject,
  };
  const body = campaignBody(subjectRow, r, unsubUrl);
  let html = wrapCampaignHtml(body.html);
  if (c.track && r.id) html = applyTracking(html, r.id);
  return sendMail({
    to: r.email,
    subject: body.subject,
    text: body.text,
    html,
    from: `کانژه <noreply@kanzhe.ir>`,
    headers: {
      'List-Unsubscribe': `<${unsubUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  });
}

// ---------------------------------------------------------------------------
// Audience
// ---------------------------------------------------------------------------

interface RecipientRow {
  id: string;
  email: string;
  displayName: string;
}

async function audienceRecipients(audience: string): Promise<RecipientRow[]> {
  const optOuts = (await prisma.emailOptOut.findMany({ select: { email: true } })).map((o) => o.email);
  const base: Record<string, unknown> = { email: { notIn: optOuts.length > 0 ? optOuts : ['__none__'] } };
  if (audience === 'verified') base.emailVerifiedAt = { not: null };
  else if (audience === 'unverified') base.emailVerifiedAt = null;
  else if (audience === 'active30') {
    base.emailVerifiedAt = { not: null };
    base.playEvents = { some: { playedAt: { gte: new Date(Date.now() - 30 * 24 * 3600 * 1000) } } };
  }
  const users = await prisma.user.findMany({
    where: base,
    select: { id: true, email: true, displayName: true },
    orderBy: { createdAt: 'asc' },
    take: 5000,
  });
  return users;
}

// ---------------------------------------------------------------------------
// Campaign worker
// ---------------------------------------------------------------------------

let workerTimer: NodeJS.Timeout | null = null;
let workerBusy = false;

function campaignRatePerMin(): number {
  const n = Number(process.env.MAIL_CAMPAIGN_PER_MIN || 20);
  return Number.isFinite(n) && n > 0 ? Math.min(600, n) : 20;
}

export function kickCampaignWorker(): void {
  if (workerTimer) return;
  const intervalMs = 5_000;
  workerTimer = setInterval(() => {
    void processCampaignBatch().catch((err) => console.warn('[mail-campaign] worker:', (err as Error)?.message ?? err));
  }, intervalMs);
  workerTimer.unref?.();
  void processCampaignBatch().catch(() => undefined);
}

async function processCampaignBatch(): Promise<void> {
  if (workerBusy) return;
  workerBusy = true;
  try {
    const perTick = Math.max(1, Math.ceil(campaignRatePerMin() / 12));
    const now = new Date();
    // 1) scheduled broadcasts that came due
    await prisma.mailCampaign.updateMany({ where: { status: 'scheduled', scheduledAt: { lte: now } }, data: { status: 'sending', startedAt: now } }).catch(() => undefined);
    // 2) welcome drips: enrol verified users whose signup is `delayDays` old
    const welcomes = await prisma.mailCampaign.findMany({ where: { kind: 'welcome', status: 'active' }, take: 3 });
    for (const w of welcomes) {
      const cutoff = new Date(now.getTime() - w.delayDays * 24 * 3600 * 1000);
      const optOuts = (await prisma.emailOptOut.findMany({ select: { email: true } })).map((o) => o.email);
      const already = new Set((await prisma.mailCampaignRecipient.findMany({ where: { campaignId: w.id }, select: { email: true } })).map((r) => r.email));
      const users = await prisma.user.findMany({
        where: { createdAt: { lte: cutoff }, emailVerifiedAt: { not: null }, ...(optOuts.length > 0 ? { email: { notIn: optOuts } } : {}) },
        select: { id: true, email: true, displayName: true },
        orderBy: { createdAt: 'asc' },
        take: 400,
      });
      const fresh = users.filter((u) => !already.has(u.email)).slice(0, perTick);
      if (fresh.length > 0) {
        await prisma.mailCampaignRecipient.createMany({
          data: fresh.map((u) => ({ campaignId: w.id, userId: u.id, email: u.email, name: u.displayName, variant: w.subjectB && Math.random() < 0.5 ? 'b' : 'a' })),
          skipDuplicates: true,
        });
        await prisma.mailCampaign.update({ where: { id: w.id }, data: { status: 'sending', totalCount: { increment: fresh.length }, startedAt: w.startedAt ?? now } });
      }
    }
    const campaign = await prisma.mailCampaign.findFirst({ where: { status: 'sending' }, orderBy: { startedAt: 'asc' } });
    if (!campaign) return;
    const pending = await prisma.mailCampaignRecipient.findMany({
      where: { campaignId: campaign.id, status: 'pending' },
      take: perTick,
      orderBy: { createdAt: 'asc' },
    });
    if (pending.length === 0) {
      const doneData = campaign.kind === 'welcome' ? { status: 'active', finishedAt: new Date() } : { status: 'sent', finishedAt: new Date() };
      await prisma.mailCampaign.update({ where: { id: campaign.id }, data: doneData });
      return;
    }
    for (const r of pending) {
      try {
        await deliverCampaignMail(campaign, { id: r.id, email: r.email, name: r.name, variant: r.variant });
        await prisma.mailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'sent', sentAt: new Date() } });
        await prisma.mailCampaign.update({ where: { id: campaign.id }, data: { sentCount: { increment: 1 } } });
      } catch (err) {
        await prisma.mailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'failed', error: ((err as Error)?.message ?? 'unknown').slice(0, 200) } });
        await prisma.mailCampaign.update({ where: { id: campaign.id }, data: { failCount: { increment: 1 } } });
      }
    }
    const remaining = await prisma.mailCampaignRecipient.count({ where: { campaignId: campaign.id, status: 'pending' } });
    if (remaining === 0) {
      const doneData = campaign.kind === 'welcome' ? { status: 'active', finishedAt: new Date() } : { status: 'sent', finishedAt: new Date() };
      await prisma.mailCampaign.update({ where: { id: campaign.id }, data: doneData });
    }
  } finally {
    workerBusy = false;
  }
}

/** Called from server.ts after routes are registered. */
export function startCampaignWorker(): void {
  kickCampaignWorker();
}
