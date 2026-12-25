/**
 * Kanzhe Radio Telegram bot — long-polling; needs a bot token.
 *
 *   TELEGRAM_BOT_TOKEN=1234:abc npx tsx scripts/telegram-bot.ts
 *
 * Commands: /start · /search <query> (top 5 from the archive) · /now (rails)
 *           /link <api-key> · /unlink · /queue <query> (adds the best match to
 *           this account's DeviceSync queue, so the player picks it up).
 *
 * Honest contract: it reads the live catalogue; it cannot play audio inline
 * (Telegram voice-note size limits), it links to the web player track page.
 *
 * The rules behind /link · /unlink · /queue live in src/telegram.ts; this script
 * only renders Persian replies. It never echoes a key back, and a /link line is
 * masked before it reaches the console.
 */
import fs from 'node:fs';
import { prisma } from '../src/db';
import { trackSearchArms } from '../src/lib/search-core';
import { createChatLinkToken, linkChat, maskKey, parseCommand, queueFromChat, unlinkChat, type ParsedCommand } from '../src/telegram';

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const WEB_BASE = process.env.WEB_BASE ?? 'http://localhost:3100';
if (!TOKEN) { console.error('TELEGRAM_BOT_TOKEN تنظیم نشده — در env ست کن و دوباره اجرا کن.'); process.exit(1); }
const API = `https://api.telegram.org/bot${TOKEN}`;

let offset = 0;
// Persist the getUpdates offset: without it a restart replays the whole polling
// window, so every past /search is answered a second time.
const OFFSET_FILE = '.tg-offset.json';
try {
  const saved = JSON.parse(fs.readFileSync(OFFSET_FILE, 'utf8')) as { offset?: number };
  if (typeof saved.offset === 'number') offset = saved.offset;
} catch {}
function saveOffset() {
  try { fs.writeFileSync(OFFSET_FILE, JSON.stringify({ offset })); } catch {}
}
const CHATS_FILE = '.tg-chats.json';
let chats: number[] = [];
try { chats = JSON.parse(fs.readFileSync(CHATS_FILE, 'utf8')); } catch {}
function rememberChat(id: number) {
  if (!chats.includes(id)) {
    chats.push(id);
    try { fs.writeFileSync(CHATS_FILE, JSON.stringify(chats)); } catch {}
  }
}

