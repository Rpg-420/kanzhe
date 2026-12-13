/**
 * Monthly recap delivery. The builder and formatter are pure (telegram-recap.ts);
 * this module only reads real rows, talks to the Bot API and records the month
 * as delivered so a restart or a second replica cannot send it twice.
 */
import crypto from 'node:crypto';
import { prisma } from './db';
import { getConfigFlag } from './config';
import { buildMonthlyRecap, formatRecapMessage, type RecapEvent } from './telegram-recap';
import { monthKey, startOfMonth } from './metrics-detail';

export const RECAP_FLAG = 'monthlyRecapEnabled';
export const TELEGRAM_SEND_URL = 'https://api.telegram.org';

export function recapSentKey(month: string): string {
  return `recap.sent.${month}`;
}

/** Telegram caps a message at 4096 characters; stay safely below it. */
export function truncateMessage(text: string, max = 4000): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export interface RecapWindow {
  /** Local-calendar month key, `YYYY-MM`. */
  month: string;
  /** Local midnight on the 1st of that month. */
  start: Date;
  /** Local midnight on the 1st of the next month (exclusive). */
  end: Date;
}

/**
 * The month a recap covers, on the listeners' calendar. The builder used to derive
 * it from `getUTC*`, whose boundary falls at 03:30 Tehran time: a play after local
 * midnight on the 1st was counted in the previous month's recap, or dropped.
 */
export function recapMonthWindow(now: Date = new Date()): RecapWindow {
  const start = startOfMonth(now);
  return { month: monthKey(now), start, end: new Date(start.getFullYear(), start.getMonth() + 1, 1) };
}

export interface RecapPushResult {
  sent: number;
  skipped: boolean;
  month?: string;
}

export async function pushMonthlyRecaps(now: Date = new Date()): Promise<RecapPushResult> {
  if (!(await getConfigFlag(RECAP_FLAG, true))) return { sent: 0, skipped: true };
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { sent: 0, skipped: true }; // no credentials, no fake sends

  const { month, start, end } = recapMonthWindow(now);
  const key = recapSentKey(month);

  const links = await prisma.telegramLink.findMany({ select: { chatId: true }, take: 500 });
  if (links.length === 0) return { sent: 0, skipped: true, month };

  const rows = await prisma.playEvent.findMany({
    where: { playedAt: { gte: start, lt: end } },
    select: {
      trackId: true, playedAt: true,
      track: { select: { title: true, artistName: true, duration: true } },
    },
    take: 20_000,
    orderBy: { playedAt: 'desc' },
  });
  const events: RecapEvent[] = rows.map((row) => ({
    trackId: row.trackId,
    playedAt: row.playedAt,
    title: row.track.title,
    artistName: row.track.artistName,
    durationSeconds: row.track.duration,
  }));
  const recap = buildMonthlyRecap(events, { month: start });
  if (!recap) return { sent: 0, skipped: true, month };
  const text = truncateMessage(formatRecapMessage(recap));
  if (!text) return { sent: 0, skipped: true, month };

  // A unique Config insert is the atomic cross-replica delivery claim. Do this
  // only after a real message exists so empty months do not leave a sent marker.
  const claim = `sending:${crypto.randomUUID()}`;
  try {
    await prisma.config.create({ data: { key, value: claim } });
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') return { sent: 0, skipped: true, month };
    throw err;
  }

  let sent = 0;
  for (const link of links) {
    try {
      // The bot token stays in the URL and never in a log line or error body.
      const response = await fetch(`${TELEGRAM_SEND_URL}/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: link.chatId, text }),
        signal: AbortSignal.timeout(8000),
      });
      if (response.ok) sent += 1;
    } catch {
      // One dead chat must not stop the others; the month is only marked once
      // at least one delivery succeeded.
    }
  }
  if (sent > 0) {
    await prisma.config.updateMany({ where: { key, value: claim }, data: { value: new Date().toISOString() } });
  } else {
    // No delivery happened: release only our own claim so a later tick retries.
    await prisma.config.deleteMany({ where: { key, value: claim } });
  }
  return { sent, skipped: sent === 0, month };
}
