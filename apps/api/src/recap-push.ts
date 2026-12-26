/**
 * Monthly recap delivery. The builder and formatter are pure (telegram-recap.ts);
 * this module only reads real rows, talks to the Bot API and records the month
 * as delivered so a restart or a second replica cannot send it twice.
 */
import { resolveBotToken } from './telegram';
import crypto from 'node:crypto';
import { prisma } from './db';
import { getConfigFlag } from './config';
import {
  buildMonthlyRecap,
  formatRecapMessage,
  monthWindow,
  yearMonthKey,
  type RecapEvent,
} from './telegram-recap';
import { sendBaleMessage } from './bale';
import { getChatPrefs } from './bot-services';

export const RECAP_FLAG = 'monthlyRecapEnabled';
export const TELEGRAM_SEND_URL = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').trim().replace(/\/+$/, '');
/** Links fetched per page while walking the whole Telegram link table. */
export const RECAP_LINK_PAGE = 500;
/** Parallel sends per batch — a dead/blocked chat must not stall the rest. */
export const RECAP_SEND_BATCH = 5;
/** Per-message send timeout. */
export const RECAP_SEND_TIMEOUT_MS = 5_000;
/** A `sending:` claim older than this is considered abandoned by a crashed replica. */
export const RECAP_STALE_CLAIM_MS = 10 * 60 * 1000;
/** Upper bound on PlayEvent rows read per user batch. */
export const RECAP_EVENT_LIMIT = 20_000;
const USER_BATCH = 200;

export function recapSentKey(month: string): string {
  return `recap.sent.${month}`;
}

/** Telegram caps a message at 4096 characters; stay safely below it. */
export function truncateMessage(text: string, max = 4000): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export interface RecapWindow {
  /** Local-calendar month key, `YYYY-MM` (Tehran). */
  month: string;
  /** Local midnight on the 1st of that month (Tehran). */
  start: Date;
  /** Local midnight on the 1st of the next month (exclusive). */
  end: Date;
}

/**
 * The month a recap covers, on the listeners' calendar (Asia/Tehran). The
 * builder and the window use the same `monthWindow` definition so a play just
 * after local midnight on the 1st is never counted in the previous month.
 */
export function previousMonthKey(now: Date = new Date()): string {
  const [year, month] = yearMonthKey(now).split('-').map(Number) as [number, number];
  const prev = new Date(Date.UTC(year, month - 2, 1));
  return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Per-recipient delivery marker: a success is never resent while a failure retries. */
export function recapDeliveryKey(month: string, chatId: string): string {
  return `recap.sent.${month}.${chatId}`;
}

export function recapMonthWindow(now: Date = new Date()): RecapWindow {
  const month = yearMonthKey(now);
  const win = monthWindow(month);
  if (!win) throw new Error(`invalid recap month key: ${month}`);
  return { month: win.month, start: win.start, end: win.end };
}

export interface RecapPushResult {
  sent: number;
  skipped: boolean;
  month?: string;
}

/** Walk every Telegram link in cursor pages (never silently stop at 500). */
async function allTelegramLinks(): Promise<Array<{ chatId: string; userId: string }>> {
  const rows: Array<{ chatId: string; userId: string }> = [];
  let cursor: string | null = null;
  for (;;) {
    const page: Array<{ chatId: string; userId: string }> = await prisma.telegramLink.findMany({
      select: { chatId: true, userId: true },
      orderBy: { chatId: 'asc' },
      take: RECAP_LINK_PAGE,
      ...(cursor ? { cursor: { chatId: cursor }, skip: 1 } : {}),
    });
    rows.push(...page);
    if (page.length < RECAP_LINK_PAGE) break;
    const last: string | undefined = page[page.length - 1]?.chatId;
    if (!last || last === cursor) break;
    cursor = last;
  }
  return rows;
}

/**
 * Build one recap per linked user from that user's own plays (never a shared
 * "public" recap), querying in bounded user chunks.
 */
async function recapsByUser(
  userIds: readonly string[],
  start: Date,
  end: Date,
  monthKey: string,
): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  for (let i = 0; i < userIds.length; i += USER_BATCH) {
    const chunk = userIds.slice(i, i + USER_BATCH);
    const rows = await prisma.playEvent.findMany({
      where: { userId: { in: chunk }, playedAt: { gte: start, lt: end } },
      select: {
        userId: true,
        trackId: true,
        playedAt: true,
        track: { select: { title: true, artistName: true, duration: true } },
      },
      take: RECAP_EVENT_LIMIT,
      orderBy: { playedAt: 'desc' },
    });
    const grouped = new Map<string, RecapEvent[]>();
    for (const row of rows) {
      if (!row.userId) continue;
      const list = grouped.get(row.userId) ?? [];
      list.push({
        trackId: row.trackId,
        playedAt: row.playedAt,
        title: row.track.title,
        artistName: row.track.artistName,
        durationSeconds: row.track.duration,
      });
      grouped.set(row.userId, list);
    }
    for (const userId of chunk) {
      const events = grouped.get(userId);
      if (!events || events.length === 0) continue;
      const recap = buildMonthlyRecap(events, { monthKey });
      if (!recap) continue;
      const text = truncateMessage(formatRecapMessage(recap));
      if (text) texts.set(userId, text);
    }
  }
  return texts;
}

/**
 * Atomically claim this month's delivery. A unique Config insert is the
 * cross-replica lock; an abandoned `sending:` claim is reclaimed only after it
 * goes stale, and only with a conditional update so two reclaimers cannot both
 * win.
 */
