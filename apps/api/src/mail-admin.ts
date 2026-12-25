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
import type { FastifyInstance } from 'fastify';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { prisma } from './db';
import { requirePermission } from './acl';
import { userFromRequest } from './auth';
import { recordAudit } from './audit';
import { getMailSettings, mailConfigured, sendMail } from './mail';

const WEB = () => (process.env.PUBLIC_ORIGIN || 'https://kanzhe.ir').replace(/\/+$/, '');
const ALLOWED_SENDERS = ['noreply@kanzhe.ir', 'support@kanzhe.ir'] as const;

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
        if (search) {
          // IMAP search returns sequence numbers (no uid option) → newest first.
          const res = (await c.search({ text: search }, { uid: false })) as number[];
          seqs = res.sort((a, b) => b - a).slice(page * limit, page * limit + limit);
        } else {
          const end = Math.max(1, exists - page * limit);
          const start = Math.max(1, end - limit + 1);
          if (end >= start) seqs = Array.from({ length: end - start + 1 }, (_, i) => end - i);
        }
        const items: Array<Record<string, unknown>> = [];
        if (seqs.length > 0) {
          for await (const msg of c.fetch(seqs.join(','), { uid: true, envelope: true, flags: true, internalDate: true, size: true })) {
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
              seen: flags.has('\\Seen'),
              flagged: flags.has('\\Flagged'),
              size: msg.size ?? 0,
            });
          }
        }
        return { folder, total: exists, page, limit, items: items.sort((a, b) => String(b.date).localeCompare(String(a.date))) };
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
    const fromAddr = ALLOWED_SENDERS.includes(String(b.from ?? '') as (typeof ALLOWED_SENDERS)[number]) ? String(b.from) : 'support@kanzhe.ir';
    const fromName = fromAddr === 'support@kanzhe.ir' ? 'پشتیبانی کانژه' : 'کانژه';
    if (!to || !to.includes('@')) return reply.code(400).send({ error: 'گیرنده معتبر لازم است' });
    if (!subject) return reply.code(400).send({ error: 'موضوع لازم است' });
    if (!text.trim() && !(html ?? '').trim()) return reply.code(400).send({ error: 'متن پیام خالی است' });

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
      select: { id: true, name: true, subject: true, audience: true, status: true, totalCount: true, sentCount: true, failCount: true, createdAt: true, startedAt: true, finishedAt: true },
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
    if (!name || !subject || !bodyHtml.trim()) return reply.code(400).send({ error: 'نام، موضوع و متن HTML لازم است' });
    const c = await prisma.mailCampaign.create({ data: { name, subject, bodyHtml, bodyText, audience, createdBy: user.id } });
    return { campaign: { id: c.id } };
  });

  app.get('/api/v1/admin/mail/campaigns/:id', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.mailCampaign.findUnique({ where: { id } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد' });
    const [failed, sent] = await Promise.all([
      prisma.mailCampaignRecipient.findMany({ where: { campaignId: id, status: 'failed' }, orderBy: { createdAt: 'desc' }, take: 20, select: { email: true, error: true, createdAt: true } }),
      prisma.mailCampaignRecipient.count({ where: { campaignId: id, status: 'sent' } }),
    ]);
    return { campaign: c, recipients: { sent, failedSample: failed } };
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
    const updated = await prisma.mailCampaign.update({ where: { id }, data });
    return { campaign: updated };
  });

  app.delete('/api/v1/admin/mail/campaigns/:id', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.mailCampaign.findUnique({ where: { id }, select: { status: true } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد' });
    if (c.status === 'sending') return reply.code(400).send({ error: 'کمپین در حال ارسال است؛ اول لغوش کنید' });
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
    if (c.status === 'sending') return reply.code(400).send({ error: 'در حال ارسال است' });
    if (c.status === 'sent') return reply.code(400).send({ error: 'این کمپین قبلاً ارسال شده است' });
    if (!mailConfigured(await getMailSettings())) return reply.code(400).send({ error: 'SMTP تنظیم نشده است' });

    const recipients = await audienceRecipients(c.audience);
    if (recipients.length === 0) return reply.code(400).send({ error: 'مخاطبی برای این گروه پیدا نشد' });
    await prisma.$transaction([
      prisma.mailCampaignRecipient.deleteMany({ where: { campaignId: id } }),
      prisma.mailCampaignRecipient.createMany({
        data: recipients.map((r) => ({ campaignId: id, userId: r.id, email: r.email, name: r.displayName })),
      }),
      prisma.mailCampaign.update({
        where: { id },
        data: { status: 'sending', totalCount: recipients.length, sentCount: 0, failCount: 0, startedAt: new Date(), finishedAt: null },
      }),
    ]);
    await recordAudit({ actorId: user.id, action: 'mail.campaign.start', targetType: 'mailCampaign', targetId: id, meta: { total: recipients.length } }).catch(() => undefined);
    kickCampaignWorker();
    return { ok: true, total: recipients.length };
  });

  app.post('/api/v1/admin/mail/campaigns/:id/cancel', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const res = await prisma.mailCampaign.updateMany({ where: { id, status: 'sending' }, data: { status: 'cancelled', finishedAt: new Date() } });
    if (res.count === 0) return reply.code(400).send({ error: 'کمپین در حال ارسال نبود' });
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
  bodyHtml: string;
  bodyText: string;
}

async function deliverCampaignMail(c: CampaignRow, r: { email: string; name?: string | null }): Promise<{ messageId: string }> {
  const unsubUrl = `${WEB()}/api/v1/mail/unsubscribe?t=${encodeURIComponent(unsubToken(r.email))}`;
  const body = campaignBody(c, r, unsubUrl);
  return sendMail({
    to: r.email,
    subject: body.subject,
    text: body.text,
    html: wrapCampaignHtml(body.html),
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
    const campaign = await prisma.mailCampaign.findFirst({ where: { status: 'sending' }, orderBy: { startedAt: 'asc' } });
    if (!campaign) return;
    const pending = await prisma.mailCampaignRecipient.findMany({
      where: { campaignId: campaign.id, status: 'pending' },
      take: perTick,
      orderBy: { createdAt: 'asc' },
    });
    if (pending.length === 0) {
      await prisma.mailCampaign.update({ where: { id: campaign.id }, data: { status: 'sent', finishedAt: new Date() } });
      return;
    }
    for (const r of pending) {
      try {
        await deliverCampaignMail(campaign, { email: r.email, name: r.name });
        await prisma.mailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'sent', sentAt: new Date() } });
        await prisma.mailCampaign.update({ where: { id: campaign.id }, data: { sentCount: { increment: 1 } } });
      } catch (err) {
        await prisma.mailCampaignRecipient.update({ where: { id: r.id }, data: { status: 'failed', error: ((err as Error)?.message ?? 'unknown').slice(0, 200) } });
        await prisma.mailCampaign.update({ where: { id: campaign.id }, data: { failCount: { increment: 1 } } });
      }
    }
    const remaining = await prisma.mailCampaignRecipient.count({ where: { campaignId: campaign.id, status: 'pending' } });
    if (remaining === 0) {
      await prisma.mailCampaign.update({ where: { id: campaign.id }, data: { status: 'sent', finishedAt: new Date() } });
    }
  } finally {
    workerBusy = false;
  }
}

/** Called from server.ts after routes are registered. */
export function startCampaignWorker(): void {
  kickCampaignWorker();
}

export async function mailPanelActor(req: { headers: Record<string, string | string[] | undefined> }): Promise<string | null> {
  return (await userFromRequest(req))?.id ?? null;
}
