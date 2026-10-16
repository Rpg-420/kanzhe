/**
 * Jamio Music Telegram bot (Phase 3) — long-polling; needs a bot token.
 *
 *   TELEGRAM_BOT_TOKEN=1234:abc npx tsx scripts/telegram-bot.ts
 *
 * Commands: /start · /search <query> (top 5 from the archive) · /now (rails).
 * Honest contract: it reads the live catalogue; it cannot play audio inline
 * (Telegram voice-note size limits), it links to the web player track page.
 */
import { PrismaClient } from '@prisma/client';
import fs from 'node:fs';

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const WEB_BASE = process.env.WEB_BASE ?? 'http://localhost:3100';
if (!TOKEN) { console.error('TELEGRAM_BOT_TOKEN تنظیم نشده — در env ست کن و دوباره اجرا کن.'); process.exit(1); }
const prisma = new PrismaClient();
const API = `https://api.telegram.org/bot${TOKEN}`;

let offset = 0;
const CHATS_FILE = '.tg-chats.json';
let chats: number[] = [];
try { chats = JSON.parse(fs.readFileSync(CHATS_FILE, 'utf8')); } catch {}
function rememberChat(id: number) {
  if (!chats.includes(id)) { chats.push(id); fs.writeFileSync(CHATS_FILE, JSON.stringify(chats)); }
}

async function tg(method: string, body: unknown) {
  const res = await fetch(`${API}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return res.json();
}

async function getUpdates(): Promise<Array<{ update_id: number; message?: { chat: { id: number }; text?: string } }>> {
  const data = (await tg('getUpdates', { offset, timeout: 25 })) as { ok: boolean; result?: any[] };
  return data.result ?? [];
}

async function main() {
  console.log('[jm-bot] long-polling…');
  for (;;) {
    try {
      for (const u of await getUpdates()) {
        offset = u.update_id + 1;
        const text = u.message?.text ?? '';
        const chatId = u.message?.chat.id;
        if (!chatId) continue;
        console.log('[jm-bot] update from', chatId, ':', text.slice(0, 40));
        rememberChat(chatId);
        if (text.startsWith('/start')) {
          await tg('sendMessage', { chat_id: chatId, text: 'سلام! به جامیو موزیک خوش اومدی 🎵\n/search <اسم آهنگ یا خواننده> — جستوجو در آرشیو\n/now — ترکهای پرمخاطب' });
        } else if (text.startsWith('/search ')) {
          const q = text.slice(8).trim();
          const tracks = await prisma.track.findMany({
            where: { OR: [{ title: { contains: q, mode: 'insensitive' } }, { artistName: { contains: q, mode: 'insensitive' } }] },
            take: 5,
          });
          await tg('sendMessage', {
            chat_id: chatId,
            text: tracks.length
              ? tracks.map((t) => `🎵 ${t.artistName} — ${t.title}\n${WEB_BASE}`).join('\n\n')
              : 'چیزی پیدا نشد.',
          });
        } else if (text.startsWith('/now')) {
          const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
          const ev = await prisma.playEvent.groupBy({ by: ['trackId'], where: { playedAt: { gte: since } }, _count: true, orderBy: { _count: { trackId: 'desc' } }, take: 5 });
          const ids = ev.map((e) => e.trackId);
          const tracks = ids.length ? await prisma.track.findMany({ where: { id: { in: ids } } }) : [];
          await tg('sendMessage', { chat_id: chatId, text: tracks.length ? `🔥 پرمخاطبهای هفته:\n${tracks.map((t) => `🎵 ${t.artistName} — ${t.title}`).join('\n')}` : 'این هفته آماری ثبت نشده.' });
        }
      }
    } catch (err: any) {
      console.warn('[jm-bot] poll error:', err?.message ?? err);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  /** Release radar → push new followed-artist tracks to every known chat, hourly. */
  async function radarLoop() {
    for (;;) {
      try {
        if (chats.length > 0) {
          const res = await fetch('http://localhost:4001/api/v1/notifications');
          if (res.ok) {
            const { notifications } = (await res.json()) as { notifications: Array<{ artistName: string; title: string; trackId: string }> };
            const seenFile = '.tg-radar-seen.json';
            let seen: string[] = [];
            try { seen = JSON.parse(fs.readFileSync(seenFile, 'utf8')); } catch {}
            for (const n of notifications) {
              const key = n.trackId;
              if (seen.includes(key)) continue;
              for (const chat of chats) {
                await tg('sendMessage', { chat_id: chat, text: `🔔 ریلیز جدید از ${n.artistName}: «${n.title}»\n${WEB_BASE}/` }).catch(() => {});
              }
              seen.push(key);
            }
            fs.writeFileSync(seenFile, JSON.stringify(seen.slice(-200)));
          }
        }
      } catch (err: any) {
        console.warn('[jm-bot] radar error:', err?.message ?? err);
      }
      await new Promise((r) => setTimeout(r, 60 * 60 * 1000)); // hourly
    }
  }
  void radarLoop();
}

main().finally(() => prisma.$disconnect());
