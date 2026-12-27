/**
 * Shared services for the Telegram and Bale bot handlers (kept free of imports
 * from telegram.ts / bale.ts so there is no import cycle):
 *  - isAdminChat: ops chats from TELEGRAM_ALERT_CHAT_ID / BALE_ALERT_CHAT_ID or a
 *    linked superadmin account;
 *  - statusReport / pendingReport: the /status and /pending admin commands;
 *  - createSupportTicket: /support <text> turns a chat message into a MailTicket
 *    (visible in /admin/mail) and pings the ops chats;
 *  - getChatPrefs / setChatPref: /settings per-chat notification toggles;
 *  - listPublicPlaylists: /playlists shortcuts.
 */
import { prisma } from './db';

export type BotPlatform = 'telegram' | 'bale';

const CHANNEL_POST_STATE_KEY = 'channelPost.state';
const faNum = (n: number) => n.toLocaleString('fa-IR');

export function platformAdminChats(platform: BotPlatform): string[] {
  const raw = platform === 'telegram' ? process.env.TELEGRAM_ALERT_CHAT_ID : process.env.BALE_ALERT_CHAT_ID;
  return (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

export async function isAdminChat(platform: BotPlatform, chatId: string | number): Promise<boolean> {
  const id = String(chatId);
  if (platformAdminChats(platform).includes(id)) return true;
  try {
    const link = platform === 'telegram'
      ? await prisma.telegramLink.findFirst({ where: { chatId: id, user: { role: 'superadmin' } }, select: { chatId: true } })
      : await prisma.baleLink.findFirst({ where: { chatId: id, user: { role: 'superadmin' } }, select: { chatId: true } });
    return Boolean(link);
  } catch {
    return false;
  }
}

function uptimeText(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${faNum(d)} روز و ${faNum(h)} ساعت` : h > 0 ? `${faNum(h)} ساعت و ${faNum(m)} دقیقه` : `${faNum(m)} دقیقه`;
}

export async function statusReport(_now = new Date()): Promise<string> {
  let dbOk = false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbOk = true;
  } catch { /* reported as ❌ */ }
  const [tracks, hidden, users, media, openTickets, sendingBroadcasts, stateRow] = await Promise.all([
    prisma.track.count().catch(() => 0),
    prisma.track.count({ where: { hiddenFromPublic: true } }).catch(() => 0),
    prisma.user.count().catch(() => 0),
    prisma.mediaObject.count().catch(() => 0),
    prisma.mailTicket.count({ where: { status: 'open' } }).catch(() => 0),
    prisma.broadcastCampaign.count({ where: { status: 'sending' } }).catch(() => 0),
    prisma.config.findUnique({ where: { key: CHANNEL_POST_STATE_KEY } }).catch(() => null),
  ]);
  let lastPost = '—';
  try {
    const st = stateRow?.value ? (JSON.parse(stateRow.value) as { lastAt?: string }) : null;
    if (st?.lastAt) lastPost = new Date(st.lastAt).toLocaleString('fa-IR');
  } catch { /* keep — */ }
  return [
    '📊 وضعیت کانژه',
    `• دیتابیس: ${dbOk ? '✅' : '❌'}`,
    `• آهنگ‌ها: ${faNum(tracks)} (پنهان: ${faNum(hidden)})`,
    `• کاربران: ${faNum(users)}`,
    `• فایل‌های آرشیو: ${faNum(media)}`,
    `• تیکت‌های باز: ${faNum(openTickets)}`,
    `• کمپین‌های در حال ارسال: ${faNum(sendingBroadcasts)}`,
    `• آخرین پست کانال: ${lastPost}`,
    `• آپ‌تایم سرور: ${uptimeText(process.uptime())}`,
  ].join('\n');
}

export async function pendingReport(): Promise<string> {
  const [openTickets, pendingTickets, sendingBroadcasts, campaigns] = await Promise.all([
    prisma.mailTicket.count({ where: { status: 'open' } }).catch(() => 0),
    prisma.mailTicket.count({ where: { status: 'pending' } }).catch(() => 0),
    prisma.broadcastCampaign.count({ where: { status: 'sending' } }).catch(() => 0),
    prisma.broadcastCampaign.groupBy({ by: ['status'], _count: { _all: true } }).catch(() => [] as Array<{ status: string; _count: { _all: number } }>),
  ]);
  const b = (st: string) => campaigns.find((c) => c.status === st)?._count._all ?? 0;
  return [
    '⏳ کارهای در انتظار',
    `• تیکت‌های باز: ${faNum(openTickets)} · در انتظار پاسخ کاربر: ${faNum(pendingTickets)}`,
    `• کمپین‌های در حال ارسال: ${faNum(sendingBroadcasts)}`,
    `• کمپین‌ها — پیش‌نویس: ${faNum(b('draft'))} · ارسال‌شده: ${faNum(b('sent'))} · لغوشده: ${faNum(b('cancelled'))}`,
  ].join('\n');
}

async function notifyOpsChats(text: string): Promise<void> {
  const tgTok = (process.env.TELEGRAM_ADMIN_BOT_TOKEN || '').trim();
  const tgBase = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
  if (tgTok) {
    for (const chatId of platformAdminChats('telegram')) {
      await fetch(`${tgBase}/bot${tgTok}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => undefined);
    }
  }
  const baleTok = (process.env.BALE_ADMIN_BOT_TOKEN || '').trim();
  const baleBase = (process.env.BALE_API_BASE || 'https://tapi.bale.ai').replace(/\/+$/, '');
  if (baleTok) {
    for (const chatId of platformAdminChats('bale')) {
      await fetch(`${baleBase}/bot${baleTok}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => undefined);
    }
  }
}

export async function createSupportTicket(
  platform: BotPlatform,
  chatId: string | number,
  text: string,
): Promise<{ id: string }> {
  const body = text.trim().slice(0, 2000);
  const label = platform === 'telegram' ? 'تلگرام' : 'بله';
  const subject = `پیام از ربات ${label} — چت ${chatId}`.slice(0, 120);
  const messageId = `bot-${platform}-${chatId}-${Date.now()}`;
  const ticket = await prisma.mailTicket.create({
    data: {
      messageId,
      subject,
      fromEmail: `bot-${platform}@kanzhe.ir`,
      fromName: `کاربر ربات ${label}`,
      labels: ['ربات', label],
      notes: { create: { body } },
    },
    select: { id: true },
  }).catch(() => null);
  const note = `🆘 پیام پشتیبانی از ربات ${label}\nچت: ${chatId}\n\n${body}`;
  await notifyOpsChats(note).catch(() => undefined);
  return { id: ticket?.id ?? 'unknown' };
}

export interface ChatPrefs {
  recap: boolean;
}

const prefsKey = (platform: BotPlatform, chatId: string | number) => `botPrefs.${platform}.${chatId}`;

export async function getChatPrefs(platform: BotPlatform, chatId: string | number): Promise<ChatPrefs> {
  const row = await prisma.config.findUnique({ where: { key: prefsKey(platform, chatId) } }).catch(() => null);
  let parsed: Partial<ChatPrefs> = {};
  try { parsed = row?.value ? (JSON.parse(row.value) as Partial<ChatPrefs>) : {}; } catch { parsed = {}; }
  return { recap: parsed.recap !== false };
}

export async function setChatPref(
  platform: BotPlatform,
  chatId: string | number,
  patch: Partial<ChatPrefs>,
): Promise<ChatPrefs> {
  const current = await getChatPrefs(platform, chatId);
  const next: ChatPrefs = { ...current, ...patch };
  await prisma.config.upsert({
    where: { key: prefsKey(platform, chatId) },
    create: { key: prefsKey(platform, chatId), value: JSON.stringify(next) },
    update: { value: JSON.stringify(next) },
  });
  return next;
}

export async function listPublicPlaylists(limit = 6): Promise<Array<{ id: string; title: string }>> {
  return prisma.playlist
    .findMany({ where: { isPublic: true }, orderBy: { updatedAt: 'desc' }, take: limit, select: { id: true, title: true } })
    .catch(() => []);
}
