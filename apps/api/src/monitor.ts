/**
 * Operations watchdog.
 *
 * The scheduled jobs all write `lastStatus` / `lastMessage`, but nothing ever
 * read them: a chart sync could fail every night for a week and the first person
 * to notice would be a user. This job reads the board once an hour and messages
 * the superadmins on Telegram when something is actually wrong — a failed job, a
 * scheduler that stopped ticking (a job whose next run is far in the past), the
 * database unreachable, or process memory climbing.
 *
 * Quiet by design: with nothing wrong it sends nothing. That is what makes an
 * alert mean something.
 */
import fs from 'node:fs';
import { prisma } from './db';
import { adminBotToken, telegramApiBase } from './telegram';
import { sendBaleMessage } from './bale';

export interface MonitorResult {
  problems: string[];
  sent: number;
  skipped: boolean;
}

/** A job is stalled when its next run is this far in the past. */
const STALL_GRACE_MS = 30 * 60_000;

export async function runMonitor(opts: { always?: boolean } = {}): Promise<MonitorResult> {
  const problems: string[] = [];

  // 1) Database reachability — every other check depends on it.
  let dbOk = true;
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    dbOk = false;
    problems.push('دیتابیس پاسخ نمی‌دهد');
  }

  if (dbOk) {
    const now = Date.now();

    // 2) Jobs that reported failure on their last run.
    const failed = await prisma.scheduledJob
      .findMany({
        where: { enabled: true, lastStatus: 'FAILED' },
        select: { name: true, type: true, lastMessage: true, lastRunAt: true },
        take: 10,
      })
      .catch(() => []);
    for (const job of failed) {
      problems.push(`جاب «${job.name}» (${job.type}) خطا داد: ${(job.lastMessage ?? '').slice(0, 120)}`);
    }

    // 3) Jobs whose next run is long overdue: the in-process scheduler tick has
    //    stopped, which no `lastStatus` would ever reveal.
    const stalled = await prisma.scheduledJob
      .findMany({
        where: { enabled: true, nextRunAt: { lt: new Date(now - STALL_GRACE_MS) } },
        select: { name: true, nextRunAt: true, intervalMinutes: true },
        take: 10,
      })
      .catch(() => []);
    for (const job of stalled) {
      const lateMin = job.nextRunAt ? Math.round((now - job.nextRunAt.getTime()) / 60_000) : 0;
      if (lateMin > Math.max(60, job.intervalMinutes)) {
        problems.push(`جاب «${job.name}» ${lateMin} دقیقه است اجرا نشده`);
      }
    }

    // 4) The EU relay: every YouTube and Audius stream depends on it, and when it
    //    dies the symptom is «آهنگ پخش نمی‌شود» rather than a red job. Counting
    //    unplayed tracks was the wrong signal — fresh imports are legitimately
    //    unplayed — so probe the hop itself.
    const relayUrl = (process.env.EU_RELAY_URL ?? '').trim().replace(/\/relay\/?$/, '');
    if (relayUrl) {
      try {
        const started = Date.now();
        const res = await fetch(`${relayUrl}/health`, { signal: AbortSignal.timeout(8000) });
        const ms = Date.now() - started;
        if (!res.ok) problems.push(`رلهٔ اروپا ${res.status} برمی‌گرداند`);
        else if (ms > 4000) problems.push(`رلهٔ اروپا کند است (${ms}ms)`);
      } catch {
        problems.push('رلهٔ اروپا پاسخ نمی‌دهد');
      }
    }
  }

  // 5) Process memory — a slow leak ends in an OOM restart nobody saw coming.
  // The container's own limit is the only number that matters: a fixed 900MB alarm
  // is either never reached (limit 2GB) or fires after the kernel already killed us.
  const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  const limitMb = containerMemoryLimitMb();
  const warnAt = limitMb ? Math.round(limitMb * 0.85) : 900;
  if (rssMb > warnAt) {
    problems.push(
      limitMb
        ? `حافظهٔ API به ${rssMb}MB از سقف ${limitMb}MB رسیده`
        : `حافظهٔ API به ${rssMb}MB رسیده`,
    );
  }

  const shouldSend = problems.length > 0 || opts.always === true;
  if (!shouldSend) return { problems, sent: 0, skipped: true };

  const token = adminBotToken();
  if (!token) return { problems, sent: 0, skipped: true };

  const text = problems.length > 0
    ? `⚠️ کانژه — ${problems.length} هشدار\n\n${problems.map((p) => `• ${p}`).join('\n')}\n\n${new Date().toISOString()}`
    : `✅ کانژه — همه‌چیز سالم است (${new Date().toISOString()})`;

  // An explicit chat id is the only way to get an alert before anybody has linked
  // their Telegram account to the bot (a fresh deployment has zero links).
  const envChats = (process.env.TELEGRAM_ALERT_CHAT_ID ?? '')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  const links = envChats.length > 0
    ? envChats.map((chatId) => ({ chatId }))
    : await prisma.telegramLink
      .findMany({ where: { user: { role: 'superadmin' } }, select: { chatId: true }, take: 20 })
      .catch(() => []);

  let sent = 0;
  for (const link of links) {
    try {
      const res = await fetch(`${telegramApiBase()}/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: link.chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) sent += 1;
    } catch { /* one unreachable chat must not stop the others */ }
  }

  // Bale ops chats (admin bot) — BALE_ALERT_CHAT_ID, comma separated.
  const baleAdmin = (process.env.BALE_ADMIN_BOT_TOKEN || '').trim();
  const baleChats = (process.env.BALE_ALERT_CHAT_ID ?? '').split(',').map((c) => c.trim()).filter(Boolean);
  if (baleAdmin && baleChats.length > 0) {
    for (const chatId of baleChats) {
      try {
        if (await sendBaleMessage(chatId, text.replace(/<[^>]+>/g, ''), { token: baleAdmin })) sent += 1;
      } catch { /* one unreachable chat must not stop the others */ }
    }
  }

  return { problems, sent, skipped: sent === 0 };
}

/**
 * The cgroup memory limit of the container, in MB, or null when unlimited.
 *
 * v2 exposes a single `memory.max`; v1 nests it under the memory controller. Both
 * are read because the same image runs on hosts of either generation.
 */
export function containerMemoryLimitMb(): number | null {
  const candidates = [
    '/sys/fs/cgroup/memory.max',
    '/sys/fs/cgroup/memory/memory.limit_in_bytes',
  ];
  for (const file of candidates) {
    try {
      const raw = fs.readFileSync(file, 'utf8').trim();
      if (!raw || raw === 'max') continue;
      const bytes = Number(raw);
      // v1 reports a huge sentinel (often 9223372036854771712) when unlimited.
      if (!Number.isFinite(bytes) || bytes <= 0 || bytes > 8 * 1024 ** 4) continue;
      return Math.round(bytes / 1024 / 1024);
    } catch {
      /* try the next one */
    }
  }
  return null;
}