export async function claimRecapMonth(month: string, now = Date.now()): Promise<string | null> {
  const key = recapSentKey(month);
  const claim = `sending:${crypto.randomUUID()}`;
  try {
    await prisma.config.create({ data: { key, value: claim } });
    return claim;
  } catch (err) {
    if ((err as { code?: string }).code !== 'P2002') throw err;
    const existing = await prisma.config.findUnique({
      where: { key },
      select: { value: true, updatedAt: true },
    });
    if (!existing || !existing.value.startsWith('sending:')) return null;
    const staleBefore = new Date(now - RECAP_STALE_CLAIM_MS);
    if (!existing.updatedAt || existing.updatedAt.getTime() >= staleBefore.getTime()) return null;
    const res = await prisma.config.updateMany({
      where: { key, value: existing.value, updatedAt: { lt: staleBefore } },
      data: { value: claim },
    });
    return res.count > 0 ? claim : null;
  }
}

/** Send in batches of RECAP_SEND_BATCH with a short per-request timeout. */
async function sendRecaps(token: string, items: Array<{ chatId: string; text: string }>): Promise<boolean[]> {
  const delivered: boolean[] = [];
  for (let i = 0; i < items.length; i += RECAP_SEND_BATCH) {
    const batch = items.slice(i, i + RECAP_SEND_BATCH);
    const results = await Promise.all(batch.map(async (item) => {
      try {
        // The bot token stays in the URL and never in a log line or error body.
        const response = await fetch(`${TELEGRAM_SEND_URL}/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: item.chatId, text: item.text }),
          signal: AbortSignal.timeout(RECAP_SEND_TIMEOUT_MS),
        });
        return response.ok;
      } catch {
        // One dead chat must not stop the others; its marker stays absent so the
        // next scheduler tick retries only that recipient.
        return false;
      }
    }));
    delivered.push(...results);
  }
  return delivered;
}

export async function pushMonthlyRecaps(now: Date = new Date()): Promise<RecapPushResult> {
  if (!(await getConfigFlag(RECAP_FLAG, true))) return { sent: 0, skipped: true };
  // Same env/config resolution as the webhook so rotating the bot token in the
  // admin settings reaches recaps without a redeploy.
  const token = await resolveBotToken();
  if (!token) return { sent: 0, skipped: true }; // no credentials, no fake sends

  // A recap covers the last COMPLETE calendar month, never the live month:
  // sending on the first tick used to mark a month delivered on day one and drop
  // all activity after that tick.
  const month = previousMonthKey(now);
  const win = monthWindow(month);
  if (!win) throw new Error(`invalid recap month key: ${month}`);
  const { start, end } = win;
  const key = recapSentKey(month);

  const links = await allTelegramLinks();
  const baleLinks = await prisma.baleLink.findMany({ select: { chatId: true, userId: true } }).catch(() => []);
  if (links.length === 0 && baleLinks.length === 0) return { sent: 0, skipped: true, month };

  const userIds = [...new Set([...links.map((link) => link.userId), ...baleLinks.map((link) => link.userId)])];
  const texts = await recapsByUser(userIds, start, end, month);
  const pending: Array<{ chatId: string; text: string }> = [];
  for (const link of links) {
    const text = texts.get(link.userId);
    if (!text) continue;
    if (!(await getChatPrefs('telegram', link.chatId).catch(() => ({ recap: true }))).recap) continue;
    const delivered = await prisma.config.findUnique({ where: { key: recapDeliveryKey(month, link.chatId) } });
    if (!delivered) pending.push({ chatId: link.chatId, text });
  }

  let sent = 0;
  if (pending.length > 0) {
    const claim = await claimRecapMonth(month, now.getTime());
    if (claim) {
      let results: boolean[] = [];
      try {
        results = await sendRecaps(token, pending);
      } catch (err) {
        await prisma.config.deleteMany({ where: { key, value: claim } }).catch(() => undefined);
        throw err;
      }
      for (let i = 0; i < pending.length; i += 1) {
        if (!results[i]) continue;
        sent += 1;
        await prisma.config.upsert({
          where: { key: recapDeliveryKey(month, pending[i]!.chatId) },
          create: { key: recapDeliveryKey(month, pending[i]!.chatId), value: new Date(now.getTime()).toISOString() },
          update: { value: new Date(now.getTime()).toISOString() },
        }).catch(() => undefined);
      }
      if (sent === pending.length) {
        await prisma.config.updateMany({ where: { key, value: claim }, data: { value: new Date().toISOString() } });
      } else {
        // Some recipients failed: release the claim so the next tick retries.
        await prisma.config.deleteMany({ where: { key, value: claim } });
      }
    }
  }

  // Bale (بله) chats alongside Telegram: same recap text with tags stripped.
  let sentBale = 0;
  for (const link of baleLinks) {
    const text = texts.get(link.userId);
    if (!text) continue;
    if (!(await getChatPrefs('bale', link.chatId).catch(() => ({ recap: true }))).recap) continue;
    const marker = recapDeliveryKey(month, `bale:${link.chatId}`);
    if (await prisma.config.findUnique({ where: { key: marker } }).catch(() => null)) continue;
    const ok = await sendBaleMessage(link.chatId, text.replace(/<[^>]+>/g, '')).catch(() => false);
    if (ok) {
      sentBale += 1;
      await prisma.config.upsert({ where: { key: marker }, create: { key: marker, value: now.toISOString() }, update: { value: now.toISOString() } }).catch(() => undefined);
    }
  }

  return { sent: sent + sentBale, skipped: sent + sentBale === 0, month };
}