async function tg(method: string, body: unknown) {
  const res = await fetch(`${API}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json()) as { ok?: boolean; description?: string };
  if (!res.ok || data?.ok === false) {
    throw new Error(`Telegram ${method} failed (${res.status}): ${data?.description ?? 'unknown error'}`);
  }
  return data;
}

async function getUpdates(): Promise<Array<{ update_id: number; message?: { chat: { id: number }; text?: string } }>> {
  // Errors propagate to the poll loop, which backs off instead of hot-looping.
  const data = (await tg('getUpdates', { offset, timeout: 25 })) as { result?: any[] };
  return data.result ?? [];
}

/** Why a key was refused, in Persian. The library hands back a code + a plain-English reason. */
const LINK_ERRORS: Record<'malformed' | 'unknown' | 'revoked' | 'expired' | 'claimed', string> = {
  malformed: 'این کلید ربات نیست — کلید باید با kanzhe_ شروع شود.',
  unknown: 'این کلید شناخته نشد — از پنل مدیریت یک کلید تازه بساز.',
  revoked: 'این کلید لغو شده — یک کلید تازه بساز.',
  expired: 'این کلید منقضی شده — یک کلید تازه بساز.',
  claimed: 'این چت قبلاً به حساب دیگری وصل است — اول با /unlink آزادش کن.',
};

const START_TEXT = [
  'سلام! به کانژه خوش اومدی 🎵',
  '/search <اسم آهنگ یا خواننده> — جست‌وجو در آرشیو',
  '/queue <اسم آهنگ یا خواننده> — بهترین نتیجه به صف پخش تو اضافه می‌شه',
  '/now — ترک‌های پرمخاطب',
  '/link <کلید ربات> — وصل کردن این چت به حسابت (کلید را از پنل مدیریت بگیر)',
  '/linktoken — گرفتن توکن یکبارهمصرف برای وصل کردن چت از پنل وب',
  '/unlink — جدا کردن این چت از حساب',
].join('\n');

/**
 * Everything a command answers, as a plain Persian string.
 *
 * A bad argument answers with a hint rather than throwing, and the poll loop
 * sends whatever string comes back — so one malformed message can never take the
 * bot down.
 */
async function composeReply(parsed: ParsedCommand, chatId: number): Promise<string> {
  switch (parsed.command) {
    case 'start':
      return START_TEXT;

    case 'search': {
      const q = parsed.args.slice(0, 200);
      if (!q) return 'بعد از /search یک اسم آهنگ یا خواننده بنویس — مثلاً /search محسن یگانه';
      // Same folded/skeleton match the web player uses — the trigram-indexed
      // `searchText` column, one shared definition in lib/search-core.
      const tracks = await prisma.track.findMany({
        where: { hiddenFromPublic: false, OR: trackSearchArms(q) },
        select: { id: true, title: true, artistName: true },
        orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
        take: 5,
      });
      return tracks.length
        ? tracks.map((t) => `🎵 ${t.artistName} — ${t.title}\n${WEB_BASE}/track/${t.id}`).join('\n\n')
        : 'چیزی پیدا نشد.';
    }

    case 'now': {
      const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
      const ev = await prisma.playEvent.groupBy({ by: ['trackId'], where: { playedAt: { gte: since } }, _count: true, orderBy: { _count: { trackId: 'desc' } }, take: 5 });
      const ids = ev.map((e) => e.trackId);
      const tracks = ids.length ? await prisma.track.findMany({ where: { id: { in: ids }, hiddenFromPublic: false }, select: { id: true, title: true, artistName: true } }) : [];
      // `findMany({ in })` does not preserve the groupBy ranking; rebuild it.
      const byId = new Map(tracks.map((t) => [t.id, t]));
      const ranked = ids.flatMap((id) => {
        const t = byId.get(id);
        return t ? [t] : [];
      });
      return ranked.length ? `🔥 پرمخاطب‌های هفته:\n${ranked.map((t) => `🎵 ${t.artistName} — ${t.title}`).join('\n')}` : 'این هفته آماری ثبت نشده.';
    }

    case 'link': {
      if (!parsed.args) return 'بعد از /link کلید ربات را بفرست — مثلاً /link kanzhe_… (کلید را از پنل مدیریت بساز).';
      const res = await linkChat(chatId, parsed.args);
      return res.ok ? `✅ این چت به حساب «${res.username}» وصل شد. حالا /queue کار می‌کند.` : LINK_ERRORS[res.code];
    }

    case 'linktoken': {
      const token = createChatLinkToken(String(chatId));
      return `🔐 توکن وصل کردن چت (فقط ۱۰ دقیقه اعتبار، یکبارهمصرف):\n\`${token}\`\nآن را در پنل وب کنار شناسهٔ چت وارد کن.`;
    }

    case 'unlink': {
      const res = await unlinkChat(chatId);
      // Idempotent: unlinking twice is not an error, the link is simply gone.
      return res.removed ? '🔌 این چت از حسابت جدا شد. تا دوباره /link نکنی /queue کار نمی‌کند.' : 'این چت از قبل به حسابی وصل نبود.';
    }

    case 'queue': {
      if (!parsed.args) return 'بعد از /queue اسم آهنگ یا خواننده را بنویس — مثلاً /queue محسن یگانه';
      const res = await queueFromChat(chatId, parsed.args);
      if (res.ok) {
        const track = `«${res.track.title}» از ${res.track.artistName}`;
        return res.alreadyQueued
          ? `ℹ️ ${track} همین حالا در صف توست (جایگاه ${res.position}).`
          : `✅ ${track} به صف اضافه شد (جایگاه ${res.position}).`;
      }
      if (res.reason === 'no link') return 'این چت به حسابی وصل نیست. اول با /link <کلید> وصلش کن.';
      if (res.reason === 'empty query') return 'بعد از /queue یک اسم آهنگ یا خواننده بنویس.';
      return `برای «${parsed.args.slice(0, 60)}» چیزی در آرشیو پیدا نشد.`;
    }

    default:
      return START_TEXT;
  }
}

