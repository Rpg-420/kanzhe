/**
 * Admin broadcast campaigns — SMS and Telegram (/admin/campaigns).
 *
 * Email campaigns live in mail-admin.ts (MailCampaign); this module adds the
 * two other channels on one shared ledger so the campaign screen can treat
 * them alike:
 *
 *  - SMS goes through the same IPPanel Edge account as phone OTP, but uses the
 *    `webservice` sending type (free text, many recipients per request). Only
 *    numbers that are verified (or stored, depending on audience) are targeted
 *    and `SmsOptOut` numbers are always excluded.
 *  - Telegram goes through the bot already configured for login/recovery
 *    (`resolveBotToken`), one message per linked chat. Copy is sent as plain
 *    text so operator-typed `<` cannot make Telegram reject it.
 *
 * `POST /campaigns/:id/start` snapshots the audience into BroadcastRecipient
 * rows and flips status to `sending`; the in-process worker below delivers at
 * a bounded rate (SMS_CAMPAIGN_PER_MIN default 30, TELEGRAM_CAMPAIGN_PER_MIN
 * default 60) so a campaign never floods the provider or Telegram.
 */
import type { FastifyInstance } from 'fastify';
import { prisma } from './db';
import { requirePermission } from './acl';
import { recordAudit } from './audit';
import { ippanelSettings, normalizeIranPhone, sendBulkSms, smsBulkConfigured, smsConfigured } from './sms';
import { resolveBotToken, sendTelegramMessage } from './telegram';
import { baleBotToken, sendBaleMessage } from './bale';

type Channel = 'sms' | 'telegram' | 'bale';

const CHANNELS: Channel[] = ['sms', 'telegram', 'bale'];
const SMS_AUDIENCES = ['verified_phone', 'all_phone'] as const;
const TG_AUDIENCES = ['telegram_linked'] as const;
const BALE_AUDIENCES = ['bale_linked'] as const;

function parseChannel(raw: unknown): Channel | null {
  return CHANNELS.includes(raw as Channel) ? (raw as Channel) : null;
}

function audienceAllowed(channel: Channel, audience: string): boolean {
  if (channel === 'sms') return (SMS_AUDIENCES as readonly string[]).includes(audience);
  if (channel === 'bale') return (BALE_AUDIENCES as readonly string[]).includes(audience);
  return (TG_AUDIENCES as readonly string[]).includes(audience);
}

/** Replace {{name}} in campaign copy; plain text only, never HTML. */
export function renderBroadcastBody(body: string, name?: string | null): string {
  return body.replace(/\{\{\s*name\s*\}\}/gi, (name ?? '').trim() || 'دوست عزیز');
}

interface SmsRecipient { userId: string; target: string; name: string }
interface TgRecipient { userId: string; target: string; name: string | null }

