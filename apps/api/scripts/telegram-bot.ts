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
import { normalizeFa, latinToPersian, skeleton } from '../src/lib/search-core';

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

async function pollLoop() {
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
          // Same folded/skeleton match the web player uses — the trigram-indexed
          // `searchText` column, not a raw LIKE over title/artist only.
          const qNorm = normalizeFa(q);
          const qSkel = skeleton(q);
          const qLatin = skeleton(latinToPersian(q));
          const or: any[] = [
            { searchText: { contains: qNorm } },
            { title: { contains: q, mode: 'insensitive' } },
            { artistName: { contains: q, mode: 'insensitive' } },
          ];
          if (qSkel.length >= 3) or.push({ searchText: { contains: qSkel } });
          if (qLatin.length >= 3 && qLatin !== qSkel) or.push({ searchText: { contains: qLatin } });
          const tracks = await prisma.track.findMany({ where: { OR: or }, take: 5 });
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
          where: { createdAt: { gte: since } },
          orderBy: { createdAt: 'desc' },
          take: 50,
        });
        for (const t of [...fresh].reverse()) {
          if (seen.includes(t.id)) continue;
          for (const chat of chats) {
            await tg('sendMessage', { chat_id: chat, text: `🔔 ریلیز جدید از ${t.artistName}: «${t.title}»\n${WEB_BASE}/` }).catch(() => {});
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