async function pollLoop() {
  console.log('[jm-bot] long-polling…');
  let failures = 0;
  for (;;) {
    let updates: Awaited<ReturnType<typeof getUpdates>> = [];
    try {
      updates = await getUpdates();
      failures = 0;
    } catch (err) {
      failures += 1;
      const delay = Math.min(3000 * 2 ** Math.min(failures - 1, 5), 60000);
      console.warn(`[jm-bot] poll error (${failures}):`, err instanceof Error ? err.message : err, `— retry in ${delay}ms`);
      await new Promise((r) => setTimeout(r, delay));
      continue;
    }
    for (const u of updates) {
      offset = u.update_id + 1;
      const text = u.message?.text ?? '';
      const chatId = u.message?.chat.id;
      if (!chatId) { saveOffset(); continue; }
      rememberChat(chatId);
      const parsed = parseCommand(text);
      // Not one of our commands (chatter in a group): stay quiet, say nothing.
      if (!parsed) { saveOffset(); continue; }
      // Masked for /link — an API key must never reach a log file.
      console.log('[jm-bot] update from', chatId, ':', `/${parsed.command}`, parsed.command === 'link' ? maskKey(parsed.args) : parsed.args.slice(0, 40));
      let reply: string;
      try {
        reply = await composeReply(parsed, chatId);
      } catch (err: any) {
        // A database hiccup answers the chat; the polling loop keeps running.
        console.warn('[jm-bot] command error:', parsed.command, err?.message ?? err);
        reply = 'یه مشکل موقتی پیش اومد — چند لحظه بعد دوباره امتحان کن.';
      }
      try {
        await tg('sendMessage', { chat_id: chatId, text: reply });
      } catch (err) {
        console.warn('[jm-bot] sendMessage failed:', err instanceof Error ? err.message : err);
      }
      // Persist per update: a crash mid-batch must not replay answered updates.
      saveOffset();
    }
    if (updates.length === 0) await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * Release radar → push newly-archived tracks to every known chat, hourly.
 *
 * Reads the DB directly: the old `/api/v1/notifications` call needs a logged-in
 * session and always answered 401 to the bot. A seen-file keyed by track id stops
 * the same release being pushed twice.
 */
async function radarLoop() {
  for (;;) {
    try {
      if (chats.length > 0) {
        const seenFile = '.tg-radar-seen.json';
        let seen: string[] = [];
        try { seen = JSON.parse(fs.readFileSync(seenFile, 'utf8')); } catch {}
        const since = new Date(Date.now() - 24 * 3600 * 1000);
        const fresh = await prisma.track.findMany({
          where: { hiddenFromPublic: false, createdAt: { gte: since } },
          orderBy: { createdAt: 'desc' },
          take: 50,
        });
        for (const t of [...fresh].reverse()) {
          if (seen.includes(t.id)) continue;
          for (const chat of chats) {
            await tg('sendMessage', { chat_id: chat, text: `🔔 ریلیز جدید از ${t.artistName}: «${t.title}»\n${WEB_BASE}/track/${t.id}` }).catch(() => {});
          }
          seen.push(t.id);
        }
        if (fresh.length) fs.writeFileSync(seenFile, JSON.stringify(seen.slice(-500)));
      }
    } catch (err: any) {
      console.warn('[jm-bot] radar error:', err?.message ?? err);
    }
    await new Promise((r) => setTimeout(r, 60 * 60 * 1000)); // hourly
  }
}

async function main() {
  void radarLoop();
  await pollLoop();
}

main().finally(() => prisma.$disconnect());