async function smsAudience(audience: string): Promise<SmsRecipient[]> {
  const [users, optOuts] = await Promise.all([
    prisma.user.findMany({
      where: {
        phone: { not: null },
        ...(audience === 'verified_phone' ? { phoneVerifiedAt: { not: null } } : {}),
      },
      select: { id: true, phone: true, displayName: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.smsOptOut.findMany({ select: { phone: true } }),
  ]);
  const blocked = new Set(optOuts.map((o) => o.phone));
  const seen = new Set<string>();
  const out: SmsRecipient[] = [];
  for (const u of users) {
    const phone = normalizeIranPhone(u.phone);
    if (!phone || blocked.has(phone) || seen.has(phone)) continue;
    seen.add(phone);
    out.push({ userId: u.id, target: phone, name: u.displayName });
  }
  return out;
}

async function telegramAudience(): Promise<TgRecipient[]> {
  const links = await prisma.telegramLink.findMany({
    select: { chatId: true, userId: true, user: { select: { displayName: true } } },
    orderBy: { createdAt: 'asc' },
  });
  const seen = new Set<string>();
  const out: TgRecipient[] = [];
  for (const l of links) {
    const chatId = String(l.chatId ?? '').trim();
    if (!chatId || seen.has(chatId)) continue;
    seen.add(chatId);
    out.push({ userId: l.userId, target: chatId, name: l.user?.displayName ?? null });
  }
  return out;
}

async function baleAudience(): Promise<TgRecipient[]> {
  const links = await prisma.baleLink.findMany({
    select: { chatId: true, userId: true, user: { select: { displayName: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return links.map((l) => ({ userId: l.userId, target: l.chatId, name: l.user?.displayName ?? null }));
}

async function audienceFor(channel: Channel, audience: string): Promise<Array<{ userId: string; target: string; name: string | null }>> {
  if (channel === 'sms') return smsAudience(audience);
  if (channel === 'bale') return baleAudience();
  return telegramAudience();
}

const rateFromEnv = (name: string, fallback: number): number => {
  const n = Number(process.env[name] || fallback);
  return Number.isFinite(n) && n > 0 ? Math.min(600, n) : fallback;
};

export function registerBroadcastAdminRoutes(app: FastifyInstance): void {
  const requireAdmin = async (req: Parameters<typeof requirePermission>[0], action: 'read' | 'write' = 'read') =>
    requirePermission(req, 'config', action);

  // ---- overview -----------------------------------------------------------
  app.get('/api/v1/admin/broadcasts/overview', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const [verifiedPhones, allPhones, optOuts, tgChats, baleChats, campaigns, statusRows, botToken] = await Promise.all([
      prisma.user.count({ where: { phone: { not: null }, phoneVerifiedAt: { not: null } } }),
      prisma.user.count({ where: { phone: { not: null } } }),
      prisma.smsOptOut.count(),
      prisma.telegramLink.count(),
      prisma.baleLink.count(),
      prisma.broadcastCampaign.count(),
      prisma.broadcastCampaign.groupBy({ by: ['channel', 'status'], _count: true }),
      resolveBotToken(),
    ]);
    const settings = ippanelSettings();
    const byChannel: Record<string, Record<string, number>> = {};
    for (const row of statusRows) {
      byChannel[row.channel] = byChannel[row.channel] ?? {};
      byChannel[row.channel][row.status] = row._count;
    }
    return {
      sms: {
        configured: smsConfigured(),
        bulkReady: smsBulkConfigured(),
        fromNumber: settings.fromNumber || null,
        verifiedPhones,
        allPhones,
        optOuts,
      },
      telegram: {
        configured: Boolean(botToken),
        linkedChats: tgChats,
      },
      bale: { configured: Boolean(baleBotToken()), linkedChats: baleChats },
      campaigns: { total: campaigns, byChannel },
    };
  });

  // ---- audience preview ---------------------------------------------------
  app.get('/api/v1/admin/broadcasts/audience', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const q = (req.query ?? {}) as { channel?: string; audience?: string };
    const channel = parseChannel(q.channel);
    if (!channel) return reply.code(400).send({ error: 'کانال معتبر نیست.' });
    const audience = channel === 'sms' && q.audience === 'all_phone' ? 'all_phone' : channel === 'sms' ? 'verified_phone' : channel === 'bale' ? 'bale_linked' : 'telegram_linked';
    const rows = await audienceFor(channel, audience);
    return { channel, audience, count: rows.length, sample: rows.slice(0, 5).map((r) => ({ name: r.name, target: r.target })) };
  });

  // ---- SMS opt-outs -------------------------------------------------------
  app.get('/api/v1/admin/broadcasts/sms/opt-outs', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const rows = await prisma.smsOptOut.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
    return { optOuts: rows };
  });

  app.post('/api/v1/admin/broadcasts/sms/opt-outs', async (req, reply) => {
    const admin = await requireAdmin(req, 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as { phone?: unknown; reason?: unknown };
    const phone = normalizeIranPhone(b.phone);
    if (!phone) return reply.code(400).send({ error: 'شماره موبایل معتبر نیست.' });
    const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 200) || null : null;
    const row = await prisma.smsOptOut.upsert({
      where: { phone },
      create: { phone, reason },
      update: { reason },
    });
    await recordAudit({ actorId: admin.id, action: 'broadcast.optout.add', targetType: 'smsOptOut', targetId: phone, meta: { reason } }).catch(() => undefined);
    return { optOut: row };
  });

  app.delete('/api/v1/admin/broadcasts/sms/opt-outs/:phone', async (req, reply) => {
    const admin = await requireAdmin(req, 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { phone: raw } = req.params as { phone: string };
    const phone = normalizeIranPhone(decodeURIComponent(raw ?? ''));
    if (!phone) return reply.code(400).send({ error: 'شماره موبایل معتبر نیست.' });
    const removed = await prisma.smsOptOut.deleteMany({ where: { phone } });
    if (removed.count === 0) return reply.code(404).send({ error: 'این شماره در فهرست انصراف نیست.' });
    await recordAudit({ actorId: admin.id, action: 'broadcast.optout.remove', targetType: 'smsOptOut', targetId: phone }).catch(() => undefined);
    return { ok: true };
  });

  // ---- campaigns ----------------------------------------------------------
  app.get('/api/v1/admin/broadcasts', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const q = (req.query ?? {}) as { channel?: string };
    const channel = q.channel ? parseChannel(q.channel) : null;
    if (q.channel && !channel) return reply.code(400).send({ error: 'کانال معتبر نیست.' });
    const rows = await prisma.broadcastCampaign.findMany({
      where: channel ? { channel } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true, channel: true, name: true, audience: true, status: true,
        totalCount: true, sentCount: true, failCount: true,
        createdAt: true, startedAt: true, finishedAt: true,
      },
    });
    return { campaigns: rows };
  });

  app.post('/api/v1/admin/broadcasts', async (req, reply) => {
    const admin = await requireAdmin(req, 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const channel = parseChannel(b.channel);
    if (!channel) return reply.code(400).send({ error: 'کانال معتبر نیست.' });
    const name = String(b.name ?? '').trim().slice(0, 120);
    const body = String(b.body ?? '').trim();
    const defaultAudience = channel === 'sms' ? 'verified_phone' : channel === 'bale' ? 'bale_linked' : 'telegram_linked';
    const audience = audienceAllowed(channel, String(b.audience)) ? String(b.audience) : defaultAudience;
    if (!name || !body) return reply.code(400).send({ error: 'نام و متن کمپین لازم است.' });
    if (body.length > 2000) return reply.code(400).send({ error: 'متن کمپین حداکثر ۲۰۰۰ نویسه است.' });
    const c = await prisma.broadcastCampaign.create({
      data: { channel, name, body, audience, createdBy: admin.id },
    });
    await recordAudit({ actorId: admin.id, action: 'broadcast.create', targetType: 'broadcastCampaign', targetId: c.id, meta: { channel, audience } }).catch(() => undefined);
    return { campaign: { id: c.id } };
  });

  app.get('/api/v1/admin/broadcasts/:id', async (req, reply) => {
    if (!(await requireAdmin(req))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.broadcastCampaign.findUnique({ where: { id } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد.' });
    const [failed, sent, skipped] = await Promise.all([
      prisma.broadcastRecipient.findMany({
        where: { campaignId: id, status: 'failed' },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { target: true, name: true, error: true, createdAt: true },
      }),
      prisma.broadcastRecipient.count({ where: { campaignId: id, status: 'sent' } }),
      prisma.broadcastRecipient.count({ where: { campaignId: id, status: 'skipped' } }),
    ]);
    return { campaign: c, recipients: { sent, skipped, failedSample: failed } };
  });

  app.put('/api/v1/admin/broadcasts/:id', async (req, reply) => {
    if (!(await requireAdmin(req, 'write'))) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.broadcastCampaign.findUnique({ where: { id } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد.' });
    if (c.status !== 'draft' && c.status !== 'cancelled') {
      return reply.code(400).send({ error: 'فقط پیش‌نویس‌ها یا کمپین‌های لغوشده قابل ویرایش‌اند.' });
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    if (typeof b.name === 'string') {
      const name = b.name.trim().slice(0, 120);
      if (!name) return reply.code(400).send({ error: 'نام کمپین لازم است.' });
      data.name = name;
    }
    if (typeof b.body === 'string') {
      const body = b.body.trim();
      if (!body) return reply.code(400).send({ error: 'متن کمپین لازم است.' });
      if (body.length > 2000) return reply.code(400).send({ error: 'متن کمپین حداکثر ۲۰۰۰ نویسه است.' });
      data.body = body;
    }
    if (typeof b.audience === 'string' && audienceAllowed(c.channel as Channel, b.audience)) data.audience = b.audience;
    const updated = await prisma.broadcastCampaign.update({ where: { id }, data });
    return { campaign: updated };
  });

  app.delete('/api/v1/admin/broadcasts/:id', async (req, reply) => {
    const admin = await requireAdmin(req, 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.broadcastCampaign.findUnique({ where: { id }, select: { status: true, name: true } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد.' });
    if (c.status === 'sending') return reply.code(400).send({ error: 'کمپین در حال ارسال است؛ اول لغوش کنید.' });
    await prisma.broadcastCampaign.delete({ where: { id } });
    await recordAudit({ actorId: admin.id, action: 'broadcast.delete', targetType: 'broadcastCampaign', targetId: id, meta: { name: c.name } }).catch(() => undefined);
    return { ok: true };
  });

  /** Send one copy to the operator (SMS: their phone or body.to; Telegram: their linked chat or body.chatId). */
  app.post('/api/v1/admin/broadcasts/:id/test', async (req, reply) => {
    const admin = await requireAdmin(req, 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.broadcastCampaign.findUnique({ where: { id } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد.' });
    const b = (req.body ?? {}) as { to?: unknown; chatId?: unknown };
    const text = renderBroadcastBody(c.body, 'تست');
    if (c.channel === 'sms') {
      if (!smsBulkConfigured()) return reply.code(400).send({ error: 'خط ارسال پیامک (IPPANEL_API_KEY و IPPANEL_FROM_NUMBER) تنظیم نشده است.' });
      const actor = typeof b.to === 'string'
        ? null
        : await prisma.user.findUnique({ where: { id: admin.id }, select: { phone: true } });
      const rawTo = typeof b.to === 'string' ? b.to : (actor?.phone ?? '');
      const to = normalizeIranPhone(rawTo);
      if (!to) return reply.code(400).send({ error: 'شماره موبایل معتبر نیست (یا به حساب خود شماره تأییدشده اضافه کنید).' });
      const sent = await sendBulkSms(text, [to], ippanelSettings());
      if (!sent.ok) return reply.code(502).send({ error: `ارسال ناموفق: ${sent.error ?? 'unknown'}`.slice(0, 240) });
      return { ok: true, to, outboxId: sent.outboxId ?? null };
    }
    if (c.channel === 'bale') {
      if (!baleBotToken()) return reply.code(400).send({ error: 'ربات بله تنظیم نشده است.' });
      let baleChat = typeof b.chatId === 'string' ? b.chatId.trim() : '';
      if (!baleChat) {
        const link = await prisma.baleLink.findFirst({ where: { userId: admin.id }, select: { chatId: true } });
        baleChat = link?.chatId ?? '';
      }
      if (!baleChat) return reply.code(400).send({ error: 'حساب شما به بله وصل نیست؛ یا chatId را وارد کنید.' });
      const okBale = await sendBaleMessage(baleChat, text);
      if (!okBale) return reply.code(502).send({ error: 'بله پیام آزمایشی را نپذیرفت.' });
      return { ok: true, chatId: baleChat };
    }
    if (!(await resolveBotToken())) return reply.code(400).send({ error: 'ربات تلگرام تنظیم نشده است.' });
    let chatId = typeof b.chatId === 'string' ? b.chatId.trim() : '';
    if (!chatId) {
      const link = await prisma.telegramLink.findFirst({ where: { userId: admin.id }, select: { chatId: true } });
      chatId = link?.chatId ?? '';
    }
    if (!chatId) return reply.code(400).send({ error: 'حساب شما به تلگرام وصل نیست؛ یا chatId را وارد کنید.' });
    const ok = await sendTelegramMessage(chatId, text, { parseMode: 'none' });
    if (!ok) return reply.code(502).send({ error: 'تلگرام پیام آزمایشی را نپذیرفت.' });
    return { ok: true, chatId };
  });

  app.post('/api/v1/admin/broadcasts/:id/start', async (req, reply) => {
    const admin = await requireAdmin(req, 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.broadcastCampaign.findUnique({ where: { id } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد.' });
    if (c.status === 'sending') return reply.code(400).send({ error: 'در حال ارسال است.' });
    if (c.status === 'sent') return reply.code(400).send({ error: 'این کمپین قبلاً ارسال شده است.' });
    const channel = parseChannel(c.channel);
    if (!channel) return reply.code(400).send({ error: 'کانال معتبر نیست.' });
    if (channel === 'sms' && !smsBulkConfigured()) {
      return reply.code(400).send({ error: 'خط ارسال پیامک (IPPANEL_API_KEY و IPPANEL_FROM_NUMBER) تنظیم نشده است.' });
    }
    if (channel === 'telegram' && !(await resolveBotToken())) {
      return reply.code(400).send({ error: 'ربات تلگرام تنظیم نشده است.' });
    }
    if (channel === 'bale' && !baleBotToken()) {
      return reply.code(400).send({ error: 'ربات بله تنظیم نشده است.' });
    }
    const recipients = await audienceFor(channel, c.audience);
    if (recipients.length === 0) return reply.code(400).send({ error: 'مخاطبی برای این گروه پیدا نشد.' });
    await prisma.$transaction([
      prisma.broadcastRecipient.deleteMany({ where: { campaignId: id } }),
      prisma.broadcastRecipient.createMany({
        data: recipients.map((r) => ({ campaignId: id, userId: r.userId, target: r.target, name: r.name })),
      }),
      prisma.broadcastCampaign.update({
        where: { id },
        data: {
          status: 'sending', totalCount: recipients.length, sentCount: 0, failCount: 0,
          startedAt: new Date(), finishedAt: null,
        },
      }),
    ]);
    await recordAudit({
      actorId: admin.id, action: 'broadcast.start', targetType: 'broadcastCampaign', targetId: id,
      meta: { channel, total: recipients.length },
    }).catch(() => undefined);
    kickBroadcastWorker();
    return { ok: true, total: recipients.length };
  });

  app.post('/api/v1/admin/broadcasts/:id/cancel', async (req, reply) => {
    const admin = await requireAdmin(req, 'write');
    if (!admin) return reply.code(403).send({ error: 'unauthorized' });
    const { id } = req.params as { id: string };
    const c = await prisma.broadcastCampaign.findUnique({ where: { id }, select: { status: true } });
    if (!c) return reply.code(404).send({ error: 'کمپین پیدا نشد.' });
    if (c.status !== 'sending') return reply.code(400).send({ error: 'این کمپین در حال ارسال نیست.' });
    const now = new Date();
    await prisma.$transaction([
      prisma.broadcastCampaign.update({ where: { id }, data: { status: 'cancelled', finishedAt: now } }),
      prisma.broadcastRecipient.updateMany({
        where: { campaignId: id, status: 'pending' },
        data: { status: 'skipped', error: 'لغو شد' },
      }),
    ]);
    await recordAudit({ actorId: admin.id, action: 'broadcast.cancel', targetType: 'broadcastCampaign', targetId: id }).catch(() => undefined);
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------
// Broadcast worker (shared by SMS and Telegram campaigns)
// ---------------------------------------------------------------------------

let workerTimer: NodeJS.Timeout | null = null;
let workerBusy = false;

export function kickBroadcastWorker(): void {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    void processBroadcastBatch().catch((err) => console.warn('[broadcast] worker:', (err as Error)?.message ?? err));
  }, 5_000);
  workerTimer.unref?.();
  void processBroadcastBatch().catch(() => undefined);
}

/** Mark the campaign finished when nothing is pending; cancelled ones are left alone. */
async function settleCampaign(campaignId: string): Promise<void> {
  const remaining = await prisma.broadcastRecipient.count({ where: { campaignId, status: 'pending' } });
  if (remaining > 0) return;
  await prisma.broadcastCampaign.updateMany({
    where: { id: campaignId, status: 'sending' },
    data: { status: 'sent', finishedAt: new Date() },
  });
}

async function processSmsCampaign(campaign: { id: string; body: string }): Promise<void> {
  const perMin = rateFromEnv('SMS_CAMPAIGN_PER_MIN', 30);
  const perTick = Math.max(1, Math.ceil(perMin / 12));
  const pending = await prisma.broadcastRecipient.findMany({
    where: { campaignId: campaign.id, status: 'pending' },
    take: Math.min(20, perTick),
    orderBy: { createdAt: 'asc' },
  });
  if (pending.length === 0) return settleCampaign(campaign.id);
  const settings = ippanelSettings();
  // Personalised copy differs per recipient → one request each. Plain copy is
  // batched: the webservice type accepts up to 20 recipients per request.
  if (/\{\{\s*name\s*\}\}/i.test(campaign.body)) {
    for (const r of pending) {
      const sent = await sendBulkSms(renderBroadcastBody(campaign.body, r.name), [r.target], settings);
      await prisma.broadcastRecipient.update({
        where: { id: r.id },
        data: sent.ok ? { status: 'sent', sentAt: new Date() } : { status: 'failed', error: (sent.error ?? 'unknown').slice(0, 200) },
      });
      await prisma.broadcastCampaign.update({
        where: { id: campaign.id },
        data: sent.ok ? { sentCount: { increment: 1 } } : { failCount: { increment: 1 } },
      });
    }
  } else {
    const sent = await sendBulkSms(campaign.body, pending.map((r) => r.target), settings);
    await prisma.$transaction([
      ...pending.map((r) => prisma.broadcastRecipient.update({
        where: { id: r.id },
        data: sent.ok ? { status: 'sent', sentAt: new Date() } : { status: 'failed', error: (sent.error ?? 'unknown').slice(0, 200) },
      })),
      prisma.broadcastCampaign.update({
        where: { id: campaign.id },
        data: sent.ok ? { sentCount: { increment: pending.length } } : { failCount: { increment: pending.length } },
      }),
    ]);
  }
  await settleCampaign(campaign.id);
}

async function processTelegramCampaign(campaign: { id: string; body: string }): Promise<void> {
  const perMin = rateFromEnv('TELEGRAM_CAMPAIGN_PER_MIN', 60);
  const perTick = Math.max(1, Math.ceil(perMin / 12));
  const pending = await prisma.broadcastRecipient.findMany({
    where: { campaignId: campaign.id, status: 'pending' },
    take: perTick,
    orderBy: { createdAt: 'asc' },
  });
  if (pending.length === 0) return settleCampaign(campaign.id);
  const botToken = await resolveBotToken();
  if (!botToken) {
    // The bot token was removed mid-campaign: fail the rest instead of looping.
    await prisma.broadcastRecipient.updateMany({
      where: { campaignId: campaign.id, status: 'pending' },
      data: { status: 'failed', error: 'ربات تلگرام تنظیم نشده است' },
    });
    const left = await prisma.broadcastRecipient.count({ where: { campaignId: campaign.id, status: 'failed' } });
    await prisma.broadcastCampaign.update({
      where: { id: campaign.id },
      data: { status: 'cancelled', failCount: left, finishedAt: new Date() },
    });
    return;
  }
  for (const r of pending) {
    const ok = await sendTelegramMessage(r.target, renderBroadcastBody(campaign.body, r.name), { parseMode: 'none' });
    await prisma.broadcastRecipient.update({
      where: { id: r.id },
      data: ok ? { status: 'sent', sentAt: new Date() } : { status: 'failed', error: 'تلگرام پیام را نپذیرفت' },
    });
    await prisma.broadcastCampaign.update({
      where: { id: campaign.id },
      data: ok ? { sentCount: { increment: 1 } } : { failCount: { increment: 1 } },
    });
  }
  await settleCampaign(campaign.id);
}

async function processBaleCampaign(campaign: { id: string; body: string }): Promise<void> {
  const perMin = rateFromEnv('BALE_CAMPAIGN_PER_MIN', 40);
  const perTick = Math.max(1, Math.ceil(perMin / 12));
  const pending = await prisma.broadcastRecipient.findMany({
    where: { campaignId: campaign.id, status: 'pending' },
    take: Math.min(20, perTick),
    orderBy: { createdAt: 'asc' },
  });
  if (pending.length === 0) return settleCampaign(campaign.id);
  if (!baleBotToken()) {
    await prisma.broadcastRecipient.updateMany({
      where: { campaignId: campaign.id, status: 'pending' },
      data: { status: 'failed', error: 'ربات بله تنظیم نشده است' },
    });
    const left = await prisma.broadcastRecipient.count({ where: { campaignId: campaign.id, status: 'failed' } });
    await prisma.broadcastCampaign.update({ where: { id: campaign.id }, data: { status: 'cancelled', failCount: left, finishedAt: new Date() } });
    return;
  }
  for (const r of pending) {
    const ok = await sendBaleMessage(r.target, renderBroadcastBody(campaign.body, r.name));
    await prisma.broadcastRecipient.update({
      where: { id: r.id },
      data: ok ? { status: 'sent', sentAt: new Date() } : { status: 'failed', error: 'بله پیام را نپذیرفت' },
    });
    await prisma.broadcastCampaign.update({
      where: { id: campaign.id },
      data: ok ? { sentCount: { increment: 1 } } : { failCount: { increment: 1 } },
    });
  }
  await settleCampaign(campaign.id);
}

async function processBroadcastBatch(): Promise<void> {
  if (workerBusy) return;
  workerBusy = true;
  try {
    for (const channel of CHANNELS) {
      // One campaign per channel per tick keeps SMS and Telegram from starving
      // each other; oldest sending campaign goes first.
      const campaign = await prisma.broadcastCampaign.findFirst({
        where: { channel, status: 'sending' },
        orderBy: { startedAt: 'asc' },
        select: { id: true, body: true },
      });
      if (!campaign) continue;
      if (channel === 'sms') await processSmsCampaign(campaign);
      else if (channel === 'bale') await processBaleCampaign(campaign);
      else await processTelegramCampaign(campaign);
    }
  } finally {
    workerBusy = false;
  }
}

/** Called from server.ts after routes are registered. */
export function startBroadcastWorker(): void {
  kickBroadcastWorker();
}
